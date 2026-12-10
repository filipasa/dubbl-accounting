import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { uploadObject, getObjectBuffer, deleteObject } from "@/lib/s3";

export interface PoAttachment {
  id: string;
  name: string;
  key: string;
  contentType: string;
  size?: number;
  uploadedAt?: string;
  source?: "buyer" | "supplier" | "email";
}

export type PublicPoAttachment = Omit<PoAttachment, "key">;

export const MAX_PO_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
  "text/csv",
  "text/plain",
]);

const ALLOWED_EXTENSIONS = new Set([
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".xlsx",
  ".xls",
  ".docx",
  ".doc",
  ".csv",
  ".txt",
]);

function hasS3Config(): boolean {
  return Boolean(
    process.env.S3_ACCESS_KEY_ID &&
      process.env.S3_SECRET_ACCESS_KEY &&
      process.env.S3_BUCKET
  );
}

export function sanitizePoAttachments(
  attachments: PoAttachment[] | null | undefined
): PublicPoAttachment[] {
  if (!Array.isArray(attachments)) return [];
  return attachments.map(({ id, name, contentType, size, uploadedAt, source }) => ({
    id,
    name,
    contentType,
    size,
    uploadedAt,
    source,
  }));
}

export function validatePoAttachment(
  name: string,
  contentType: string,
  size: number
): string | null {
  if (size <= 0) {
    return `"${name}" is empty.`;
  }
  if (size > MAX_PO_ATTACHMENT_BYTES) {
    return `"${name}" exceeds the 10 MB per-file limit.`;
  }
  const mime = (contentType || "application/octet-stream").split(";")[0].trim().toLowerCase();
  const dotIdx = name.lastIndexOf(".");
  const ext = dotIdx >= 0 ? name.slice(dotIdx).toLowerCase() : "";

  if (mime === "application/octet-stream") {
    if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
      return `Unsupported file type for "${name}". Please upload PDF, image, Word, Excel, or CSV.`;
    }
    return null;
  }

  if (!ALLOWED_MIME_TYPES.has(mime) && !(ext && ALLOWED_EXTENSIONS.has(ext))) {
    return `Unsupported file type for "${name}". Please upload PDF, image, Word, Excel, or CSV.`;
  }

  return null;
}

export async function storePoAttachment(params: {
  orgId: string;
  poId: string;
  name: string;
  contentType: string;
  buffer: Buffer;
  source: "buyer" | "supplier" | "email";
  id?: string;
}): Promise<PoAttachment> {
  const id = params.id || randomUUID();
  const mime =
    (params.contentType || "application/octet-stream").split(";")[0].trim() ||
    "application/octet-stream";
  const safeName = params.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "document.pdf";
  const s3Key = `purchase-orders/${params.orgId}/${params.poId}/${Date.now()}-${id.slice(0, 8)}-${safeName}`;

  let key: string;
  if (hasS3Config()) {
    try {
      await uploadObject(s3Key, params.buffer, mime);
      key = s3Key;
    } catch (s3Err) {
      console.error(
        "[PO Attachment] S3 upload failed, falling back to inline data URI:",
        s3Err
      );
      key = `data:${mime};base64,${params.buffer.toString("base64")}`;
    }
  } else {
    key = `data:${mime};base64,${params.buffer.toString("base64")}`;
  }

  return {
    id,
    name: params.name || safeName,
    key,
    contentType: mime,
    size: params.buffer.length,
    uploadedAt: new Date().toISOString(),
    source: params.source,
  };
}

export async function deleteStoredPoAttachmentKey(key: string): Promise<void> {
  if (!key || key.startsWith("data:") || !hasS3Config()) return;
  try {
    await deleteObject(key);
  } catch (err) {
    console.warn("[PO Attachment] Failed to delete S3 object:", err);
  }
}

function buildContentDisposition(filename: string): string {
  const asciiFallback =
    filename
      .replace(/[^\x20-\x7E]/g, "_")
      .replace(/["\\]/g, "_")
      .trim() || "order-document";
  const encodedUtf8 = encodeURIComponent(filename);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

export async function buildPoAttachmentDownloadResponse(
  selected: PoAttachment
): Promise<NextResponse> {
  const filename = selected.name || "order-document.pdf";
  const disposition = buildContentDisposition(filename);

  if (selected.key.startsWith("data:")) {
    const match = selected.key.match(/^data:([^;]+);base64,(.*)$/);
    if (!match) {
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }
    const contentType =
      match[1] || selected.contentType || "application/octet-stream";
    const buf = Buffer.from(match[2], "base64");
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": disposition,
      },
    });
  }

  const { buffer, contentType } = await getObjectBuffer(selected.key);
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type":
        contentType || selected.contentType || "application/octet-stream",
      "Content-Disposition": disposition,
    },
  });
}
