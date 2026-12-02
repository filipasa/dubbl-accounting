import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requestForQuotation } from "@/lib/db/schema";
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
    const { id } = await params;
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:purchases");

    const found = await db.query.requestForQuotation.findFirst({
      where: and(
        eq(requestForQuotation.id, id),
        eq(requestForQuotation.organizationId, ctx.organizationId),
        notDeleted(requestForQuotation.deletedAt)
      ),
    });

    if (!found) return notFound("Request for quotation");
    if (found.status !== "draft" && found.status !== "sent") {
      return NextResponse.json(
        { error: "Only draft or sent RFQs can be marked as quote received" },
        { status: 400 }
      );
    }

    const [updated] = await db
      .update(requestForQuotation)
      .set({
        status: "received",
        receivedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(requestForQuotation.id, id))
      .returning();

    logAudit({
      ctx,
      action: "receive",
      entityType: "request_for_quotation",
      entityId: id,
      changes: { previousStatus: found.status },
      request,
    });

    return NextResponse.json({ rfq: updated });
  } catch (err) {
    return handleError(err);
  }
}
