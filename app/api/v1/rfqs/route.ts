import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  requestForQuotation,
  requestForQuotationLine,
  organization,
} from "@/lib/db/schema";
import { eq, and, desc, asc, gte, lte, ilike, or, sql } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { requireRole } from "@/lib/api/require-role";
import { handleError } from "@/lib/api/response";
import { notDeleted } from "@/lib/db/soft-delete";
import { parsePagination, paginatedResponse } from "@/lib/api/pagination";
import { getNextNumber } from "@/lib/api/numbering";
import { decimalToMinorUnits } from "@/lib/money";
import { preloadTaxRates, calcTax } from "@/lib/api/tax-calculator";
import { logAudit } from "@/lib/api/audit";
import { z } from "zod";
import { randomBytes } from "crypto";
import { currencyCodeSchema } from "@/lib/currency/zod";

const lineSchema = z.object({
  description: z.string().min(1),
  shortDescription: z.string().nullable().optional(),
  quantity: z.number().default(1),
  unitPrice: z.number().default(0),
  accountId: z.string().nullable().optional(),
  taxRateId: z.string().nullable().optional(),
});

const createSchema = z.object({
  contactId: z.string().min(1),
  issueDate: z.string().min(1),
  responseDeadline: z.string().nullable().optional(),
  reference: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  currencyCode: currencyCodeSchema.optional(),
  lines: z.array(lineSchema).min(1),
});

export async function GET(request: Request) {
  try {
    const ctx = await getAuthContext(request);
    const url = new URL(request.url);
    const { page, limit, offset } = parsePagination(url);
    const status = url.searchParams.get("status");
    const search = url.searchParams.get("search")?.trim();
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const sortBy = url.searchParams.get("sortBy") || "created";
    const sortOrder = url.searchParams.get("sortOrder") === "asc" ? "asc" : "desc";

    const conditions = [
      eq(requestForQuotation.organizationId, ctx.organizationId),
      notDeleted(requestForQuotation.deletedAt),
    ];

    if (
      status &&
      ["draft", "sent", "received", "converted", "cancelled"].includes(status)
    ) {
      conditions.push(
        eq(
          requestForQuotation.status,
          status as (typeof requestForQuotation.status.enumValues)[number]
        )
      );
    }

    if (from) conditions.push(gte(requestForQuotation.issueDate, from));
    if (to) conditions.push(lte(requestForQuotation.issueDate, to));

    if (search) {
      const pattern = `%${search}%`;
      conditions.push(
        or(
          ilike(requestForQuotation.rfqNumber, pattern),
          ilike(requestForQuotation.reference, pattern)
        )!
      );
    }

    const orderCol =
      sortBy === "number"
        ? requestForQuotation.rfqNumber
        : sortBy === "date"
        ? requestForQuotation.issueDate
        : sortBy === "total"
        ? requestForQuotation.total
        : requestForQuotation.createdAt;

    const items = await db.query.requestForQuotation.findMany({
      where: and(...conditions),
      orderBy: sortOrder === "asc" ? asc(orderCol) : desc(orderCol),
      limit,
      offset,
      with: {
        contact: true,
        lines: true,
        convertedPo: { columns: { id: true, poNumber: true, status: true } },
      },
    });

    const [countResult] = await db
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(requestForQuotation)
      .where(and(...conditions));

    return NextResponse.json(
      paginatedResponse(items, Number(countResult?.count || 0), page, limit)
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:purchases");

    const body = await request.json();
    const parsed = createSchema.parse(body);

    const org = await db.query.organization.findFirst({
      where: eq(organization.id, ctx.organizationId),
      columns: { defaultCurrency: true },
    });
    const currencyCode = parsed.currencyCode || org?.defaultCurrency || "GBP";

    const rfqNumber = await getNextNumber(
      ctx.organizationId,
      "request_for_quotation",
      "rfq_number",
      "RFQ"
    );

    const taxRateIds = parsed.lines
      .map((l) => l.taxRateId)
      .filter(Boolean) as string[];
    const ratesMap = await preloadTaxRates(taxRateIds);

    let subtotal = 0;
    const processedLines = parsed.lines.map((l, i) => {
      const amount = decimalToMinorUnits(l.quantity * l.unitPrice, currencyCode);
      subtotal += amount;
      const taxRateId = l.taxRateId || null;
      const taxAmount = taxRateId ? calcTax(amount, ratesMap.get(taxRateId) ?? 0) : 0;
      return {
        description: l.description,
        shortDescription: l.shortDescription || null,
        quantity: Math.round(l.quantity * 100),
        unitPrice: decimalToMinorUnits(l.unitPrice, currencyCode),
        accountId: l.accountId || null,
        taxRateId,
        taxAmount,
        amount,
        sortOrder: i,
      };
    });

    const taxTotal = processedLines.reduce((sum, l) => sum + l.taxAmount, 0);
    const total = subtotal + taxTotal;

    const [created] = await db
      .insert(requestForQuotation)
      .values({
        organizationId: ctx.organizationId,
        contactId: parsed.contactId,
        rfqNumber,
        issueDate: parsed.issueDate,
        responseDeadline: parsed.responseDeadline || null,
        reference: parsed.reference || null,
        notes: parsed.notes || null,
        subtotal,
        taxTotal,
        total,
        currencyCode,
        responseToken: randomBytes(24).toString("hex"),
        createdBy: ctx.userId,
      })
      .returning();

    if (processedLines.length > 0) {
      await db.insert(requestForQuotationLine).values(
        processedLines.map((l) => ({ rfqId: created.id, ...l }))
      );
    }

    logAudit({
      ctx,
      action: "create",
      entityType: "request_for_quotation",
      entityId: created.id,
      request,
    });

    return NextResponse.json({ rfq: created }, { status: 201 });
  } catch (err) {
    return handleError(err);
  }
}
