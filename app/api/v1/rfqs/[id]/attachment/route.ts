import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requestForQuotation } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { notDeleted } from "@/lib/db/soft-delete";
import { notFound, handleError } from "@/lib/api/response";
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
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const ctx = await getAuthContext(request);

    const found = await db.query.requestForQuotation.findFirst({
      where: and(
        eq(requestForQuotation.id, id),
        eq(requestForQuotation.organizationId, ctx.organizationId),
        notDeleted(requestForQuotation.deletedAt)
      ),
    });

    if (!found || !found.attachmentKey) {
      return notFound("Attachment");
    }

    const filename = found.attachmentName || "supplier-quote";
    const disposition = buildContentDisposition(filename);

    if (found.attachmentKey.startsWith("data:")) {
      const match = found.attachmentKey.match(/^data:([^;]+);base64,(.*)$/);
      if (!match) return notFound("Attachment");
      const contentType =
        match[1] || found.attachmentContentType || "application/octet-stream";
      const buf = Buffer.from(match[2], "base64");
      return new NextResponse(new Uint8Array(buf), {
        headers: {
          "Content-Type": contentType,
          "Content-Disposition": disposition,
        },
      });
    }

    const { buffer, contentType } = await getObjectBuffer(found.attachmentKey);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type":
          contentType ||
          found.attachmentContentType ||
          "application/octet-stream",
        "Content-Disposition": disposition,
      },
    });
  } catch (err) {
    return handleError(err);
  }
}
