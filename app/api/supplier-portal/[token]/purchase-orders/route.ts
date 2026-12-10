import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { purchaseOrder, requestForQuotation } from "@/lib/db/schema";
import { eq, and, ne, desc, inArray } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import {
  resolveSupplierPortalToken,
  logSupplierPortalActivity,
} from "@/lib/portal/supplier-auth";
import { sanitizePoAttachments } from "@/lib/purchases/po-attachments";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;
    const resolved = await resolveSupplierPortalToken(token);
    if (!resolved.ok) return resolved.response;
    const { ctx } = resolved;

    logSupplierPortalActivity(ctx.accessId, "view_supplier_pos", undefined, undefined, request);

    const pos = await db.query.purchaseOrder.findMany({
      where: and(
        eq(purchaseOrder.organizationId, ctx.organizationId),
        eq(purchaseOrder.contactId, ctx.contactId),
        ne(purchaseOrder.status, "draft"),
        notDeleted(purchaseOrder.deletedAt)
      ),
      with: {
        lines: {
          orderBy: (l, { asc }) => [asc(l.sortOrder)],
        },
      },
      orderBy: [desc(purchaseOrder.issueDate), desc(purchaseOrder.createdAt)],
    });

    const poIds = pos.map((p) => p.id);
    const sourceRfqByPoId = new Map<string, { id: string; rfqNumber: string }>();
    if (poIds.length > 0) {
      const linkedRfqs = await db.query.requestForQuotation.findMany({
        where: and(
          eq(requestForQuotation.organizationId, ctx.organizationId),
          eq(requestForQuotation.contactId, ctx.contactId),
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

    return NextResponse.json({
      purchaseOrders: pos.map((p) => ({
        id: p.id,
        poNumber: p.poNumber,
        issueDate: p.issueDate,
        deliveryDate: p.deliveryDate,
        status: p.status,
        reference: p.reference,
        supplierReference: p.supplierReference,
        attachments: sanitizePoAttachments(p.attachments),
        specCheck: p.specCheck ?? null,
        sourceRfq: sourceRfqByPoId.get(p.id) ?? null,
        notes: p.notes,
        currencyCode: p.currencyCode || ctx.organization.defaultCurrency || "GBP",
        subtotal: p.subtotal,
        taxTotal: p.taxTotal,
        total: p.total,
        sentAt: p.sentAt,
        lines: p.lines.map((l) => ({
          id: l.id,
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          taxAmount: l.taxAmount,
          amount: l.amount,
          quantityReceived: l.quantityReceived,
        })),
      })),
    });
  } catch (err) {
    console.error("[Supplier Portal POs] Error:", err);
    return NextResponse.json(
      { error: "Failed to load purchase orders" },
      { status: 500 }
    );
  }
}
