import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { purchaseRequisition } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { requireRole } from "@/lib/api/require-role";
import { handleError, notFound } from "@/lib/api/response";
import { notDeleted } from "@/lib/db/soft-delete";
import { logAudit } from "@/lib/api/audit";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:purchases");
    const { id } = await params;

    const [updated] = await db
      .update(purchaseRequisition)
      .set({
        status: "submitted",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseRequisition.id, id),
          eq(purchaseRequisition.organizationId, ctx.organizationId),
          eq(purchaseRequisition.status, "draft"),
          notDeleted(purchaseRequisition.deletedAt)
        )
      )
      .returning();

    if (!updated) return notFound("Draft purchase requisition");

    logAudit({
      ctx,
      action: "submit",
      entityType: "purchase_requisition",
      entityId: id,
      changes: { previousStatus: "draft" },
      request,
    });

    return NextResponse.json(updated);
  } catch (err) {
    return handleError(err);
  }
}
