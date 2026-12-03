import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { requestForQuotation } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import { uploadObject, getUploadUrl } from "@/lib/s3";

export const maxDuration = 60;

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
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
]);

function hasS3Config(): boolean {
  return Boolean(
    process.env.S3_ACCESS_KEY_ID &&
      process.env.S3_SECRET_ACCESS_KEY &&
      process.env.S3_BUCKET
  );
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;
    if (!token || token.length < 16) {
      return NextResponse.json({ error: "Invalid link" }, { status: 404 });
    }

    const rfq = await db.query.requestForQuotation.findFirst({
      where: and(
        eq(requestForQuotation.responseToken, token),
        notDeleted(requestForQuotation.deletedAt)
      ),
      columns: {
        id: true,
        organizationId: true,
        status: true,
      },
    });

    if (!rfq) {
      return NextResponse.json(
        { error: "Request for quotation not found" },
        { status: 404 }
      );
    }

    if (
      rfq.status === "received" ||
      rfq.status === "converted" ||
      rfq.status === "cancelled"
    ) {
      return NextResponse.json(
        { error: "This RFQ is no longer accepting file uploads." },
        { status: 400 }
      );
    }

    const contentType = request.headers.get("content-type") || "";

    // Option 1: Request a presigned S3 upload URL (used for files > 4 MB to bypass Vercel's 4.5 MB body limit)
    if (contentType.includes("application/json")) {
      const body = await request.json().catch(() => ({}));
      if (body?.action === "presign") {
        const name = String(body.name || "document").trim();
        const mime = String(body.contentType || "application/octet-stream").trim();
        const size = Number(body.size || 0);

        if (size > MAX_FILE_BYTES) {
          return NextResponse.json(
            { error: `"${name}" exceeds the 10 MB per-file limit.` },
            { status: 400 }
          );
        }
        if (mime !== "application/octet-stream" && !ALLOWED_MIME_TYPES.has(mime)) {
          return NextResponse.json(
            { error: `Unsupported file type for "${name}". Please upload PDF, image, Word, Excel, or CSV.` },
            { status: 400 }
          );
        }
        if (!hasS3Config()) {
          return NextResponse.json(
            { error: "Direct large-file upload is not configured. Please keep files under 4 MB." },
            { status: 400 }
          );
        }

        const id = randomUUID();
        const safeName = name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
        const key = `rfqs/${rfq.organizationId}/${rfq.id}/${Date.now()}-${id.slice(0, 8)}-${safeName}`;
        const uploadUrl = await getUploadUrl(key, mime);

        return NextResponse.json({
          uploadUrl,
          attachment: {
            id,
            name,
            key,
            contentType: mime,
            size,
          },
        });
      }

      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }

    // Option 2: Direct single-file multipart upload (safe for files <= 4 MB on Vercel)
    const formData = await request.formData();
    const entry = formData.get("file");
    if (!entry || typeof entry !== "object" || !("arrayBuffer" in entry) || entry.size === 0) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    const file = entry as File;
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json(
        { error: `"${file.name}" exceeds the 10 MB per-file limit.` },
        { status: 400 }
      );
    }

    const mime = file.type || "application/octet-stream";
    if (mime !== "application/octet-stream" && !ALLOWED_MIME_TYPES.has(mime)) {
      return NextResponse.json(
        { error: `Unsupported file type for "${file.name}". Please upload PDF, image, Word, Excel, or CSV.` },
        { status: 400 }
      );
    }

    const fileBuf = Buffer.from(await file.arrayBuffer());
    const id = randomUUID();
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
    const s3Key = `rfqs/${rfq.organizationId}/${rfq.id}/${Date.now()}-${id.slice(0, 8)}-${safeName}`;

    let key: string;
    if (hasS3Config()) {
      try {
        await uploadObject(s3Key, fileBuf, mime);
        key = s3Key;
      } catch (s3Err) {
        console.error("[Public RFQ Upload] S3 upload failed, falling back to inline data URI:", s3Err);
        key = `data:${mime};base64,${fileBuf.toString("base64")}`;
      }
    } else {
      key = `data:${mime};base64,${fileBuf.toString("base64")}`;
    }

    return NextResponse.json({
      attachment: {
        id,
        name: file.name,
        key,
        contentType: mime,
        size: file.size,
      },
    });
  } catch (err) {
    console.error("[Public RFQ Upload] Error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to upload file" },
      { status: 500 }
    );
  }
}
