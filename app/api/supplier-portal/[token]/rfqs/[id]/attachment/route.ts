import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requestForQuotation } from "@/lib/db/schema";
import { eq, and, ne } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import {
  resolveSupplierPortalToken,
  logSupplierPortalActivity,
} from "@/lib/portal/supplier-auth";
import { getObjectBuffer } from "@/lib/s3";

function buildContentDisposition(filename: string): string {
  const asciiFallback =
    filename
      .replace(/[^\x20-\x7E]/g, "_")
      .replace(/["\\]/g, "_")
      .trim() || "supplier-quote";
  const encodedUtf8 = encodeURIComponent(filename);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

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

    const found = await db.query.requestForQuotation.findFirst({
      where: and(
        eq(requestForQuotation.id, id),
        eq(requestForQuotation.organizationId, ctx.organizationId),
        eq(requestForQuotation.contactId, ctx.contactId),
        ne(requestForQuotation.status, "draft"),
        notDeleted(requestForQuotation.deletedAt)
      ),
    });

    if (!found) {
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }

    const list =
      Array.isArray(found.attachments) && found.attachments.length > 0
        ? found.attachments
        : found.attachmentKey
        ? [
            {
              id: "legacy-0",
              name: found.attachmentName || "supplier-quote",
              key: found.attachmentKey,
              contentType:
                found.attachmentContentType || "application/octet-stream",
            },
          ]
        : [];

    const selected = fileId
      ? list.find((a) => a.id === fileId)
      : list[0];

    if (!selected || !selected.key) {
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }

    logSupplierPortalActivity(
      ctx.accessId,
      "download_rfq_attachment",
      "request_for_quotation",
      found.id,
      request
    );

    const filename = selected.name || "supplier-quote";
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
  } catch (err) {
    console.error("[Supplier Portal RFQ Attachment] Error:", err);
    return NextResponse.json(
      { error: "Failed to download attachment" },
      { status: 500 }
    );
  }
}
