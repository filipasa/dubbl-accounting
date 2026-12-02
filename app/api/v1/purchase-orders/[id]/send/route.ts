import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { purchaseOrder, documentTemplate, organization } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { requireRole } from "@/lib/api/require-role";
import { handleError, notFound } from "@/lib/api/response";
import { notDeleted } from "@/lib/db/soft-delete";
import { logAudit } from "@/lib/api/audit";
import { sendDocumentEmail } from "@/lib/email/document-sender";
import { renderDocumentEmailHtml } from "@/lib/email/render-document-email";
import { formatContactAddress } from "@/lib/documents/snapshots";
import { resolveTaxLabel } from "@/lib/tax/tax-label";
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
    requireRole(ctx, "approve:bills");

    const found = await db.query.purchaseOrder.findFirst({
      where: and(
        eq(purchaseOrder.id, id),
        eq(purchaseOrder.organizationId, ctx.organizationId),
        notDeleted(purchaseOrder.deletedAt)
      ),
      with: {
        lines: {
          with: { taxRate: true },
          orderBy: (l, { asc }) => [asc(l.sortOrder)],
        },
        contact: true,
      },
    });

    if (!found) return notFound("Purchase order");
    if (found.status === "void" || found.status === "closed") {
      return NextResponse.json(
        { error: "Void or closed purchase orders cannot be sent" },
        { status: 400 }
      );
    }

    const rawBody = await request.json().catch(() => ({}));
    const emailParsed = sendBodySchema.safeParse(rawBody);

    if (emailParsed.success) {
      const { recipientEmail, subject, templateProps, attachPdf } = emailParsed.data;
      const html = await renderDocumentEmailHtml(templateProps);
      const org = await db.query.organization.findFirst({
        where: eq(organization.id, ctx.organizationId),
      });

      let pdfBuffer: Buffer | undefined;
      let pdfFilename: string | undefined;

      if (attachPdf) {
        try {
          const template = await db.query.documentTemplate.findFirst({
            where: and(
              eq(documentTemplate.organizationId, ctx.organizationId),
              eq(documentTemplate.type, "purchase_order"),
              eq(documentTemplate.isDefault, true),
              notDeleted(documentTemplate.deletedAt)
            ),
          });

          const orgAddress = [
            org?.addressStreet,
            org?.addressCity,
            org?.addressState,
            org?.addressPostalCode,
            org?.addressCountry,
          ]
            .filter(Boolean)
            .join(", ");

          const orgInfo = {
            name: org?.name || "Company",
            address: orgAddress || null,
            taxId: org?.taxId || null,
            registrationNumber: org?.businessRegistrationNumber || null,
            phone: org?.contactPhone || null,
            email: org?.contactEmail || null,
            countryCode: org?.countryCode || null,
            dateFormat: org?.dateFormat || null,
          };

          const contactAddress = formatContactAddress(
            found.contact?.addresses as Record<
              string,
              {
                line1?: string;
                line2?: string;
                city?: string;
                state?: string;
                postalCode?: string;
                country?: string;
              }
            > | null
          );

          const taxLabel = resolveTaxLabel(found.lines, found.taxTotal);
          const { renderInvoicePdf } = await import("@/lib/documents/pdf-renderer");
          const buf = await renderInvoicePdf(
            {
              invoiceNumber: found.poNumber,
              issueDate: found.issueDate,
              dueDate: found.deliveryDate || found.issueDate,
              dateFormat: org?.dateFormat || null,
              lines: found.lines.map((l) => ({
                description: l.description,
                quantity: l.quantity,
                unitPrice: l.unitPrice,
                taxAmount: l.taxAmount,
                amount: l.amount,
                taxRate: l.taxRate
                  ? { name: l.taxRate.name, rate: l.taxRate.rate }
                  : null,
              })),
              subtotal: found.subtotal,
              taxTotal: found.taxTotal,
              taxLabel,
              total: found.total,
              currencyCode: found.currencyCode,
              reference: found.reference,
              notes: found.notes,
            },
            orgInfo,
            {
              name: found.contact?.name ?? "Unknown",
              email: found.contact?.email ?? null,
              address: contactAddress,
              taxNumber: found.contact?.taxNumber ?? null,
            },
            template || {},
            {
              title: "Purchase Order",
              numberLabel: "PO number",
              partyLabel: "Supplier",
              amountLabel: "Order total",
              taxLabel: taxLabel ?? undefined,
              dateLabel: found.deliveryDate ? "Delivery date" : null,
              summaryNoun: null,
            }
          );

          pdfBuffer = Buffer.from(buf);
          pdfFilename = `purchase-order-${found.poNumber}.pdf`;
        } catch (pdfErr) {
          console.error("[PO Send] Failed to render PDF:", pdfErr);
        }
      }

      await sendDocumentEmail({
        orgId: ctx.organizationId,
        userId: ctx.userId,
        documentType: "purchase_order",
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
      .update(purchaseOrder)
      .set({
        status: nextStatus,
        sentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(purchaseOrder.id, id))
      .returning();

    logAudit({
      ctx,
      action: "send",
      entityType: "purchase_order",
      entityId: id,
      changes: { previousStatus: found.status },
      request,
    });

    return NextResponse.json({ purchaseOrder: updated });
  } catch (err) {
    return handleError(err);
  }
}
