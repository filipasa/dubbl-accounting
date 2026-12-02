import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  requestForQuotation,
  requestForQuotationLine,
} from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { requireRole } from "@/lib/api/require-role";
import { handleError, notFound } from "@/lib/api/response";
import { notDeleted, softDelete } from "@/lib/db/soft-delete";
import { decimalToMinorUnits } from "@/lib/money";
import { preloadTaxRates, calcTax } from "@/lib/api/tax-calculator";
import { logAudit, diffChanges } from "@/lib/api/audit";
import { z } from "zod";

const lineSchema = z.object({
  description: z.string().min(1),
  shortDescription: z.string().nullable().optional(),
  quantity: z.number().default(1),
  unitPrice: z.number().default(0),
  accountId: z.string().nullable().optional(),
  taxRateId: z.string().nullable().optional(),
});

const updateSchema = z.object({
  contactId: z.string().min(1).optional(),
  issueDate: z.string().min(1).optional(),
  responseDeadline: z.string().nullable().optional(),
  reference: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  lines: z.array(lineSchema).min(1).optional(),
});

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthContext(request);
    const { id } = await params;

    const item = await db.query.requestForQuotation.findFirst({
      where: and(
        eq(requestForQuotation.id, id),
        eq(requestForQuotation.organizationId, ctx.organizationId),
        notDeleted(requestForQuotation.deletedAt)
      ),
      with: {
        contact: true,
        convertedPo: { columns: { id: true, poNumber: true, status: true } },
        lines: {
          with: { account: true, taxRate: true },
          orderBy: (l, { asc }) => [asc(l.sortOrder)],
        },
      },
    });

    if (!item) return notFound("Request for quotation");
    return NextResponse.json({ rfq: item });
  } catch (err) {
    return handleError(err);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:purchases");
    const { id } = await params;
    const body = await request.json();
    const parsed = updateSchema.parse(body);

    const existing = await db.query.requestForQuotation.findFirst({
      where: and(
        eq(requestForQuotation.id, id),
        eq(requestForQuotation.organizationId, ctx.organizationId),
        notDeleted(requestForQuotation.deletedAt)
      ),
    });

    if (!existing) return notFound("Request for quotation");
    if (existing.status === "converted" || existing.status === "cancelled") {
      return NextResponse.json(
        { error: "Converted or cancelled RFQs cannot be edited" },
        { status: 400 }
      );
    }

    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (parsed.contactId !== undefined) patch.contactId = parsed.contactId;
    if (parsed.issueDate !== undefined) patch.issueDate = parsed.issueDate;
    if (parsed.responseDeadline !== undefined)
      patch.responseDeadline = parsed.responseDeadline || null;
    if (parsed.reference !== undefined) patch.reference = parsed.reference || null;
    if (parsed.notes !== undefined) patch.notes = parsed.notes || null;

    if (parsed.lines) {
      const currencyCode = existing.currencyCode || "GBP";
      const taxRateIds = parsed.lines
        .map((l) => l.taxRateId)
        .filter(Boolean) as string[];
      const ratesMap = await preloadTaxRates(taxRateIds);

      let subtotal = 0;
      const processedLines = parsed.lines.map((l, i) => {
        const amount = decimalToMinorUnits(l.quantity * l.unitPrice, currencyCode);
        subtotal += amount;
        const taxRateId = l.taxRateId || null;
        const taxAmount = taxRateId
          ? calcTax(amount, ratesMap.get(taxRateId) ?? 0)
          : 0;
        return {
          rfqId: id,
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
      patch.subtotal = subtotal;
      patch.taxTotal = taxTotal;
      patch.total = subtotal + taxTotal;

      await db
        .delete(requestForQuotationLine)
        .where(eq(requestForQuotationLine.rfqId, id));
      if (processedLines.length > 0) {
        await db.insert(requestForQuotationLine).values(processedLines);
      }
    }

    const [updated] = await db
      .update(requestForQuotation)
      .set(patch)
      .where(eq(requestForQuotation.id, id))
      .returning();

    logAudit({
      ctx,
      action: "update",
      entityType: "request_for_quotation",
      entityId: id,
      changes: diffChanges(
        existing as Record<string, unknown>,
        updated as Record<string, unknown>
      ),
      request,
    });

    return NextResponse.json({ rfq: updated });
  } catch (err) {
    return handleError(err);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:purchases");
    const { id } = await params;

    const [deleted] = await db
      .update(requestForQuotation)
      .set(softDelete())
      .where(
        and(
          eq(requestForQuotation.id, id),
          eq(requestForQuotation.organizationId, ctx.organizationId),
          notDeleted(requestForQuotation.deletedAt)
        )
      )
      .returning();

    if (!deleted) return notFound("Request for quotation");

    logAudit({
      ctx,
      action: "delete",
      entityType: "request_for_quotation",
      entityId: id,
      changes: deleted as Record<string, unknown>,
      request,
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    return handleError(err);
  }
}
