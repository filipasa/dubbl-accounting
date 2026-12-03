import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  requestForQuotation,
  purchaseOrder,
  purchaseOrderLine,
} from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { requireRole } from "@/lib/api/require-role";
import { handleError, notFound } from "@/lib/api/response";
import { notDeleted } from "@/lib/db/soft-delete";
import { logAudit } from "@/lib/api/audit";
import { getNextNumber } from "@/lib/api/numbering";
import { computeDueDateFromLeadTime } from "@/lib/purchases/lead-time";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:purchases");

    const rfq = await db.query.requestForQuotation.findFirst({
      where: and(
        eq(requestForQuotation.id, id),
        eq(requestForQuotation.organizationId, ctx.organizationId),
        notDeleted(requestForQuotation.deletedAt)
      ),
      with: {
        lines: { orderBy: (l, { asc }) => [asc(l.sortOrder)] },
      },
    });

    if (!rfq) return notFound("Request for quotation");
    if (rfq.status === "converted") {
      return NextResponse.json(
        { error: "This RFQ has already been converted to a purchase order" },
        { status: 400 }
      );
    }
    if (rfq.status === "cancelled") {
      return NextResponse.json(
        { error: "Cancelled RFQs cannot be converted to a purchase order" },
        { status: 400 }
      );
    }

    const poNumber = await getNextNumber(
      ctx.organizationId,
      "purchase_order",
      "po_number",
      "PO"
    );
    const today = new Date().toISOString().split("T")[0];
    const computedDueDate =
      computeDueDateFromLeadTime(today, rfq.leadTime) ??
      rfq.responseDeadline ??
      null;

    const noteParts = [
      rfq.notes,
      rfq.leadTime ? `Lead Time: ${rfq.leadTime}` : null,
      rfq.supplierQuoteRef ? `Supplier Quote Ref: ${rfq.supplierQuoteRef}` : null,
      rfq.supplierNotes ? `Supplier Notes: ${rfq.supplierNotes}` : null,
    ].filter(Boolean);

    const extraRef = rfq.supplierQuoteRef?.trim() || rfq.reference?.trim() || null;
    const poReference =
      extraRef && extraRef !== rfq.rfqNumber
        ? `${rfq.rfqNumber} · ${extraRef}`
        : rfq.rfqNumber;

    const [po] = await db
      .insert(purchaseOrder)
      .values({
        organizationId: ctx.organizationId,
        contactId: rfq.contactId,
        poNumber,
        issueDate: today,
        deliveryDate: computedDueDate,
        reference: poReference,
        notes: noteParts.length > 0 ? noteParts.join("\n") : null,
        subtotal: rfq.subtotal + (rfq.deliveryFee || 0),
        taxTotal: rfq.taxTotal,
        total: rfq.total,
        currencyCode: rfq.currencyCode,
        createdBy: ctx.userId,
      })
      .returning();

    const poLines = rfq.lines.map((l) => ({
      purchaseOrderId: po.id,
      description: l.shortDescription
        ? `${l.description}\n${l.shortDescription}`
        : l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      accountId: l.accountId,
      taxRateId: l.taxRateId,
      taxAmount: l.taxAmount,
      amount: l.amount,
      sortOrder: l.sortOrder,
    }));

    if (rfq.deliveryFee && rfq.deliveryFee > 0) {
      poLines.push({
        purchaseOrderId: po.id,
        description: "Delivery",
        quantity: 100,
        unitPrice: rfq.deliveryFee,
        accountId: rfq.lines[0]?.accountId || null,
        taxRateId: rfq.lines[0]?.taxRateId || null,
        taxAmount: 0,
        amount: rfq.deliveryFee,
        sortOrder: poLines.length,
      });
    }

    if (poLines.length > 0) {
      await db.insert(purchaseOrderLine).values(poLines);
    }

    await db
      .update(requestForQuotation)
      .set({
        status: "converted",
        convertedPoId: po.id,
        updatedAt: new Date(),
      })
      .where(eq(requestForQuotation.id, id));

    logAudit({
      ctx,
      action: "convert",
      entityType: "request_for_quotation",
      entityId: id,
      changes: { previousStatus: rfq.status, purchaseOrderId: po.id },
      request,
    });

    return NextResponse.json({ purchaseOrder: po }, { status: 201 });
  } catch (err) {
    return handleError(err);
  }
}
