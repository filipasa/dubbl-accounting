import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requestForQuotation } from "@/lib/db/schema";
import { eq, and, ne } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import { buildSenderSnapshot, buildRecipientSnapshot } from "@/lib/documents/snapshots";
import { renderRfqPdf } from "@/lib/documents/rfq-document";
import {
  resolveSupplierPortalToken,
  logSupplierPortalActivity,
} from "@/lib/portal/supplier-auth";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string; id: string }> }
) {
  try {
    const { token, id } = await params;
    const resolved = await resolveSupplierPortalToken(token);
    if (!resolved.ok) return resolved.response;
    const { ctx } = resolved;

    const found = await db.query.requestForQuotation.findFirst({
      where: and(
        eq(requestForQuotation.id, id),
        eq(requestForQuotation.organizationId, ctx.organizationId),
        eq(requestForQuotation.contactId, ctx.contactId),
        ne(requestForQuotation.status, "draft"),
        notDeleted(requestForQuotation.deletedAt)
      ),
      with: {
        contact: true,
        lines: {
          orderBy: (l, { asc }) => [asc(l.sortOrder)],
        },
      },
    });

    if (!found) {
      return NextResponse.json({ error: "RFQ not found" }, { status: 404 });
    }

    logSupplierPortalActivity(ctx.accessId, "download_rfq_pdf", "rfq", found.id, request);

    const orgInfo = await buildSenderSnapshot(ctx.organizationId);
    const contactInfo = found.contact
      ? buildRecipientSnapshot(found.contact)
      : { name: ctx.contact.name };

    const pdfBuffer = await renderRfqPdf(
      {
        rfqNumber: found.rfqNumber,
        issueDate: found.issueDate,
        responseDeadline: found.responseDeadline,
        dateFormat: ctx.organization.dateFormat || null,
        reference: found.reference,
        notes: found.notes,
        lines: found.lines.map((l) => ({
          description: l.description,
          shortDescription: l.shortDescription,
          quantity: l.quantity,
        })),
      },
      orgInfo,
      contactInfo
    );

    return new NextResponse(new Uint8Array(pdfBuffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="rfq-${found.rfqNumber}.pdf"`,
      },
    });
  } catch (err) {
    console.error("[Supplier Portal RFQ PDF] Error:", err);
    return NextResponse.json(
      { error: "Failed to generate RFQ PDF" },
      { status: 500 }
    );
  }
}
