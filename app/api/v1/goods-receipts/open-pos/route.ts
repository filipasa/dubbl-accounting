import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { purchaseOrder } from "@/lib/db/schema";
import { eq, and, inArray, desc } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { handleError } from "@/lib/api/response";
import { notDeleted } from "@/lib/db/soft-delete";

/**
 * Returns all non-draft, non-void Purchase Orders for a supplier (or a specific
 * purchaseOrderId) that still have unreceived quantities (quantity > quantityReceived).
 * Includes `closed` (already billed/paid) POs to support pay-before-delivery workflows.
 */
export async function GET(request: Request) {
  try {
    const ctx = await getAuthContext(request);
    const url = new URL(request.url);
    const contactId = url.searchParams.get("contactId");
    const purchaseOrderId = url.searchParams.get("purchaseOrderId");

    if (!contactId && !purchaseOrderId) {
      return NextResponse.json(
        { error: "contactId or purchaseOrderId query parameter is required" },
        { status: 400 }
      );
    }

    const conditions = [
      eq(purchaseOrder.organizationId, ctx.organizationId),
      inArray(purchaseOrder.status, ["sent", "partial", "received", "closed"]),
      notDeleted(purchaseOrder.deletedAt),
    ];

    if (contactId) {
      conditions.push(eq(purchaseOrder.contactId, contactId));
    }
    if (purchaseOrderId) {
      conditions.push(eq(purchaseOrder.id, purchaseOrderId));
    }

    const pos = await db.query.purchaseOrder.findMany({
      where: and(...conditions),
      with: {
        lines: {
          orderBy: (l, { asc }) => [asc(l.sortOrder)],
        },
      },
      orderBy: [desc(purchaseOrder.issueDate), desc(purchaseOrder.createdAt)],
    });

    const result = pos
      .map((po) => {
        const unreceivedLines = po.lines
          .filter((l) => l.quantity - l.quantityReceived > 0)
          .map((l) => ({
            id: l.id,
            description: l.description,
            quantityOrdered: l.quantity / 100,
            quantityBilled: l.quantityBilled / 100,
            quantityReceived: l.quantityReceived / 100,
            remainingToReceive: (l.quantity - l.quantityReceived) / 100,
            unitPrice: l.unitPrice,
          }));

        return {
          id: po.id,
          poNumber: po.poNumber,
          reference: po.reference,
          supplierReference: po.supplierReference,
          issueDate: po.issueDate,
          deliveryDate: po.deliveryDate,
          status: po.status,
          currencyCode: po.currencyCode,
          lines: unreceivedLines,
        };
      })
      .filter((po) => po.lines.length > 0);

    return NextResponse.json({ purchaseOrders: result });
  } catch (err) {
    return handleError(err);
  }
}
