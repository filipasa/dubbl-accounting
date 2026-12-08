import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { purchaseOrder } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import {
  resolveSupplierPortalToken,
  logSupplierPortalActivity,
} from "@/lib/portal/supplier-auth";
import { z } from "zod";

const patchSchema = z.object({
  supplierReference: z.string().trim().max(120).nullable(),
});

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ token: string; id: string }> }
) {
  try {
    const { token, id } = await params;
    const resolved = await resolveSupplierPortalToken(token);
    if (!resolved.ok) return resolved.response;
    const { ctx } = resolved;

    const body = await request.json().catch(() => ({}));
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Reference must be 120 characters or fewer" },
        { status: 400 }
      );
    }

    const found = await db.query.purchaseOrder.findFirst({
      where: and(
        eq(purchaseOrder.id, id),
        eq(purchaseOrder.organizationId, ctx.organizationId),
        eq(purchaseOrder.contactId, ctx.contactId),
        notDeleted(purchaseOrder.deletedAt)
      ),
      columns: { id: true, poNumber: true, status: true },
    });

    if (!found) {
      return NextResponse.json(
        { error: "Purchase order not found" },
        { status: 404 }
      );
    }

    if (found.status !== "sent" && found.status !== "partial") {
      return NextResponse.json(
        {
          error:
            "Supplier reference can only be updated while the Purchase Order is open.",
        },
        { status: 400 }
      );
    }

    const value = parsed.data.supplierReference || null;

    const [updated] = await db
      .update(purchaseOrder)
      .set({
        supplierReference: value,
        updatedAt: new Date(),
      })
      .where(eq(purchaseOrder.id, found.id))
      .returning({
        id: purchaseOrder.id,
        poNumber: purchaseOrder.poNumber,
        supplierReference: purchaseOrder.supplierReference,
      });

    logSupplierPortalActivity(
      ctx.accessId,
      "update_po_supplier_reference",
      "purchase_order",
      found.id,
      request
    );

    return NextResponse.json({ purchaseOrder: updated });
  } catch (err) {
    console.error("[Supplier Portal PO PATCH] Error:", err);
    return NextResponse.json(
      { error: "Failed to update supplier reference" },
      { status: 500 }
    );
  }
}
