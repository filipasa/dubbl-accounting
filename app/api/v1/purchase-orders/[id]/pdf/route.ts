import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { purchaseOrder, documentTemplate, organization, requestForQuotation } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { notDeleted } from "@/lib/db/soft-delete";
import { notFound, handleError } from "@/lib/api/response";
import { generatePurchaseOrderHtml, type DocumentData } from "@/lib/documents/pdf-generator";
import { buildSenderSnapshot, formatContactAddress } from "@/lib/documents/snapshots";
import { renderInvoicePdf } from "@/lib/documents/pdf-renderer";
import { resolveTaxLabel } from "@/lib/tax/tax-label";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const ctx = await getAuthContext(request);
    const url = new URL(request.url);
    const format = url.searchParams.get("format");

    const found = await db.query.purchaseOrder.findFirst({
      where: and(
        eq(purchaseOrder.id, id),
        eq(purchaseOrder.organizationId, ctx.organizationId),
        notDeleted(purchaseOrder.deletedAt)
      ),
      with: {
        lines: {
          with: { taxRate: true },
        },
        contact: true,
      },
    });

    if (!found) return notFound("Purchase order");

    const template = await db.query.documentTemplate.findFirst({
      where: and(
        eq(documentTemplate.organizationId, ctx.organizationId),
        eq(documentTemplate.type, "purchase_order"),
        eq(documentTemplate.isDefault, true),
        notDeleted(documentTemplate.deletedAt)
      ),
    });

    const org = await db.query.organization.findFirst({
      where: eq(organization.id, ctx.organizationId),
      columns: { dateFormat: true },
    });
    const orgInfo = await buildSenderSnapshot(ctx.organizationId);

    const contactAddress = formatContactAddress(
      found.contact?.addresses as Record<string, { line1?: string; line2?: string; city?: string; state?: string; postalCode?: string; country?: string }> | null
    );

    const sourceRfq = await db.query.requestForQuotation.findFirst({
      where: and(
        eq(requestForQuotation.organizationId, ctx.organizationId),
        eq(requestForQuotation.convertedPoId, found.id),
        notDeleted(requestForQuotation.deletedAt)
      ),
      columns: { rfqNumber: true },
    });

    const baseRef = sourceRfq?.rfqNumber
      ? found.reference && !found.reference.includes(sourceRfq.rfqNumber)
        ? `${sourceRfq.rfqNumber} · ${found.reference}`
        : found.reference || sourceRfq.rfqNumber
      : found.reference;
    const pdfReference = found.supplierReference
      ? baseRef && !baseRef.includes(found.supplierReference)
        ? `${baseRef} · Supplier Ref: ${found.supplierReference}`
        : baseRef || `Supplier Ref: ${found.supplierReference}`
      : baseRef;

    const taxLabel = resolveTaxLabel(found.lines, found.taxTotal);

    const docData: DocumentData = {
      documentNumber: found.poNumber,
      issueDate: found.issueDate,
      secondDate: found.deliveryDate,
      dateFormat: org?.dateFormat || null,
      contactName: found.contact?.name ?? "Unknown",
      contactEmail: found.contact?.email ?? null,
      contactAddress,
      contactTaxNumber: found.contact?.taxNumber ?? null,
      lines: found.lines.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        taxAmount: l.taxAmount,
        amount: l.amount,
        taxRate: l.taxRate ? { name: l.taxRate.name, rate: l.taxRate.rate } : null,
      })),
      subtotal: found.subtotal,
      taxTotal: found.taxTotal,
      taxLabel,
      total: found.total,
      currencyCode: found.currencyCode,
      reference: pdfReference,
      notes: found.notes,
    };

    const templateSettings = template || {};

    if (format === "pdf") {
      const pdfBuffer = await renderInvoicePdf(
        {
          invoiceNumber: docData.documentNumber,
          issueDate: docData.issueDate,
          dueDate: docData.secondDate || docData.issueDate,
          dateFormat: org?.dateFormat || null,
          lines: docData.lines,
          subtotal: docData.subtotal,
          taxTotal: docData.taxTotal,
          taxLabel,
          total: docData.total,
          currencyCode: docData.currencyCode,
          reference: docData.reference,
          notes: docData.notes,
        },
        orgInfo,
        {
          name: docData.contactName,
          email: docData.contactEmail,
          address: contactAddress,
          taxNumber: docData.contactTaxNumber,
        },
        templateSettings,
        {
          title: "Purchase Order",
          numberLabel: "PO number",
          partyLabel: "Supplier",
          amountLabel: "Order total",
          taxLabel: taxLabel ?? undefined,
          // A PO isn't "due" — show the delivery date (when set) and the order total.
          dateLabel: docData.secondDate ? "Expected Ready" : null,
          summaryNoun: null,
        }
      );

      return new NextResponse(new Uint8Array(pdfBuffer), {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="purchase-order-${found.poNumber}.pdf"`,
        },
      });
    }

    const html = generatePurchaseOrderHtml(docData, orgInfo, templateSettings);

    return new NextResponse(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (err) {
    return handleError(err);
  }
}
