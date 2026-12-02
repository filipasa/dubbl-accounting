import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requestForQuotation, organization } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { notDeleted } from "@/lib/db/soft-delete";
import { notFound, handleError } from "@/lib/api/response";
import { buildSenderSnapshot, buildRecipientSnapshot } from "@/lib/documents/snapshots";
import { renderRfqPdf } from "@/lib/documents/rfq-document";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const ctx = await getAuthContext(request);
    const url = new URL(request.url);
    const isDownload = url.searchParams.get("download") === "1";

    const found = await db.query.requestForQuotation.findFirst({
      where: and(
        eq(requestForQuotation.id, id),
        eq(requestForQuotation.organizationId, ctx.organizationId),
        notDeleted(requestForQuotation.deletedAt)
      ),
      with: {
        contact: true,
        lines: {
          orderBy: (l, { asc }) => [asc(l.sortOrder)],
        },
      },
    });

    if (!found) return notFound("Request for quotation");

    const org = await db.query.organization.findFirst({
      where: eq(organization.id, ctx.organizationId),
      columns: { dateFormat: true },
    });
    const orgInfo = await buildSenderSnapshot(ctx.organizationId);
    const contactInfo = found.contact
      ? buildRecipientSnapshot(found.contact)
      : { name: "Unknown" };

    const pdfBuffer = await renderRfqPdf(
      {
        rfqNumber: found.rfqNumber,
        issueDate: found.issueDate,
        responseDeadline: found.responseDeadline,
        dateFormat: org?.dateFormat || null,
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
        "Content-Disposition": `${isDownload ? "attachment" : "inline"}; filename="rfq-${found.rfqNumber}.pdf"`,
      },
    });
  } catch (err) {
    return handleError(err);
  }
}
