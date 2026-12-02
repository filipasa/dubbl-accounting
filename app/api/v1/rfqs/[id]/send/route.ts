import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requestForQuotation, organization } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { requireRole } from "@/lib/api/require-role";
import { handleError, notFound } from "@/lib/api/response";
import { notDeleted } from "@/lib/db/soft-delete";
import { logAudit } from "@/lib/api/audit";
import { buildSenderSnapshot, buildRecipientSnapshot } from "@/lib/documents/snapshots";
import { renderRfqPdf } from "@/lib/documents/rfq-document";
import { sendDocumentEmail } from "@/lib/email/document-sender";
import { renderDocumentEmailHtml } from "@/lib/email/render-document-email";
import { resolvePublicBaseUrl } from "@/lib/public-url";
import { randomBytes } from "crypto";
import { z } from "zod";

const templatePropsSchema = z.object({
  organizationName: z.string(),
  contactName: z.string(),
  documentType: z.string(),
  documentNumber: z.string(),
  personalMessage: z.string().optional(),
  amountFormatted: z.string().optional(),
  dueDateFormatted: z.string().optional(),
  issueDateFormatted: z.string().optional(),
  viewUrl: z.string().optional(),
  buttonLabel: z.string().optional(),
});

const sendBodySchema = z.object({
  sendEmail: z.literal(true),
  recipientEmail: z.string().email(),
  subject: z.string().min(1),
  templateProps: templatePropsSchema,
  attachPdf: z.boolean().default(true),
});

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
      with: {
        contact: true,
        lines: {
          orderBy: (l, { asc }) => [asc(l.sortOrder)],
        },
      },
    });

    if (!found) return notFound("Request for quotation");
    if (found.status === "converted" || found.status === "cancelled") {
      return NextResponse.json(
        { error: "Converted or cancelled RFQs cannot be sent" },
        { status: 400 }
      );
    }

    // Ensure RFQ has a public response token for the supplier submission form
    let responseToken = found.responseToken;
    if (!responseToken) {
      responseToken = randomBytes(24).toString("hex");
      await db
        .update(requestForQuotation)
        .set({ responseToken })
        .where(eq(requestForQuotation.id, id));
    }

    const rawBody = await request.json().catch(() => ({}));
    const emailParsed = sendBodySchema.safeParse(rawBody);

    if (emailParsed.success) {
      const { recipientEmail, subject, templateProps, attachPdf } = emailParsed.data;
      const baseUrl = resolvePublicBaseUrl(request);

      // Never show "Amount due £0.00" on an RFQ email; include Submit Quotation button
      const cleanedTemplateProps = {
        ...templateProps,
        documentType: "rfq",
        amountFormatted: undefined,
        viewUrl: `${baseUrl}/rfq/${responseToken}`,
        buttonLabel: "Submit Quotation",
      };

      const html = await renderDocumentEmailHtml(cleanedTemplateProps);
      const org = await db.query.organization.findFirst({
        where: eq(organization.id, ctx.organizationId),
      });

      let pdfBuffer: Buffer | undefined;
      let pdfFilename: string | undefined;

      if (attachPdf) {
        try {
          const orgInfo = await buildSenderSnapshot(ctx.organizationId);
          const contactInfo = found.contact
            ? buildRecipientSnapshot(found.contact)
            : { name: "Unknown" };

          const buf = await renderRfqPdf(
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
          pdfBuffer = Buffer.from(buf);
          pdfFilename = `rfq-${found.rfqNumber}.pdf`;
        } catch (pdfErr) {
          console.error("[RFQ Send] Failed to render PDF:", pdfErr);
        }
      }

      await sendDocumentEmail({
        orgId: ctx.organizationId,
        userId: ctx.userId,
        documentType: "rfq",
        documentId: id,
        recipientEmail,
        subject,
        body: html,
        attachPdf: Boolean(pdfBuffer),
        pdfBuffer,
        pdfFilename,
        replyTo: org?.contactEmail || undefined,
      });
    }

    const nextStatus = found.status === "draft" ? "sent" : found.status;
    const [updated] = await db
      .update(requestForQuotation)
      .set({
        status: nextStatus,
        sentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(requestForQuotation.id, id))
      .returning();

    logAudit({
      ctx,
      action: "send",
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
