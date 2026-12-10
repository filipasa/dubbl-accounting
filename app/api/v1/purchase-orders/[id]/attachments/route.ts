import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { purchaseOrder } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { requireRole } from "@/lib/api/require-role";
import { handleError, notFound } from "@/lib/api/response";
import { notDeleted } from "@/lib/db/soft-delete";
import { logAudit } from "@/lib/api/audit";
import {
  sanitizePoAttachments,
  validatePoAttachment,
  storePoAttachment,
  deleteStoredPoAttachmentKey,
  buildPoAttachmentDownloadResponse,
  type PoAttachment,
} from "@/lib/purchases/po-attachments";
import { runAndSavePoSpecCheck } from "@/lib/purchases/spec-verifier";

export const maxDuration = 60;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const ctx = await getAuthContext(request);
    const url = new URL(request.url);
    const fileId = url.searchParams.get("fileId");

    const found = await db.query.purchaseOrder.findFirst({
      where: and(
        eq(purchaseOrder.id, id),
        eq(purchaseOrder.organizationId, ctx.organizationId),
        notDeleted(purchaseOrder.deletedAt)
      ),
      columns: { id: true, attachments: true },
    });

    if (!found) return notFound("Purchase order");

    const list: PoAttachment[] = Array.isArray(found.attachments)
      ? found.attachments
      : [];

    if (!fileId) {
      return NextResponse.json({ attachments: sanitizePoAttachments(list) });
    }

    const selected = list.find((a) => a.id === fileId);
    if (!selected || !selected.key) {
      return notFound("Attachment");
    }

    return await buildPoAttachmentDownloadResponse(selected);
  } catch (err) {
    return handleError(err);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:bills");

    const found = await db.query.purchaseOrder.findFirst({
      where: and(
        eq(purchaseOrder.id, id),
        eq(purchaseOrder.organizationId, ctx.organizationId),
        notDeleted(purchaseOrder.deletedAt)
      ),
      columns: { id: true, status: true, attachments: true },
    });

    if (!found) return notFound("Purchase order");
    if (found.status === "void") {
      return NextResponse.json(
        { error: "Cannot upload attachments to a cancelled purchase order." },
        { status: 400 }
      );
    }

    const formData = await request.formData();
    const rawEntries = [
      ...formData.getAll("file"),
      ...formData.getAll("files"),
    ];
    const files = rawEntries.filter(
      (entry): entry is File =>
        Boolean(entry) &&
        typeof entry === "object" &&
        "arrayBuffer" in entry &&
        entry.size > 0
    );

    if (files.length === 0) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    const existing: PoAttachment[] = Array.isArray(found.attachments)
      ? found.attachments
      : [];
    const uploaded: PoAttachment[] = [];

    for (const file of files) {
      const validationError = validatePoAttachment(
        file.name,
        file.type || "application/octet-stream",
        file.size
      );
      if (validationError) {
        return NextResponse.json({ error: validationError }, { status: 400 });
      }
      const buffer = Buffer.from(await file.arrayBuffer());
      const stored = await storePoAttachment({
        orgId: ctx.organizationId,
        poId: found.id,
        name: file.name,
        contentType: file.type || "application/octet-stream",
        buffer,
        source: "buyer",
      });
      uploaded.push(stored);
    }

    const nextAttachments = [...existing, ...uploaded];
    await db
      .update(purchaseOrder)
      .set({
        attachments: nextAttachments,
        updatedAt: new Date(),
      })
      .where(eq(purchaseOrder.id, found.id));

    logAudit({
      ctx,
      action: "upload_attachment",
      entityType: "purchase_order",
      entityId: found.id,
      changes: { added: uploaded.map((a) => a.name) },
      request,
    });

    const specCheck = await runAndSavePoSpecCheck(found.id, ctx.organizationId);

    return NextResponse.json({
      attachments: sanitizePoAttachments(nextAttachments),
      uploaded: sanitizePoAttachments(uploaded),
      specCheck,
    });
  } catch (err) {
    return handleError(err);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:bills");

    const url = new URL(request.url);
    const fileId = url.searchParams.get("fileId");
    if (!fileId) {
      return NextResponse.json({ error: "fileId is required" }, { status: 400 });
    }

    const found = await db.query.purchaseOrder.findFirst({
      where: and(
        eq(purchaseOrder.id, id),
        eq(purchaseOrder.organizationId, ctx.organizationId),
        notDeleted(purchaseOrder.deletedAt)
      ),
      columns: { id: true, attachments: true },
    });

    if (!found) return notFound("Purchase order");

    const existing: PoAttachment[] = Array.isArray(found.attachments)
      ? found.attachments
      : [];
    const target = existing.find((a) => a.id === fileId);
    if (!target) return notFound("Attachment");

    const nextAttachments = existing.filter((a) => a.id !== fileId);
    await db
      .update(purchaseOrder)
      .set({
        attachments: nextAttachments,
        updatedAt: new Date(),
      })
      .where(eq(purchaseOrder.id, found.id));

    await deleteStoredPoAttachmentKey(target.key);

    logAudit({
      ctx,
      action: "delete_attachment",
      entityType: "purchase_order",
      entityId: found.id,
      changes: { removed: target.name },
      request,
    });

    const specCheck = await runAndSavePoSpecCheck(found.id, ctx.organizationId);

    return NextResponse.json({
      attachments: sanitizePoAttachments(nextAttachments),
      specCheck,
    });
  } catch (err) {
    return handleError(err);
  }
}
