import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { purchaseOrder, documentTemplate, requestForQuotation } from "@/lib/db/schema";
import { eq, and, ne } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import { formatContactAddress } from "@/lib/documents/snapshots";
import { resolveTaxLabel } from "@/lib/tax/tax-label";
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

    const found = await db.query.purchaseOrder.findFirst({
      where: and(
        eq(purchaseOrder.id, id),
        eq(purchaseOrder.organizationId, ctx.organizationId),
        eq(purchaseOrder.contactId, ctx.contactId),
        ne(purchaseOrder.status, "draft"),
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

    if (!found) {
      return NextResponse.json(
        { error: "Purchase order not found" },
        { status: 404 }
      );
    }

    logSupplierPortalActivity(
      ctx.accessId,
      "download_po_pdf",
      "purchase_order",
      found.id,
      request
    );

    const template = await db.query.documentTemplate.findFirst({
      where: and(
        eq(documentTemplate.organizationId, ctx.organizationId),
        eq(documentTemplate.type, "purchase_order"),
        eq(documentTemplate.isDefault, true),
        notDeleted(documentTemplate.deletedAt)
      ),
    });

    const org = ctx.organization;
    const orgAddress = [
      org.addressStreet,
      org.addressCity,
      org.addressState,
      org.addressPostalCode,
      org.addressCountry,
    ]
      .filter(Boolean)
      .join(", ");

    const orgInfo = {
      name: org.name || "Company",
      address: orgAddress || null,
      taxId: org.taxId || null,
      registrationNumber: org.businessRegistrationNumber || null,
      phone: org.contactPhone || null,
      email: org.contactEmail || null,
      countryCode: org.countryCode || null,
      dateFormat: org.dateFormat || null,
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
    const { renderInvoicePdf } = await import("@/lib/documents/pdf-renderer");
    const pdfBuffer = await renderInvoicePdf(
      {
        invoiceNumber: found.poNumber,
        issueDate: found.issueDate,
        dueDate: found.deliveryDate || found.issueDate,
        dateFormat: org.dateFormat || null,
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
      },
      orgInfo,
      {
        name: found.contact?.name ?? ctx.contact.name,
        email: found.contact?.email ?? ctx.contact.email,
        address: contactAddress,
        taxNumber: found.contact?.taxNumber ?? ctx.contact.taxNumber,
      },
      template || {},
      {
        title: "Purchase Order",
        numberLabel: "PO number",
        partyLabel: "Supplier",
        amountLabel: "Order total",
        taxLabel: taxLabel ?? undefined,
        dateLabel: found.deliveryDate ? "Expected Ready" : null,
        summaryNoun: null,
      }
    );

    return new NextResponse(new Uint8Array(pdfBuffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="purchase-order-${found.poNumber}.pdf"`,
      },
    });
  } catch (err) {
    console.error("[Supplier Portal PO PDF] Error:", err);
    return NextResponse.json(
      { error: "Failed to generate Purchase Order PDF" },
      { status: 500 }
    );
  }
}
