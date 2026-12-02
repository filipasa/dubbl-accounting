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

    const [po] = await db
      .insert(purchaseOrder)
      .values({
        organizationId: ctx.organizationId,
        contactId: rfq.contactId,
        poNumber,
        issueDate: today,
        deliveryDate: rfq.responseDeadline,
        reference: rfq.reference || rfq.rfqNumber,
        notes: rfq.notes,
        subtotal: rfq.subtotal,
        taxTotal: rfq.taxTotal,
        total: rfq.total,
        currencyCode: rfq.currencyCode,
        createdBy: ctx.userId,
      })
      .returning();

    if (rfq.lines.length > 0) {
      await db.insert(purchaseOrderLine).values(
        rfq.lines.map((l) => ({
          purchaseOrderId: po.id,
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          accountId: l.accountId,
          taxRateId: l.taxRateId,
          taxAmount: l.taxAmount,
          amount: l.amount,
          sortOrder: l.sortOrder,
        }))
      );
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
