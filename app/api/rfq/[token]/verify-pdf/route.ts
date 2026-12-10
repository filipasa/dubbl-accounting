import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requestForQuotation } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import {
  verifySpecAgainstDocuments,
  isSpecCheckableFile,
  loadAttachmentBuffer,
  MAX_SPEC_CHECK_FILE_BYTES,
  type SpecDocumentInput,
} from "@/lib/purchases/spec-verifier";

export const maxDuration = 60;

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
      with: {
        lines: { orderBy: (l, { asc }) => [asc(l.sortOrder)] },
      },
    });

    if (!rfq) {
      return NextResponse.json(
        { error: "Request for quotation not found" },
        { status: 404 }
      );
    }

    const formData = await request.formData();
    const docs: SpecDocumentInput[] = [];

    // Include any retained attachments from a previous submission (during revision)
    const keepRaw = formData.get("keepAttachmentIds");
    if (typeof keepRaw === "string" && keepRaw.trim()) {
      try {
        const keepIds = new Set(
          (JSON.parse(keepRaw) as unknown[]).map(String)
        );
        const existingList =
          Array.isArray(rfq.attachments) && rfq.attachments.length > 0
            ? rfq.attachments
            : rfq.attachmentKey && rfq.attachmentName
            ? [
                {
                  id: "legacy-0",
                  name: rfq.attachmentName,
                  key: rfq.attachmentKey,
                  contentType:
                    rfq.attachmentContentType || "application/octet-stream",
                },
              ]
            : [];

        for (const att of existingList) {
          if (!keepIds.has(att.id)) continue;
          if (!isSpecCheckableFile(att.name, att.contentType)) continue;
          const loaded = await loadAttachmentBuffer(att.key);
          if (!loaded || loaded.buffer.length === 0) continue;
          if (loaded.buffer.length > MAX_SPEC_CHECK_FILE_BYTES) continue;
          docs.push({
            name: att.name,
            contentType: loaded.contentType || att.contentType || "application/pdf",
            buffer: loaded.buffer,
          });
        }
      } catch {
        // ignore malformed keepAttachmentIds
      }
    }

    // Add newly attached files from the supplier's form
    const entries = [...formData.getAll("files"), ...formData.getAll("file")];
    for (const entry of entries) {
      if (
        !entry ||
        typeof entry !== "object" ||
        !("arrayBuffer" in entry) ||
        entry.size === 0
      ) {
        continue;
      }
      const file = entry as File;
      if (!isSpecCheckableFile(file.name, file.type)) continue;
      if (file.size > MAX_SPEC_CHECK_FILE_BYTES) continue;
      const buf = Buffer.from(await file.arrayBuffer());
      docs.push({
        name: file.name,
        contentType: file.type || "application/pdf",
        buffer: buf,
      });
    }

    if (docs.length === 0) {
      return NextResponse.json({ specCheck: null });
    }

    const specCheck = await verifySpecAgainstDocuments({
      documentType: "rfq",
      documentNumber: rfq.rfqNumber,
      notes: rfq.notes,
      lines: rfq.lines.map((l, i) => ({
        lineNumber: i + 1,
        description: l.description,
        shortDescription: l.shortDescription,
        quantity: l.quantity / 100,
      })),
      documents: docs.slice(0, 6),
    });

    return NextResponse.json({ specCheck });
  } catch (err) {
    console.error("[Public RFQ Verify PDF] Error:", err);
    return NextResponse.json({
      specCheck: {
        status: "error",
        checkedAt: new Date().toISOString(),
        checkedFiles: [],
        summary:
          "Automatic specification check was temporarily unavailable. Please review your PDF manually.",
        discrepancies: [],
        missingFromPdf: [],
        matchedHighlights: [],
      },
    });
  }
}
