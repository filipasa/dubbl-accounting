import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { purchaseOrder, purchaseOrderLine, requestForQuotation, contact } from "@/lib/db/schema";
import { eq, and, desc, sql, inArray, or, ilike } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { requireRole } from "@/lib/api/require-role";
import { handleError } from "@/lib/api/response";
import { notDeleted } from "@/lib/db/soft-delete";
import { parsePagination, paginatedResponse } from "@/lib/api/pagination";
import { getNextNumber } from "@/lib/api/numbering";
import { decimalToMinorUnits } from "@/lib/money";
import { preloadTaxRates, calcTax } from "@/lib/api/tax-calculator";
import { logAudit } from "@/lib/api/audit";
import { sanitizePoAttachments } from "@/lib/purchases/po-attachments";
import { z } from "zod";
import { currencyCodeSchema } from "@/lib/currency/zod";

const lineSchema = z.object({
  description: z.string().min(1),
  quantity: z.number().default(1),
  unitPrice: z.number().default(0),
  accountId: z.string().nullable().optional(),
  taxRateId: z.string().nullable().optional(),
  discountPercent: z.number().int().min(0).max(10000).default(0),
});

const createSchema = z.object({
  contactId: z.string().min(1),
  issueDate: z.string().min(1),
  deliveryDate: z.string().nullable().optional(),
  reference: z.string().nullable().optional(),
  supplierReference: z.string().max(120).nullable().optional(),
  notes: z.string().nullable().optional(),
  currencyCode: currencyCodeSchema.default("USD"),
  lines: z.array(lineSchema).min(1),
});

export async function GET(request: Request) {
  try {
    const ctx = await getAuthContext(request);
    const url = new URL(request.url);
    const { page, limit, offset } = parsePagination(url);
    const status = url.searchParams.get("status");
    const search = url.searchParams.get("search")?.trim();

    const conditions = [
      eq(purchaseOrder.organizationId, ctx.organizationId),
      notDeleted(purchaseOrder.deletedAt),
    ];

    if (status) {
      conditions.push(eq(purchaseOrder.status, status as typeof purchaseOrder.status.enumValues[number]));
    }

    if (search) {
      const pattern = `%${search}%`;
      const matchingContacts = await db
        .select({ id: contact.id })
        .from(contact)
        .where(
          and(
            eq(contact.organizationId, ctx.organizationId),
            ilike(contact.name, pattern)
          )
        );
      const contactIds = matchingContacts.map((c) => c.id);
      const searchConds = [
        ilike(purchaseOrder.poNumber, pattern),
        ilike(purchaseOrder.reference, pattern),
        ilike(purchaseOrder.supplierReference, pattern),
      ];
      if (contactIds.length > 0) {
        searchConds.push(inArray(purchaseOrder.contactId, contactIds));
      }
      conditions.push(or(...searchConds)!);
    }

    const purchaseOrders = await db.query.purchaseOrder.findMany({
      where: and(...conditions),
      orderBy: desc(purchaseOrder.createdAt),
      limit,
      offset,
      with: { contact: true },
    });

    const poIds = purchaseOrders.map((p) => p.id);
    const sourceRfqByPoId = new Map<string, { id: string; rfqNumber: string }>();
    if (poIds.length > 0) {
      const linkedRfqs = await db.query.requestForQuotation.findMany({
        where: and(
          eq(requestForQuotation.organizationId, ctx.organizationId),
          inArray(requestForQuotation.convertedPoId, poIds),
          notDeleted(requestForQuotation.deletedAt)
        ),
        columns: { id: true, rfqNumber: true, convertedPoId: true },
      });
      for (const r of linkedRfqs) {
        if (r.convertedPoId) {
          sourceRfqByPoId.set(r.convertedPoId, { id: r.id, rfqNumber: r.rfqNumber });
        }
      }
    }

    const enrichedPos = purchaseOrders.map((p) => ({
      ...p,
      attachments: sanitizePoAttachments(p.attachments),
      sourceRfq: sourceRfqByPoId.get(p.id) ?? null,
    }));

    const [countResult] = await db
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(purchaseOrder)
      .where(and(...conditions));

    return NextResponse.json(
      paginatedResponse(enrichedPos, Number(countResult?.count || 0), page, limit)
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:bills");

    const body = await request.json();
    const parsed = createSchema.parse(body);

    const poNumber = await getNextNumber(ctx.organizationId, "purchase_order", "po_number", "PO");

    // Preload tax rates
    const taxRateIds = parsed.lines.map((l) => l.taxRateId).filter(Boolean) as string[];
    const ratesMap = await preloadTaxRates(taxRateIds);

    // Calculate totals
    let subtotal = 0;
    const processedLines = parsed.lines.map((l, i) => {
      const grossAmount = decimalToMinorUnits(l.quantity * l.unitPrice, parsed.currencyCode);
      const discountAmount = l.discountPercent ? Math.round(grossAmount * l.discountPercent / 10000) : 0;
      const amount = grossAmount - discountAmount;
      subtotal += amount;
      const taxRateId = l.taxRateId || null;
      const taxAmount = taxRateId ? calcTax(amount, ratesMap.get(taxRateId) ?? 0) : 0;
      return {
        description: l.description,
        quantity: Math.round(l.quantity * 100),
        unitPrice: decimalToMinorUnits(l.unitPrice, parsed.currencyCode),
        accountId: l.accountId || null,
        taxRateId,
        discountPercent: l.discountPercent,
        taxAmount,
        amount,
        sortOrder: i,
      };
    });

    const taxTotal = processedLines.reduce((sum, l) => sum + l.taxAmount, 0);
    const total = subtotal + taxTotal;

    const [created] = await db
      .insert(purchaseOrder)
      .values({
        organizationId: ctx.organizationId,
        contactId: parsed.contactId,
        poNumber,
        issueDate: parsed.issueDate,
        deliveryDate: parsed.deliveryDate || null,
        reference: parsed.reference || null,
        supplierReference: parsed.supplierReference?.trim() || null,
        notes: parsed.notes || null,
        subtotal,
        taxTotal,
        total,
        currencyCode: parsed.currencyCode,
        createdBy: ctx.userId,
      })
      .returning();

    await db.insert(purchaseOrderLine).values(
      processedLines.map((l) => ({
        purchaseOrderId: created.id,
        ...l,
      }))
    );

    logAudit({ ctx, action: "create", entityType: "purchase_order", entityId: created.id, request });

    return NextResponse.json({ purchaseOrder: created }, { status: 201 });
  } catch (err) {
    return handleError(err);
  }
}
