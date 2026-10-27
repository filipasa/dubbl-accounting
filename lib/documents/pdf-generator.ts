import { formatMoney } from "@/lib/money";
import { resolveTaxLabel } from "./tax-label";
import { formatDate } from "@/lib/date";
import { generateQrCodePngDataUri } from "./qr-code";
import { partitionDocumentLines } from "./line-adjustments";

interface TemplateSettings {
  layout?: string | null;
  logoUrl?: string | null;
  accentColor?: string | null;
  headerHtml?: string | null;
  footerHtml?: string | null;
  showTaxBreakdown?: boolean;
  showPaymentTerms?: boolean;
  notes?: string | null;
  bankDetails?: string | null;
  paymentInstructions?: string | null;
}

interface OrgInfo {
  name: string;
  address?: string | null;
  taxId?: string | null;
  registrationNumber?: string | null;
  phone?: string | null;
  email?: string | null;
  countryCode?: string | null;
  dateFormat?: string | null;
  logoUrl?: string | null;
}

interface LineItem {
  description: string;
  shortDescription?: string | null;
  quantity: number;
  unitPrice: number;
  taxAmount: number;
  amount: number;
  imageUrl?: string | null;
  taxRate?: { name: string; rate?: number | null } | null;
}

interface InvoiceData {
  invoiceNumber: string;
  issueDate: string;
  dueDate: string;
  dateFormat?: string | null;
  status: string;
  contactName: string;
  contactEmail?: string | null;
  contactAddress?: string | null;
  contactTaxNumber?: string | null;
  lines: LineItem[];
  subtotal: number;
  taxTotal: number;
  taxLabel?: string | null;
  total: number;
  amountPaid?: number;
  amountDue?: number;
  currencyCode: string;
  reference?: string | null;
  notes?: string | null;
  paymentUrl?: string | null;
  qrCodeDataUri?: string | null;
}

function getTaxIdLabel(countryCode?: string | null): string {
  if (!countryCode) return "Tax ID";
  const cc = countryCode.toUpperCase();
  const EU = [
    "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR",
    "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
    "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  ];
  if (EU.includes(cc) || cc === "GB") return "VAT";
  if (cc === "AU") return "ABN";
  if (cc === "NZ") return "GST";
  if (cc === "CA") return "GST/HST";
  return "Tax ID";
}

function getInvoiceTitle(countryCode?: string | null, hasTaxId?: boolean): string {
  const cc = countryCode?.toUpperCase();
  if ((cc === "AU" || cc === "NZ") && hasTaxId) return "Tax Invoice";
  return "Invoice";
}

// Per-document-type presentation config so we can reuse the invoice template
// for quotes, credit notes, purchase orders and debit notes. PO + debit notes
// are supplier-facing (we are the buyer), so the party blocks swap.
interface DocTypeConfig {
  // Heading shown at the top of the document.
  title: string;
  // Label for the document's identifying number (e.g. "Quote number").
  numberLabel: string;
  // Label for the second date row; null hides it.
  secondDateLabel: string | null;
  // Heading above the counterparty (recipient) block.
  partyLabel: string;
  // When true, the org is the buyer and the counterparty is the supplier,
  // so we render the counterparty as "from" rather than "bill to".
  supplierFacing: boolean;
  // Whether to show the running "amount due / total" headline + totals "amount due" row.
  showAmountDue: boolean;
}

const DOC_CONFIGS: Record<DocumentKind, DocTypeConfig> = {
  invoice: {
    title: "Invoice",
    numberLabel: "Invoice number",
    secondDateLabel: "Date due",
    partyLabel: "Bill to",
    supplierFacing: false,
    showAmountDue: true,
  },
  quote: {
    title: "Quote",
    numberLabel: "Quote number",
    secondDateLabel: "Valid until",
    partyLabel: "Prepared for",
    supplierFacing: false,
    showAmountDue: false,
  },
  credit_note: {
    title: "Credit Note",
    numberLabel: "Credit note number",
    secondDateLabel: null,
    partyLabel: "Credit to",
    supplierFacing: false,
    showAmountDue: false,
  },
  purchase_order: {
    title: "Purchase Order",
    numberLabel: "Order number",
    secondDateLabel: "Delivery date",
    partyLabel: "Supplier",
    supplierFacing: true,
    showAmountDue: false,
  },
  debit_note: {
    title: "Debit Note",
    numberLabel: "Debit note number",
    secondDateLabel: null,
    partyLabel: "Supplier",
    supplierFacing: true,
    showAmountDue: false,
  },
  bill: {
    title: "Bill",
    numberLabel: "Bill number",
    secondDateLabel: "Date due",
    partyLabel: "Supplier",
    supplierFacing: true,
    showAmountDue: true,
  },
};

export type DocumentKind = "invoice" | "quote" | "credit_note" | "purchase_order" | "debit_note" | "bill";

// Generic document shape covering every doc type. The invoice-specific
// generateInvoiceHtml keeps its own field names and delegates here.
export interface DocumentData {
  documentNumber: string;
  issueDate: string;
  // Second date (due / expiry / delivery). Optional for types without one.
  secondDate?: string | null;
  dateFormat?: string | null;
  contactName: string;
  contactEmail?: string | null;
  contactAddress?: string | null;
  contactTaxNumber?: string | null;
  lines: LineItem[];
  subtotal: number;
  taxTotal: number;
  taxLabel?: string | null;
  total: number;
  amountPaid?: number;
  amountDue?: number;
  currencyCode: string;
  reference?: string | null;
  notes?: string | null;
}

function stripBotMentions(text: string | null | undefined): string | null {
  if (!text) return null;
  const cleaned = text
    .replace(/created\s+via\s+([a-z0-9_-]+\s+)?bot/gi, "")
    .replace(/created\s+via\s+(whatsapp|telegram)/gi, "")
    .replace(/(whatsapp|telegram)\s+bot/gi, "")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function replaceTemplatePlaceholders(
  text: string,
  vars: Record<string, string>
): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, key) => vars[key] ?? match);
}

function resolveDocumentNotes(
  docNotesRaw: string | null | undefined,
  templateNotesRaw: string | null | undefined,
  vars: Record<string, string>
): string | null {
  const docNotes = stripBotMentions(
    docNotesRaw ? replaceTemplatePlaceholders(docNotesRaw, vars) : null
  );
  const tmplNotes = stripBotMentions(
    templateNotesRaw ? replaceTemplatePlaceholders(templateNotesRaw, vars) : null
  );

  if (docNotes && tmplNotes) {
    const docLower = docNotes.toLowerCase();
    const tmplLower = tmplNotes.toLowerCase();
    if (
      docLower.includes(tmplLower) ||
      ((tmplLower.includes("valid for") || tmplLower.includes("valid until")) &&
       (docLower.includes("valid for") || docLower.includes("valid until")))
    ) {
      return docNotes;
    }
    return `${docNotes}\n\n${tmplNotes}`;
  }

  return docNotes || tmplNotes || null;
}

export function generateDocumentHtml(
  kind: DocumentKind,
  doc: DocumentData,
  org: OrgInfo,
  template: TemplateSettings
): string {
  const cfg = DOC_CONFIGS[kind];
  const accent = template.accentColor || "#10b981";
  const taxIdLabel = getTaxIdLabel(org.countryCode);
  // Only invoices localize the heading ("Tax Invoice"); others use the fixed title.
  const docTitle = kind === "invoice" ? getInvoiceTitle(org.countryCode, !!org.taxId) : cfg.title;
  const amountPaid = doc.amountPaid ?? 0;
  const amountDue = doc.amountDue ?? doc.total;

  const activeDateFormat = doc.dateFormat || org.dateFormat || null;
  const formattedIssueDate = formatDate(doc.issueDate, activeDateFormat);
  const formattedSecondDate = doc.secondDate ? formatDate(doc.secondDate, activeDateFormat) : "";

  const { itemLines, discountLines, shippingLines, hasAdjustments, itemsSubtotal } =
    partitionDocumentLines(doc.lines);

  const templateVars: Record<string, string> = {
    orgName: org.name,
    orgAddress: org.address || "",
    orgTaxId: org.taxId || "",
    orgPhone: org.phone || "",
    orgEmail: org.email || "",
    orgRegistrationNumber: org.registrationNumber || "",
    invoiceNumber: doc.documentNumber,
    documentNumber: doc.documentNumber,
    issueDate: formattedIssueDate,
    dueDate: formattedSecondDate,
    contactName: doc.contactName,
    contactEmail: doc.contactEmail || "",
    contactAddress: doc.contactAddress || "",
    contactTaxNumber: doc.contactTaxNumber || "",
    reference: doc.reference || "",
    subtotal: formatMoney(hasAdjustments ? itemsSubtotal : doc.subtotal, doc.currencyCode),
    taxTotal: formatMoney(doc.taxTotal, doc.currencyCode),
    total: formatMoney(doc.total, doc.currencyCode),
    currency: doc.currencyCode,
    logoUrl: template.logoUrl || "",
  };

  const effectiveLogoUrl = template.logoUrl || (org as any).logoUrl || (org as any).logo || null;
  const logoHtml = effectiveLogoUrl
    ? `<div style="max-width:180px;max-height:60px;display:flex;justify-content:flex-end;">
      <img src="${escapeHtml(effectiveLogoUrl)}" alt="Logo" style="max-height:60px;max-width:180px;object-fit:contain;" />
    </div>`
    : "";

  const headerHtml = template.headerHtml
    ? replaceTemplatePlaceholders(template.headerHtml, templateVars)
    : "";
  const footerHtml = template.footerHtml
    ? replaceTemplatePlaceholders(template.footerHtml, templateVars)
    : "";

  const hasAnyImage = itemLines.some((l) => !!l.imageUrl);
  const linesHtml = itemLines
    .map(
      (line) => `
    <tr>
      <td style="padding:6px 0;vertical-align:middle;font-size:13px;border-bottom:0.5px solid #e5e7eb;">
        <div style="display:flex;align-items:center;gap:8px;">
          ${line.imageUrl ? `<img src="${escapeHtml(line.imageUrl)}" style="width:22px;height:22px;border-radius:50%;object-fit:cover;flex-shrink:0;" />` : hasAnyImage ? `<div style="width:22px;height:22px;flex-shrink:0;"></div>` : ""}
          <div style="flex:1;">
            <div style="font-weight:500;">${escapeHtml(line.description)}</div>
            ${line.shortDescription ? `<div style="font-size:11px;color:#6b7280;white-space:pre-line;margin-top:2px;">${escapeHtml(line.shortDescription)}</div>` : ""}
          </div>
        </div>
      </td>
      <td style="padding:6px 0;vertical-align:middle;text-align:right;font-size:13px;border-bottom:0.5px solid #e5e7eb;">${(line.quantity / 100).toFixed(2)}</td>
      <td style="padding:6px 0;vertical-align:middle;text-align:right;font-size:13px;border-bottom:0.5px solid #e5e7eb;">${formatMoney(line.unitPrice, doc.currencyCode)}</td>
      <td style="padding:6px 0;vertical-align:middle;text-align:right;font-size:13px;border-bottom:0.5px solid #e5e7eb;">${formatMoney(line.amount, doc.currencyCode)}</td>
    </tr>`
    )
    .join("");

  const discountsHtml = discountLines
    .map(
      (d) => `
    <tr>
      <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#737373;font-size:12px;border-top:0.5px solid #e5e7eb;">${escapeHtml(d.description || "Discount")}</td>
      <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;color:#111827;">-${formatMoney(Math.abs(d.amount), doc.currencyCode)}</td>
    </tr>`
    )
    .join("");

  const shippingsHtml = shippingLines
    .map(
      (s) => `
    <tr>
      <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#6b7280;font-size:12px;border-top:0.5px solid #e5e7eb;">${escapeHtml(s.description || "Shipping")}</td>
      <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;color:#111827;">${formatMoney(Math.abs(s.amount), doc.currencyCode)}</td>
    </tr>`
    )
    .join("");

  const effectiveTaxLabel = doc.taxLabel || resolveTaxLabel(itemLines, doc.taxTotal) || "Tax";
  const taxRow =
    template.showTaxBreakdown !== false && doc.taxTotal > 0
      ? `<tr>
          <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#6b7280;font-size:12px;border-top:0.5px solid #e5e7eb;">${escapeHtml(effectiveTaxLabel)}</td>
          <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;">${formatMoney(doc.taxTotal, doc.currencyCode)}</td>
        </tr>`
      : "";

  const paidRow = cfg.showAmountDue && amountPaid > 0
    ? `<tr>
        <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#6b7280;font-size:12px;border-top:0.5px solid #e5e7eb;">Amount paid</td>
        <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;">${formatMoney(amountPaid, doc.currencyCode)}</td>
      </tr>`
    : "";

  const amountDueRow = cfg.showAmountDue
    ? `<tr>
        <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;font-weight:600;font-size:12px;border-top:0.5px solid #e5e7eb;">Amount due</td>
        <td style="text-align:right;padding:3px 0;font-weight:600;font-size:12px;border-top:0.5px solid #e5e7eb;">${formatMoney(amountDue, doc.currencyCode)}</td>
      </tr>`
    : "";

  const bankDetailsText = template.bankDetails
    ? replaceTemplatePlaceholders(template.bankDetails, templateVars)
    : "";
  const bankDetailsSection = bankDetailsText
    ? `<div style="margin-top:24px;">
        <p style="font-size:12px;font-weight:600;color:#111827;margin:0 0 4px;">Bank details</p>
        <p style="font-size:12px;color:#6b7280;margin:0;white-space:pre-wrap;">${escapeHtml(bankDetailsText)}</p>
      </div>`
    : "";

  const paymentInstructionsText = template.paymentInstructions
    ? replaceTemplatePlaceholders(template.paymentInstructions, templateVars)
    : "";
  const paymentInstructionsSection = paymentInstructionsText
    ? `<div style="margin-top:16px;">
        <p style="font-size:12px;font-weight:600;color:#111827;margin:0 0 4px;">Payment instructions</p>
        <p style="font-size:12px;color:#6b7280;margin:0;white-space:pre-wrap;">${escapeHtml(paymentInstructionsText)}</p>
      </div>`
    : "";

  const notesText = resolveDocumentNotes(doc.notes, template.notes, templateVars) || "";
  const notesSection = notesText
    ? `<div style="margin-top:16px;font-size:12px;color:#6b7280;white-space:pre-wrap;">${escapeHtml(notesText)}</div>`
    : "";

  const secondDateRow = cfg.secondDateLabel && doc.secondDate
    ? `<tr>
      <td style="padding:2px 12px 2px 0;color:#6b7280;">${cfg.secondDateLabel}</td>
      <td style="padding:2px 0;">${formattedSecondDate}</td>
    </tr>`
    : "";

  const dueSummary = cfg.showAmountDue
    ? `<p style="font-size:18px;font-weight:600;margin:0 0 24px;">${formatMoney(amountDue, doc.currencyCode)} due ${formattedSecondDate || formattedIssueDate}</p>`
    : `<p style="font-size:18px;font-weight:600;margin:0 0 24px;">${formatMoney(doc.total, doc.currencyCode)}</p>`;

  const footerSummary = cfg.showAmountDue
    ? `${doc.documentNumber} · ${formatMoney(amountDue, doc.currencyCode)} due ${formattedSecondDate || formattedIssueDate}`
    : `${doc.documentNumber} · ${formatMoney(doc.total, doc.currencyCode)}`;

  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>${docTitle} ${doc.documentNumber}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Inter',sans-serif;margin:0;padding:0;color:#111827;max-width:800px;">
  <!-- Accent bar -->
  <div style="height:4px;background:${accent};"></div>

  <div style="padding:32px 40px 40px;">
  ${headerHtml}

  <!-- Header (Title, Metadata, Logo) -->
  <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px;gap:20px;">
    <div>
      <h1 style="margin:0 0 24px;font-size:22px;font-weight:600;letter-spacing:-0.3px;">${docTitle}</h1>
      <table style="font-size:12px;border-collapse:collapse;">
        <tr>
          <td style="padding:2px 12px 2px 0;font-weight:600;">${cfg.numberLabel}</td>
          <td style="padding:2px 0;font-weight:600;">${doc.documentNumber}</td>
        </tr>
        <tr>
          <td style="padding:2px 12px 2px 0;color:#6b7280;">Date of issue</td>
          <td style="padding:2px 0;">${formattedIssueDate}</td>
        </tr>
        ${secondDateRow}
        ${doc.reference ? `<tr>
          <td style="padding:2px 12px 2px 0;color:#6b7280;">Reference</td>
          <td style="padding:2px 0;">${escapeHtml(doc.reference)}</td>
        </tr>` : ""}
      </table>
    </div>
    ${logoHtml}
  </div>

  <!-- Parties -->
  <div style="display:flex;gap:40px;margin-bottom:24px;">
    <div style="width:200px;">
      <p style="font-size:13px;font-weight:600;margin:0 0 3px;">${escapeHtml(org.name)}</p>
      ${org.address ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(org.address)}</p>` : ""}
      ${org.email ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(org.email)}</p>` : ""}
      ${org.phone ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(org.phone)}</p>` : ""}
      ${org.taxId ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${taxIdLabel}: ${escapeHtml(org.taxId)}</p>` : ""}
      ${org.registrationNumber ? `<p style="font-size:12px;color:#6b7280;margin:0;">Reg: ${escapeHtml(org.registrationNumber)}</p>` : ""}
    </div>
    <div style="width:200px;">
      <p style="font-size:13px;font-weight:600;margin:0 0 3px;">${cfg.partyLabel}</p>
      <p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(doc.contactName)}</p>
      ${doc.contactAddress ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(doc.contactAddress)}</p>` : ""}
      ${doc.contactEmail ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(doc.contactEmail)}</p>` : ""}
      ${doc.contactTaxNumber ? `<p style="font-size:12px;color:#6b7280;margin:0;">${taxIdLabel}: ${escapeHtml(doc.contactTaxNumber)}</p>` : ""}
    </div>
  </div>

  <!-- Summary headline -->
  ${dueSummary}

  <!-- Line Items -->
  <table style="width:100%;border-collapse:collapse;">
    <thead>
      <tr>
        <th style="padding:6px 0;text-align:left;border-bottom:1px solid #111827;font-size:11px;font-weight:400;color:#6b7280;">Description</th>
        <th style="padding:6px 0;text-align:right;border-bottom:1px solid #111827;font-size:11px;font-weight:400;color:#6b7280;">Qty</th>
        <th style="padding:6px 0;text-align:right;border-bottom:1px solid #111827;font-size:11px;font-weight:400;color:#6b7280;">Unit price</th>
        <th style="padding:6px 0;text-align:right;border-bottom:1px solid #111827;font-size:11px;font-weight:400;color:#6b7280;">Amount</th>
      </tr>
    </thead>
    <tbody>${linesHtml}</tbody>
    <tfoot>
      <tr>
        <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#6b7280;font-size:12px;border-top:0.5px solid #e5e7eb;">Subtotal</td>
        <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;color:#111827;">${formatMoney(hasAdjustments ? itemsSubtotal : doc.subtotal, doc.currencyCode)}</td>
      </tr>
      ${shippingsHtml}
      ${discountsHtml}
      ${taxRow}
      <tr>
        <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#6b7280;font-size:12px;border-top:0.5px solid #e5e7eb;">Total</td>
        <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;">${formatMoney(doc.total, doc.currencyCode)}</td>
      </tr>
      ${paidRow}
      ${amountDueRow}
    </tfoot>
  </table>

  ${bankDetailsSection}
  ${paymentInstructionsSection}
  ${notesSection}
  ${footerHtml}

  <!-- Footer -->
  <div style="margin-top:40px;padding-top:8px;border-top:0.5px solid #e5e7eb;display:flex;justify-content:space-between;align-items:center;">
    <span style="font-size:10px;color:#6b7280;">${footerSummary}</span>
    <a href="https://www.fixbooks.io" style="text-decoration:none;display:inline-flex;align-items:center;gap:4px;">
      <svg viewBox="0 0 40 32" fill="none" xmlns="http://www.w3.org/2000/svg" width="12" height="9">
        <path d="M18 4h8a10 10 0 0 1 10 10v4a10 10 0 0 1-10 10h-8V4z" fill="#d1d5db"/>
        <path d="M4 4h8a10 10 0 0 1 10 10v4a10 10 0 0 1-10 10H4V4z" fill="#9ca3af"/>
      </svg>
      <span style="font-size:9px;color:#d1d5db;letter-spacing:0.5px;">fixbooks</span>
    </a>
  </div>
  </div>
</body>
</html>`;
}

export function generateQuoteHtml(doc: DocumentData, org: OrgInfo, template: TemplateSettings): string {
  if (template.layout === "quotation") {
    return generateQuotationHtml(doc, org, template);
  }
  return generateDocumentHtml("quote", doc, org, template);
}

export function generateQuotationHtml(doc: DocumentData, org: OrgInfo, template: TemplateSettings): string {
  const accent = template.accentColor || "#fe8f3d";
  const activeDateFormat = doc.dateFormat || org.dateFormat || null;
  const formattedIssueDate = formatDate(doc.issueDate, activeDateFormat);
  const formattedSecondDate = doc.secondDate ? formatDate(doc.secondDate, activeDateFormat) : formattedIssueDate;

  const { itemLines, discountLines, shippingLines, hasAdjustments, itemsSubtotal } =
    partitionDocumentLines(doc.lines);
  const discountTotal = discountLines.reduce((acc, d) => acc + Math.abs(d.amount), 0);
  const shippingTotal = shippingLines.reduce((acc, s) => acc + Math.abs(s.amount), 0);

  const isDoorsDelivered =
    org.name.toLowerCase().includes("doors delivered") ||
    org.registrationNumber === "14814854";

  const companyDisplayName = isDoorsDelivered
    ? "Legacy line Ventures LTD T/N DOORS DELIVERED"
    : org.name;
  const companyEmail = org.email || (isDoorsDelivered ? "sales@doorsdelivered.com" : null);

  const companyAddressLines: string[] = [];
  if (isDoorsDelivered && !org.address) {
    companyAddressLines.push("Unit A, 82 James Carter Road,");
    companyAddressLines.push("Bury St. Edmunds,");
    companyAddressLines.push("Mildenhall, United Kingdom (UK) - IP28 7DE");
  } else if (org.address) {
    companyAddressLines.push(...org.address.split(",").map((s) => s.trim()));
  }

  const effectiveLogoUrl = template.logoUrl || (org as any).logoUrl || (org as any).logo || null;
  const logoHtml = effectiveLogoUrl
    ? `<div style="max-width:180px;max-height:65px;display:flex;justify-content:flex-end;">
      <img src="${escapeHtml(effectiveLogoUrl)}" alt="Logo" style="max-height:65px;max-width:180px;object-fit:contain;" />
    </div>`
    : "";

  const tableRowsHtml = itemLines
    .map((line, idx) => {
      const descParts = line.description
        .split("\n")
        .map((p) => p.trim())
        .filter(Boolean);
      const mainTitle = descParts[0] || line.description;
      const extraLines = descParts.slice(1);
      const attrLines = line.shortDescription
        ? line.shortDescription.split("\n").map((p) => p.trim()).filter(Boolean)
        : extraLines;

      const vatRateStr = line.taxRate?.rate
        ? `${(line.taxRate.rate / 100).toFixed(0)}%`
        : line.amount > 0 && line.taxAmount > 0
        ? `${Math.round((line.taxAmount / line.amount) * 100)}%`
        : "-";

      const qtyNum = line.quantity / 100;
      const qtyStr = Number.isInteger(qtyNum) ? `${qtyNum}` : qtyNum.toFixed(2);
      const rowGrossTotal = line.amount + line.taxAmount;

      const hasSubRow = attrLines.length > 0 || !!line.imageUrl;
      const topRowBorder = hasSubRow ? "" : "border-bottom:1px solid #ffffff;";
      const topRowPadding = hasSubRow ? "padding:10px 10px 4px 10px;" : "padding:10px 10px;";

      const topRow = `
      <tr style="background:#fef2e8;${topRowBorder}font-size:12.5px;vertical-align:top;">
        <td style="${topRowPadding}">
          <div style="display:flex;align-items:flex-start;gap:6px;">
            <span style="font-weight:700;color:#1c1c1c;flex-shrink:0;">${idx + 1}.</span>
            <span style="font-weight:700;color:#1c1c1c;">${escapeHtml(mainTitle)}</span>
          </div>
        </td>
        <td style="${topRowPadding}text-align:center;">${vatRateStr}</td>
        <td style="${topRowPadding}text-align:center;">${qtyStr}</td>
        <td style="${topRowPadding}text-align:right;">${formatMoney(line.unitPrice, doc.currencyCode)}</td>
        <td style="${topRowPadding}text-align:right;">${formatMoney(line.amount, doc.currencyCode)}</td>
        <td style="${topRowPadding}text-align:right;">${formatMoney(line.taxAmount, doc.currencyCode)}</td>
        <td style="${topRowPadding}text-align:right;font-weight:700;">${formatMoney(rowGrossTotal, doc.currencyCode)}</td>
      </tr>`;

      const subRow = hasSubRow
        ? `
      <tr style="background:#fef2e8;border-bottom:1px solid #ffffff;font-size:11px;vertical-align:bottom;">
        <td colspan="5" style="padding:0 10px 10px 24px;color:#444444;line-height:1.35;">
          ${attrLines.map((a) => `<div>${escapeHtml(a)}</div>`).join("")}
        </td>
        <td colspan="2" style="padding:0 10px 10px 10px;text-align:right;">
          ${line.imageUrl ? `<img src="${escapeHtml(line.imageUrl)}" style="width:50px;height:28px;object-fit:cover;border-radius:2px;border:0.5px solid #e5e7eb;display:inline-block;" alt="${escapeHtml(mainTitle)}" />` : ""}
        </td>
      </tr>`
        : "";

      return topRow + subRow;
    })
    .join("");

  const parsedBankRows: { label: string; value: string }[] = [];
  if (template.bankDetails) {
    const lines = template.bankDetails.split("\n").map((l) => l.trim()).filter(Boolean);
    for (const l of lines) {
      const colonIdx = l.indexOf(":");
      if (colonIdx > -1) {
        parsedBankRows.push({
          label: l.slice(0, colonIdx).trim(),
          value: l.slice(colonIdx + 1).trim(),
        });
      } else {
        parsedBankRows.push({ label: "", value: l });
      }
    }
  }

  const templateVars: Record<string, string> = {
    documentNumber: doc.documentNumber,
    issueDate: formattedIssueDate,
    secondDate: formattedSecondDate,
    contactName: doc.contactName,
    contactEmail: doc.contactEmail || "",
    contactAddress: doc.contactAddress || "",
    reference: doc.reference || "",
    subtotal: formatMoney(hasAdjustments ? itemsSubtotal : doc.subtotal, doc.currencyCode),
    taxTotal: formatMoney(doc.taxTotal, doc.currencyCode),
    total: formatMoney(doc.total, doc.currencyCode),
    currency: doc.currencyCode,
  };

  const bankDetailsHtml =
    parsedBankRows.length > 0
      ? `<div style="width:300px;background:#fef2e8;border-radius:8px;padding:14px 18px;">
        <h4 style="color:${accent};font-size:13px;font-weight:700;margin:0 0 8px;">Bank Details</h4>
        <table style="width:100%;font-size:12px;border-collapse:collapse;">
          ${parsedBankRows.map((r) => `<tr><td style="padding:2.5px 12px 2.5px 0;font-weight:700;color:#1c1c1c;width:110px;">${escapeHtml(r.label)}</td><td style="padding:2.5px 0;color:#1c1c1c;">${escapeHtml(r.value)}</td></tr>`).join("")}
        </table>
      </div>`
      : `<div style="flex:1;"></div>`;

  const notesText = resolveDocumentNotes(doc.notes, template.notes, templateVars) || "";

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Quotation ${doc.documentNumber}</title>
  <style>
    @media print {
      body { margin: 0; padding: 0; }
      table { page-break-inside: auto; }
      tr { page-break-inside: avoid; page-break-after: auto; }
      thead { display: table-header-group; }
    }
  </style>
</head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Inter',sans-serif;margin:0;padding:0;color:#1c1c1c;background:#ffffff;">
  <div style="max-width:800px;margin:0 auto;padding:40px 48px;">
    <!-- Header -->
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px;">
      <div>
        <h1 style="color:${accent};font-size:26px;font-weight:500;margin:0 0 14px;">Quotation</h1>
        <table style="font-size:12.5px;border-collapse:collapse;color:#212121;">
          <tr>
            <td style="padding:2.5px 24px 2.5px 0;">Quotation No #</td>
            <td style="padding:2.5px 0;font-weight:700;">${doc.documentNumber}</td>
          </tr>
          <tr>
            <td style="padding:2.5px 24px 2.5px 0;">Quotation Date</td>
            <td style="padding:2.5px 0;font-weight:700;">${formattedIssueDate}</td>
          </tr>
          <tr>
            <td style="padding:2.5px 24px 2.5px 0;">Valid Till Date</td>
            <td style="padding:2.5px 0;font-weight:700;">${formattedSecondDate}</td>
          </tr>
          ${doc.reference ? `<tr><td style="padding:2.5px 24px 2.5px 0;">Reference</td><td style="padding:2.5px 0;font-weight:700;">${escapeHtml(doc.reference)}</td></tr>` : ""}
        </table>
      </div>
      ${logoHtml}
    </div>

    <!-- Cards: Quotation From & Quotation For -->
    <div style="display:flex;gap:18px;margin-bottom:24px;">
      <div style="flex:1;background:#fef2e8;border-radius:8px;padding:14px 18px;">
        <h3 style="color:${accent};font-size:14px;font-weight:700;margin:0 0 8px;">Quotation From</h3>
        <div style="font-size:12px;line-height:1.45;color:#333333;">
          <div style="font-weight:700;color:#1c1c1c;margin-bottom:2px;">${escapeHtml(companyDisplayName)}</div>
          ${companyAddressLines.map((a) => `<div>${escapeHtml(a)}</div>`).join("")}
          ${companyEmail ? `<div>Email: ${escapeHtml(companyEmail)}</div>` : ""}
          ${org.phone ? `<div>Phone: ${escapeHtml(org.phone)}</div>` : ""}
          ${org.taxId ? `<div>VAT: ${escapeHtml(org.taxId)}</div>` : ""}
        </div>
      </div>
      <div style="flex:1;background:#fef2e8;border-radius:8px;padding:14px 18px;">
        <h3 style="color:${accent};font-size:14px;font-weight:700;margin:0 0 8px;">Quotation For</h3>
        <div style="font-size:12px;line-height:1.45;color:#333333;">
          <div style="font-weight:700;color:#1c1c1c;margin-bottom:2px;">${escapeHtml(doc.contactName)}</div>
          ${doc.contactAddress ? `<div>${escapeHtml(doc.contactAddress)}</div>` : ""}
          ${doc.contactEmail ? `<div>Email: ${escapeHtml(doc.contactEmail)}</div>` : ""}
          ${doc.contactTaxNumber ? `<div>VAT: ${escapeHtml(doc.contactTaxNumber)}</div>` : ""}
        </div>
      </div>
    </div>

    <!-- Items Table -->
    <table style="width:100%;border-collapse:collapse;margin-bottom:24px;">
      <thead>
        <tr style="background:${accent};color:#ffffff;font-size:12px;font-weight:700;">
          <th style="padding:10px 10px;text-align:left;border-top-left-radius:4px;">Item</th>
          <th style="padding:10px 10px;text-align:center;white-space:nowrap;">VAT Rate</th>
          <th style="padding:10px 10px;text-align:center;">Quantity</th>
          <th style="padding:10px 10px;text-align:right;">Rate</th>
          <th style="padding:10px 10px;text-align:right;">Amount</th>
          <th style="padding:10px 10px;text-align:right;">VAT</th>
          <th style="padding:10px 10px;text-align:right;border-top-right-radius:4px;">Total</th>
        </tr>
      </thead>
      <tbody>
        ${tableRowsHtml}
      </tbody>
    </table>

    <!-- Bottom: Bank Details on left, Totals on right -->
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:20px;">
      ${bankDetailsHtml}
      <div style="width:260px;">
        <table style="width:100%;font-size:12px;border-collapse:collapse;">
          <tr>
            <td style="padding:3px 0;color:#1c1c1c;">Amount</td>
            <td style="padding:3px 0;text-align:right;color:#1c1c1c;">${formatMoney(hasAdjustments ? itemsSubtotal : doc.subtotal, doc.currencyCode)}</td>
          </tr>
          ${shippingTotal > 0 ? `<tr>
            <td style="padding:3px 0;color:#1c1c1c;">Delivery</td>
            <td style="padding:3px 0;text-align:right;color:#1c1c1c;">${formatMoney(shippingTotal, doc.currencyCode)}</td>
          </tr>` : ""}
          ${discountTotal > 0 ? `<tr>
            <td style="padding:3px 0;color:#1c1c1c;">Discounts</td>
            <td style="padding:3px 0;text-align:right;color:#1c1c1c;">(${formatMoney(discountTotal, doc.currencyCode)})</td>
          </tr>` : ""}
          <tr>
            <td style="padding:3px 0;color:#1c1c1c;">VAT</td>
            <td style="padding:3px 0;text-align:right;color:#1c1c1c;">${formatMoney(doc.taxTotal, doc.currencyCode)}</td>
          </tr>
          <tr style="border-top:1px solid #000000;border-bottom:2px solid #000000;">
            <td style="padding:7px 0;font-weight:700;font-size:14px;color:#000000;">Total (${doc.currencyCode})</td>
            <td style="padding:7px 0;text-align:right;font-weight:700;font-size:14px;color:#000000;">${formatMoney(doc.total, doc.currencyCode)}</td>
          </tr>
        </table>
      </div>
    </div>

    ${notesText ? `<div style="margin-top:20px;font-size:11.5px;color:#6b7280;white-space:pre-wrap;">${escapeHtml(notesText)}</div>` : ""}

    <!-- Footer -->
    <div style="margin-top:36px;padding-top:10px;border-top:0.5px solid #e5e7eb;display:flex;justify-content:space-between;align-items:center;">
      <span style="font-size:10px;color:#9ca3af;">${doc.documentNumber}</span>
      <a href="https://www.fixbooks.io" style="text-decoration:none;display:inline-flex;align-items:center;gap:4px;">
        <svg viewBox="0 0 40 32" fill="none" xmlns="http://www.w3.org/2000/svg" width="12" height="9">
          <path d="M18 4h8a10 10 0 0 1 10 10v4a10 10 0 0 1-10 10h-8V4z" fill="#d1d5db"/>
          <path d="M4 4h8a10 10 0 0 1 10 10v4a10 10 0 0 1-10 10H4V4z" fill="#9ca3af"/>
        </svg>
        <span style="font-size:9px;color:#d1d5db;letter-spacing:0.5px;">fixbooks</span>
      </a>
    </div>
  </div>
</body>
</html>`;
}

export function generateCreditNoteHtml(doc: DocumentData, org: OrgInfo, template: TemplateSettings): string {
  return generateDocumentHtml("credit_note", doc, org, template);
}

export function generatePurchaseOrderHtml(doc: DocumentData, org: OrgInfo, template: TemplateSettings): string {
  return generateDocumentHtml("purchase_order", doc, org, template);
}

export function generateDebitNoteHtml(doc: DocumentData, org: OrgInfo, template: TemplateSettings): string {
  return generateDocumentHtml("debit_note", doc, org, template);
}

export function generateBillHtml(doc: DocumentData, org: OrgInfo, template: TemplateSettings): string {
  return generateDocumentHtml("bill", doc, org, template);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function generateInvoiceHtml(
  invoice: InvoiceData,
  org: OrgInfo,
  template: TemplateSettings
): string {
  const accent = template.accentColor || "#10b981";
  const taxIdLabel = getTaxIdLabel(org.countryCode);
  const invoiceTitle = getInvoiceTitle(org.countryCode, !!org.taxId);
  const amountPaid = invoice.amountPaid ?? 0;
  const amountDue = invoice.amountDue ?? invoice.total;

  const activeDateFormat = invoice.dateFormat || org.dateFormat || null;
  const formattedIssueDate = formatDate(invoice.issueDate, activeDateFormat);
  const formattedDueDate = formatDate(invoice.dueDate, activeDateFormat);

  const templateVars: Record<string, string> = {
    orgName: org.name,
    orgAddress: org.address || "",
    orgTaxId: org.taxId || "",
    orgPhone: org.phone || "",
    orgEmail: org.email || "",
    orgRegistrationNumber: org.registrationNumber || "",
    invoiceNumber: invoice.invoiceNumber,
    issueDate: formattedIssueDate,
    dueDate: formattedDueDate,
    contactName: invoice.contactName,
    contactEmail: invoice.contactEmail || "",
    contactAddress: invoice.contactAddress || "",
    contactTaxNumber: invoice.contactTaxNumber || "",
    reference: invoice.reference || "",
    subtotal: formatMoney(invoice.subtotal, invoice.currencyCode),
    taxTotal: formatMoney(invoice.taxTotal, invoice.currencyCode),
    total: formatMoney(invoice.total, invoice.currencyCode),
    currency: invoice.currencyCode,
    logoUrl: template.logoUrl || "",
  };

  const { itemLines, discountLines, shippingLines, hasAdjustments, itemsSubtotal } =
    partitionDocumentLines(invoice.lines);

  templateVars.subtotal = formatMoney(hasAdjustments ? itemsSubtotal : invoice.subtotal, invoice.currencyCode);

  const logoHtml = template.logoUrl
    ? `<div style="max-width:180px;max-height:60px;display:flex;justify-content:flex-end;">
      <img src="${escapeHtml(template.logoUrl)}" alt="Logo" style="max-height:60px;max-width:180px;object-fit:contain;" />
    </div>`
    : "";

  const headerHtml = template.headerHtml
    ? replaceTemplatePlaceholders(template.headerHtml, templateVars)
    : "";
  const footerHtml = template.footerHtml
    ? replaceTemplatePlaceholders(template.footerHtml, templateVars)
    : "";

  const hasAnyImage = itemLines.some((l) => !!l.imageUrl);
  const linesHtml = itemLines
    .map(
      (line) => `
    <tr>
      <td style="padding:6px 0;vertical-align:middle;font-size:13px;border-bottom:0.5px solid #e5e7eb;">
        <div style="display:flex;align-items:center;gap:8px;">
          ${line.imageUrl ? `<img src="${escapeHtml(line.imageUrl)}" style="width:22px;height:22px;border-radius:50%;object-fit:cover;flex-shrink:0;" />` : hasAnyImage ? `<div style="width:22px;height:22px;flex-shrink:0;"></div>` : ""}
          <div style="flex:1;">
            <div style="font-weight:500;">${escapeHtml(line.description)}</div>
            ${line.shortDescription ? `<div style="font-size:11px;color:#6b7280;white-space:pre-line;margin-top:2px;">${escapeHtml(line.shortDescription)}</div>` : ""}
          </div>
        </div>
      </td>
      <td style="padding:6px 0;vertical-align:middle;text-align:right;font-size:13px;border-bottom:0.5px solid #e5e7eb;">${(line.quantity / 100).toFixed(2)}</td>
      <td style="padding:6px 0;vertical-align:middle;text-align:right;font-size:13px;border-bottom:0.5px solid #e5e7eb;">${formatMoney(line.unitPrice, invoice.currencyCode)}</td>
      <td style="padding:6px 0;vertical-align:middle;text-align:right;font-size:13px;border-bottom:0.5px solid #e5e7eb;">${formatMoney(line.amount, invoice.currencyCode)}</td>
    </tr>`
    )
    .join("");

  const discountsHtml = discountLines
    .map(
      (d) => `
    <tr>
      <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#737373;font-size:12px;border-top:0.5px solid #e5e7eb;">${escapeHtml(d.description || "Discount")}</td>
      <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;color:#111827;">-${formatMoney(Math.abs(d.amount), invoice.currencyCode)}</td>
    </tr>`
    )
    .join("");

  const shippingsHtml = shippingLines
    .map(
      (s) => `
    <tr>
      <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#6b7280;font-size:12px;border-top:0.5px solid #e5e7eb;">${escapeHtml(s.description || "Shipping")}</td>
      <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;color:#111827;">${formatMoney(Math.abs(s.amount), invoice.currencyCode)}</td>
    </tr>`
    )
    .join("");

  const effectiveTaxLabel = invoice.taxLabel || resolveTaxLabel(itemLines, invoice.taxTotal) || "Tax";
  const taxRow =
    template.showTaxBreakdown !== false && invoice.taxTotal > 0
      ? `<tr>
          <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#6b7280;font-size:12px;border-top:0.5px solid #e5e7eb;">${escapeHtml(effectiveTaxLabel)}</td>
          <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;">${formatMoney(invoice.taxTotal, invoice.currencyCode)}</td>
        </tr>`
      : "";

  const paidRow = amountPaid > 0
    ? `<tr>
        <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#6b7280;font-size:12px;border-top:0.5px solid #e5e7eb;">Amount paid</td>
        <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;">${formatMoney(amountPaid, invoice.currencyCode)}</td>
      </tr>`
    : "";

  let qrCodeUri = invoice.qrCodeDataUri || null;
  if (invoice.paymentUrl && !qrCodeUri) {
    try {
      qrCodeUri = generateQrCodePngDataUri(invoice.paymentUrl);
    } catch (err) {
      console.error("Failed to generate QR code for HTML:", err);
    }
  }

  const qrCodeSection =
    invoice.paymentUrl && amountDue > 0
      ? `<div style="margin-top:24px;">
          <p style="font-size:12px;font-weight:600;color:#111827;margin:0 0 4px;">Scan to pay:</p>
          ${qrCodeUri ? `<img src="${qrCodeUri}" width="80" height="80" style="display:block;margin:4px 0 6px;" alt="Scan to pay QR code" />` : ""}
          <p style="font-size:12px;color:#111827;margin:0;">Pay Online: <a href="${invoice.paymentUrl}" style="color:#2563eb;text-decoration:underline;">${escapeHtml(invoice.paymentUrl)}</a></p>
        </div>`
      : "";

  const bankDetailsText = template.bankDetails
    ? replaceTemplatePlaceholders(template.bankDetails, templateVars)
    : "";
  const bankDetailsSection = bankDetailsText
    ? `<div style="margin-top:24px;">
        <p style="font-size:12px;font-weight:600;color:#111827;margin:0 0 4px;">Bank details</p>
        <p style="font-size:12px;color:#6b7280;margin:0;white-space:pre-wrap;">${escapeHtml(bankDetailsText)}</p>
      </div>`
    : "";

  const paymentInstructionsText = template.paymentInstructions
    ? replaceTemplatePlaceholders(template.paymentInstructions, templateVars)
    : "";
  const paymentInstructionsSection = paymentInstructionsText
    ? `<div style="margin-top:16px;">
        <p style="font-size:12px;font-weight:600;color:#111827;margin:0 0 4px;">Payment instructions</p>
        <p style="font-size:12px;color:#6b7280;margin:0;white-space:pre-wrap;">${escapeHtml(paymentInstructionsText)}</p>
      </div>`
    : "";

  const notesText = resolveDocumentNotes(invoice.notes, template.notes, templateVars) || "";
  const notesSection = notesText
    ? `<div style="margin-top:16px;font-size:12px;color:#6b7280;white-space:pre-wrap;">${escapeHtml(notesText)}</div>`
    : "";

  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Invoice ${invoice.invoiceNumber}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Inter',sans-serif;margin:0;padding:0;color:#111827;max-width:800px;">
  <!-- Accent bar -->
  <div style="height:4px;background:${accent};"></div>

  <div style="padding:32px 40px 40px;">
  ${headerHtml}

  <!-- Header (Title, Metadata, Logo) -->
  <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px;gap:20px;">
    <div>
      <h1 style="margin:0 0 24px;font-size:22px;font-weight:600;letter-spacing:-0.3px;">${invoiceTitle}</h1>
      <table style="font-size:12px;border-collapse:collapse;">
        <tr>
          <td style="padding:2px 12px 2px 0;font-weight:600;">Invoice number</td>
          <td style="padding:2px 0;font-weight:600;">${invoice.invoiceNumber}</td>
        </tr>
        <tr>
          <td style="padding:2px 12px 2px 0;color:#6b7280;">Date of issue</td>
          <td style="padding:2px 0;">${formattedIssueDate}</td>
        </tr>
        <tr>
          <td style="padding:2px 12px 2px 0;color:#6b7280;">Date due</td>
          <td style="padding:2px 0;">${formattedDueDate}</td>
        </tr>
        ${invoice.reference ? `<tr>
          <td style="padding:2px 12px 2px 0;color:#6b7280;">Reference</td>
          <td style="padding:2px 0;">${escapeHtml(invoice.reference)}</td>
        </tr>` : ""}
      </table>
    </div>
    ${logoHtml}
  </div>

  <!-- Seller / Buyer -->
  <div style="display:flex;gap:40px;margin-bottom:24px;">
    <div style="width:200px;">
      <p style="font-size:13px;font-weight:600;margin:0 0 3px;">${escapeHtml(org.name)}</p>
      ${org.address ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(org.address)}</p>` : ""}
      ${org.email ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(org.email)}</p>` : ""}
      ${org.phone ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(org.phone)}</p>` : ""}
      ${org.taxId ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${taxIdLabel}: ${escapeHtml(org.taxId)}</p>` : ""}
      ${org.registrationNumber ? `<p style="font-size:12px;color:#6b7280;margin:0;">Reg: ${escapeHtml(org.registrationNumber)}</p>` : ""}
    </div>
    <div style="width:200px;">
      <p style="font-size:13px;font-weight:600;margin:0 0 3px;">Bill to</p>
      <p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(invoice.contactName)}</p>
      ${invoice.contactAddress ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(invoice.contactAddress)}</p>` : ""}
      ${invoice.contactEmail ? `<p style="font-size:12px;color:#6b7280;margin:0 0 1px;">${escapeHtml(invoice.contactEmail)}</p>` : ""}
      ${invoice.contactTaxNumber ? `<p style="font-size:12px;color:#6b7280;margin:0;">${taxIdLabel}: ${escapeHtml(invoice.contactTaxNumber)}</p>` : ""}
    </div>
  </div>

  <!-- Due amount summary -->
  <p style="font-size:18px;font-weight:600;margin:0 0 24px;">${formatMoney(amountDue, invoice.currencyCode)} due ${formattedDueDate}</p>

  <!-- Line Items -->
  <table style="width:100%;border-collapse:collapse;">
    <thead>
      <tr>
        <th style="padding:6px 0;text-align:left;border-bottom:1px solid #111827;font-size:11px;font-weight:400;color:#6b7280;">Description</th>
        <th style="padding:6px 0;text-align:right;border-bottom:1px solid #111827;font-size:11px;font-weight:400;color:#6b7280;">Qty</th>
        <th style="padding:6px 0;text-align:right;border-bottom:1px solid #111827;font-size:11px;font-weight:400;color:#6b7280;">Unit price</th>
        <th style="padding:6px 0;text-align:right;border-bottom:1px solid #111827;font-size:11px;font-weight:400;color:#6b7280;">Amount</th>
      </tr>
    </thead>
    <tbody>${linesHtml}</tbody>
    <tfoot>
      <tr>
        <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#6b7280;font-size:12px;border-top:0.5px solid #e5e7eb;">Subtotal</td>
        <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;color:#111827;">${formatMoney(hasAdjustments ? itemsSubtotal : invoice.subtotal, invoice.currencyCode)}</td>
      </tr>
      ${shippingsHtml}
      ${discountsHtml}
      ${taxRow}
      <tr>
        <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;color:#6b7280;font-size:12px;border-top:0.5px solid #e5e7eb;">Total</td>
        <td style="text-align:right;padding:3px 0;font-size:12px;border-top:0.5px solid #e5e7eb;">${formatMoney(invoice.total, invoice.currencyCode)}</td>
      </tr>
      ${paidRow}
      <tr>
        <td colspan="3" style="text-align:right;padding:3px 6px 3px 0;font-weight:600;font-size:12px;border-top:0.5px solid #e5e7eb;">Amount due</td>
        <td style="text-align:right;padding:3px 0;font-weight:600;font-size:12px;border-top:0.5px solid #e5e7eb;">${formatMoney(amountDue, invoice.currencyCode)}</td>
      </tr>
    </tfoot>
  </table>

  ${qrCodeSection}
  ${bankDetailsSection}
  ${paymentInstructionsSection}
  ${notesSection}
  ${footerHtml}

  <!-- Footer -->
  <div style="margin-top:40px;padding-top:8px;border-top:0.5px solid #e5e7eb;display:flex;justify-content:space-between;align-items:center;">
    <span style="font-size:10px;color:#6b7280;">${invoice.invoiceNumber} · ${formatMoney(amountDue, invoice.currencyCode)} due ${formattedDueDate}</span>
    <a href="https://www.fixbooks.io" style="text-decoration:none;display:inline-flex;align-items:center;gap:4px;">
      <svg viewBox="0 0 40 32" fill="none" xmlns="http://www.w3.org/2000/svg" width="12" height="9">
        <path d="M18 4h8a10 10 0 0 1 10 10v4a10 10 0 0 1-10 10h-8V4z" fill="#d1d5db"/>
        <path d="M4 4h8a10 10 0 0 1 10 10v4a10 10 0 0 1-10 10H4V4z" fill="#9ca3af"/>
      </svg>
      <span style="font-size:9px;color:#d1d5db;letter-spacing:0.5px;">fixbooks</span>
    </a>
  </div>
  </div>
</body>
</html>`;
}
