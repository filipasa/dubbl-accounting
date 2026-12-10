import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { purchaseOrder } from "@/lib/db/schema";
import { eq, and, ne } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import {
  resolveSupplierPortalToken,
  logSupplierPortalActivity,
} from "@/lib/portal/supplier-auth";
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
  { params }: { params: Promise<{ token: string; id: string }> }
) {
  try {
    const { token, id } = await params;
    const resolved = await resolveSupplierPortalToken(token);
    if (!resolved.ok) return resolved.response;
    const { ctx } = resolved;

    const url = new URL(request.url);
    const fileId = url.searchParams.get("fileId");

    const found = await db.query.purchaseOrder.findFirst({
      where: and(
        eq(purchaseOrder.id, id),
        eq(purchaseOrder.organizationId, ctx.organizationId),
        eq(purchaseOrder.contactId, ctx.contactId),
        ne(purchaseOrder.status, "draft"),
        notDeleted(purchaseOrder.deletedAt)
      ),
      columns: { id: true, attachments: true },
    });

    if (!found) {
      return NextResponse.json({ error: "Purchase order not found" }, { status: 404 });
    }

    const list: PoAttachment[] = Array.isArray(found.attachments)
      ? found.attachments
      : [];

    if (!fileId) {
      return NextResponse.json({ attachments: sanitizePoAttachments(list) });
    }

    const selected = list.find((a) => a.id === fileId);
    if (!selected || !selected.key) {
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }

    logSupplierPortalActivity(
      ctx.accessId,
      "download_po_attachment",
      "purchase_order",
      found.id,
      request
    );

    return await buildPoAttachmentDownloadResponse(selected);
  } catch (err) {
    console.error("[Supplier Portal PO Attachment GET] Error:", err);
    return NextResponse.json(
      { error: "Failed to download attachment" },
      { status: 500 }
    );
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string; id: string }> }
) {
  try {
    const { token, id } = await params;
    const resolved = await resolveSupplierPortalToken(token);
    if (!resolved.ok) return resolved.response;
    const { ctx } = resolved;

    const found = await db.query.purchaseOrder.findFirst({
      where: and(
        eq(purchaseOrder.id, id),
        eq(purchaseOrder.organizationId, ctx.organizationId),
        eq(purchaseOrder.contactId, ctx.contactId),
        notDeleted(purchaseOrder.deletedAt)
      ),
      columns: { id: true, status: true, attachments: true },
    });

    if (!found) {
      return NextResponse.json({ error: "Purchase order not found" }, { status: 404 });
    }

    if (found.status !== "sent" && found.status !== "partial") {
      return NextResponse.json(
        { error: "Attachments can only be uploaded on open purchase orders." },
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
        source: "supplier",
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

    // Silent save — intentionally no email notification
    logSupplierPortalActivity(
      ctx.accessId,
      "upload_po_attachment",
      "purchase_order",
      found.id,
      request
    );

    const specCheck = await runAndSavePoSpecCheck(found.id, ctx.organizationId);

    return NextResponse.json({
      attachments: sanitizePoAttachments(nextAttachments),
      uploaded: sanitizePoAttachments(uploaded),
      specCheck,
    });
  } catch (err) {
    console.error("[Supplier Portal PO Attachment POST] Error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to upload file" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ token: string; id: string }> }
) {
  try {
    const { token, id } = await params;
    const resolved = await resolveSupplierPortalToken(token);
    if (!resolved.ok) return resolved.response;
    const { ctx } = resolved;

    const url = new URL(request.url);
    const fileId = url.searchParams.get("fileId");
    if (!fileId) {
      return NextResponse.json({ error: "fileId is required" }, { status: 400 });
    }

    const found = await db.query.purchaseOrder.findFirst({
      where: and(
        eq(purchaseOrder.id, id),
        eq(purchaseOrder.organizationId, ctx.organizationId),
        eq(purchaseOrder.contactId, ctx.contactId),
        notDeleted(purchaseOrder.deletedAt)
      ),
      columns: { id: true, status: true, attachments: true },
    });

    if (!found) {
      return NextResponse.json({ error: "Purchase order not found" }, { status: 404 });
    }

    if (found.status !== "sent" && found.status !== "partial") {
      return NextResponse.json(
        { error: "Attachments can only be removed on open purchase orders." },
        { status: 400 }
      );
    }

    const existing: PoAttachment[] = Array.isArray(found.attachments)
      ? found.attachments
      : [];
    const target = existing.find((a) => a.id === fileId);
    if (!target) {
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }
    if (target.source !== "supplier") {
      return NextResponse.json(
        { error: "You can only remove files uploaded by your team." },
        { status: 403 }
      );
    }

    const nextAttachments = existing.filter((a) => a.id !== fileId);
    await db
      .update(purchaseOrder)
      .set({
        attachments: nextAttachments,
        updatedAt: new Date(),
      })
      .where(eq(purchaseOrder.id, found.id));

    await deleteStoredPoAttachmentKey(target.key);

    logSupplierPortalActivity(
      ctx.accessId,
      "delete_po_attachment",
      "purchase_order",
      found.id,
      request
    );

    const specCheck = await runAndSavePoSpecCheck(found.id, ctx.organizationId);

    return NextResponse.json({
      attachments: sanitizePoAttachments(nextAttachments),
      specCheck,
    });
  } catch (err) {
    console.error("[Supplier Portal PO Attachment DELETE] Error:", err);
    return NextResponse.json(
      { error: "Failed to delete attachment" },
      { status: 500 }
    );
  }
}
