import { randomBytes } from "crypto";
import { db } from "@/lib/db";
import {
  requestForQuotation,
  requestForQuotationLine,
  purchaseOrder,
  purchaseOrderLine,
  documentTemplate,
  organization,
  contact,
} from "@/lib/db/schema";
import { eq, and, desc, ilike, or, inArray } from "drizzle-orm";
import type { AuthContext } from "@/lib/api/auth-context";
import { notDeleted } from "@/lib/db/soft-delete";
import { getNextNumber } from "@/lib/api/numbering";
import { decimalToMinorUnits, formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { preloadTaxRates, calcTax } from "@/lib/api/tax-calculator";
import { logAudit, diffChanges } from "@/lib/api/audit";
import { computeDueDateFromLeadTime } from "@/lib/purchases/lead-time";
import { getPublicAppUrl } from "@/lib/public-url";
import { buildSenderSnapshot, buildRecipientSnapshot } from "@/lib/documents/snapshots";
import { renderRfqPdf } from "@/lib/documents/rfq-document";
import { renderInvoicePdf } from "@/lib/documents/pdf-renderer";
import { sendDocumentEmail } from "@/lib/email/document-sender";
import { renderDocumentEmailHtml } from "@/lib/email/render-document-email";
import { getPoInboundReplyTo } from "@/lib/email/po-inbound";
import { resolveTaxLabel } from "@/lib/tax/tax-label";
import {
  resolveContact,
  resolveTaxRateId,
  normalizeDateInput,
  getOrganizationDetails,
} from "./whatsapp/executor";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

function normalizeDocQuery(raw: string, prefix: "RFQ" | "PO"): string[] {
  const cleaned = raw.trim().replace(/^#/, "");
  const candidates = new Set<string>([cleaned, cleaned.toUpperCase()]);
  if (/^\d+$/.test(cleaned)) {
    const padded = cleaned.padStart(5, "0");
    candidates.add(`${prefix}-${padded}`);
    candidates.add(`${prefix}-${cleaned}`);
  } else {
    const match = cleaned.match(new RegExp(`^${prefix}[-\\s]?(\\d+)$`, "i"));
    if (match) {
      candidates.add(`${prefix}-${match[1].padStart(5, "0")}`);
      candidates.add(`${prefix}-${match[1]}`);
    }
  }
  return Array.from(candidates);
}

// ---------------------------------------------------------------------------
// Finders (UUID-safe)
// ---------------------------------------------------------------------------

export async function findRfqByNumber(ctx: AuthContext, rfqNumberOrId: string) {
  const raw = (rfqNumberOrId || "").trim();
  if (!raw) return null;

  const whereOr = [];
  if (isUuid(raw)) {
    whereOr.push(eq(requestForQuotation.id, raw));
  }
  for (const candidate of normalizeDocQuery(raw, "RFQ")) {
    whereOr.push(ilike(requestForQuotation.rfqNumber, candidate));
  }

  return await db.query.requestForQuotation.findFirst({
    where: and(
      eq(requestForQuotation.organizationId, ctx.organizationId),
      notDeleted(requestForQuotation.deletedAt),
      or(...whereOr)
    ),
    with: {
      contact: true,
      convertedPo: { columns: { id: true, poNumber: true, status: true } },
      lines: {
        with: { taxRate: true },
        orderBy: (l, { asc }) => [asc(l.sortOrder)],
      },
    },
  });
}

export async function findPurchaseOrderByNumber(
  ctx: AuthContext,
  poNumberOrId: string
) {
  const raw = (poNumberOrId || "").trim();
  if (!raw) return null;

  const whereOr = [];
  if (isUuid(raw)) {
    whereOr.push(eq(purchaseOrder.id, raw));
  }
  for (const candidate of normalizeDocQuery(raw, "PO")) {
    whereOr.push(ilike(purchaseOrder.poNumber, candidate));
  }
  whereOr.push(ilike(purchaseOrder.supplierReference, raw));

  return await db.query.purchaseOrder.findFirst({
    where: and(
      eq(purchaseOrder.organizationId, ctx.organizationId),
      notDeleted(purchaseOrder.deletedAt),
      or(...whereOr)
    ),
    with: {
      contact: true,
      lines: {
        with: { taxRate: true },
        orderBy: (l, { asc }) => [asc(l.sortOrder)],
      },
    },
  });
}

// ---------------------------------------------------------------------------
// Retrieve RFQs
// ---------------------------------------------------------------------------

export async function listRfqsAction(
  ctx: AuthContext,
  params: {
    status?: string;
    supplierName?: string;
    search?: string;
    limit?: number;
  } = {}
) {
  const limit = Math.min(Math.max(Number(params.limit) || 10, 1), 25);
  const conditions = [
    eq(requestForQuotation.organizationId, ctx.organizationId),
    notDeleted(requestForQuotation.deletedAt),
  ];

  const validStatuses = ["draft", "sent", "received", "converted", "cancelled"];
  if (params.status && validStatuses.includes(params.status.toLowerCase())) {
    conditions.push(
      eq(
        requestForQuotation.status,
        params.status.toLowerCase() as (typeof requestForQuotation.status.enumValues)[number]
      )
    );
  }

  const supplierFilter = (params.supplierName || "").trim();
  if (supplierFilter) {
    const matchedContacts = await db
      .select({ id: contact.id })
      .from(contact)
      .where(
        and(
          eq(contact.organizationId, ctx.organizationId),
          ilike(contact.name, `%${supplierFilter}%`)
        )
      );
    if (matchedContacts.length === 0) {
      return { rfqs: [], count: 0 };
    }
    conditions.push(
      inArray(
        requestForQuotation.contactId,
        matchedContacts.map((c) => c.id)
      )
    );
  }

  const searchFilter = (params.search || "").trim();
  if (searchFilter) {
    const pattern = `%${searchFilter}%`;
    const matchedContacts = await db
      .select({ id: contact.id })
      .from(contact)
      .where(
        and(
          eq(contact.organizationId, ctx.organizationId),
          ilike(contact.name, pattern)
        )
      );
    const searchConds = [
      ilike(requestForQuotation.rfqNumber, pattern),
      ilike(requestForQuotation.reference, pattern),
      ilike(requestForQuotation.supplierQuoteRef, pattern),
    ];
    if (matchedContacts.length > 0) {
      searchConds.push(
        inArray(
          requestForQuotation.contactId,
          matchedContacts.map((c) => c.id)
        )
      );
    }
    conditions.push(or(...searchConds)!);
  }

  const rows = await db.query.requestForQuotation.findMany({
    where: and(...conditions),
    orderBy: [desc(requestForQuotation.createdAt)],
    limit,
    with: {
      contact: { columns: { id: true, name: true, email: true } },
      convertedPo: { columns: { id: true, poNumber: true, status: true } },
      lines: {
        orderBy: (l, { asc }) => [asc(l.sortOrder)],
      },
    },
  });

  const baseUrl = getPublicAppUrl();
  return {
    count: rows.length,
    rfqs: rows.map((r) => ({
      id: r.id,
      rfqNumber: r.rfqNumber,
      status: r.status,
      supplierName: r.contact?.name || "Unknown Supplier",
      supplierEmail: r.contact?.email || null,
      issueDate: r.issueDate,
      responseDeadline: r.responseDeadline,
      reference: r.reference,
      supplierQuoteRef: r.supplierQuoteRef,
      leadTime: r.leadTime,
      currencyCode: r.currencyCode,
      total: r.total,
      totalFormatted: r.total > 0 ? formatMoney(r.total, r.currencyCode) : null,
      lineCount: r.lines.length,
      convertedPoNumber: r.convertedPo?.poNumber || null,
      viewUrl: `${baseUrl}/purchases/rfqs/${r.id}`,
      supplierSubmitUrl: r.responseToken ? `${baseUrl}/rfq/${r.responseToken}` : null,
    })),
  };
}

export async function getRfqDetailsAction(
  ctx: AuthContext,
  rfqNumberOrId: string
) {
  const rfq = await findRfqByNumber(ctx, rfqNumberOrId);
  if (!rfq) {
    return { error: `RFQ "${rfqNumberOrId}" not found.` };
  }

  const baseUrl = getPublicAppUrl();
  const attachments =
    Array.isArray(rfq.attachments) && rfq.attachments.length > 0
      ? rfq.attachments.map((a) => a.name)
      : rfq.attachmentName
      ? [rfq.attachmentName]
      : [];

  return {
    id: rfq.id,
    rfqNumber: rfq.rfqNumber,
    status: rfq.status,
    supplierName: rfq.contact?.name || "Unknown Supplier",
    supplierEmail: rfq.contact?.email || null,
    issueDate: rfq.issueDate,
    responseDeadline: rfq.responseDeadline,
    reference: rfq.reference,
    notes: rfq.notes,
    currencyCode: rfq.currencyCode,
    subtotal: rfq.subtotal,
    deliveryFee: rfq.deliveryFee,
    taxTotal: rfq.taxTotal,
    total: rfq.total,
    totalFormatted:
      rfq.total > 0 ? formatMoney(rfq.total, rfq.currencyCode) : "Not quoted yet",
    deliveryFeeFormatted:
      rfq.deliveryFee > 0 ? formatMoney(rfq.deliveryFee, rfq.currencyCode) : null,
    leadTime: rfq.leadTime,
    quoteValidUntil: rfq.quoteValidUntil,
    supplierQuoteRef: rfq.supplierQuoteRef,
    supplierNotes: rfq.supplierNotes,
    attachments,
    convertedPoNumber: rfq.convertedPo?.poNumber || null,
    convertedPoId: rfq.convertedPo?.id || null,
    viewUrl: `${baseUrl}/purchases/rfqs/${rfq.id}`,
    supplierSubmitUrl: rfq.responseToken
      ? `${baseUrl}/rfq/${rfq.responseToken}`
      : null,
    lines: rfq.lines.map((l) => ({
      description: l.description,
      shortDescription: l.shortDescription,
      quantity: l.quantity / 100,
      unitPrice: l.unitPrice,
      unitPriceFormatted:
        l.unitPrice > 0 ? formatMoney(l.unitPrice, rfq.currencyCode) : null,
      amountFormatted:
        l.amount > 0 ? formatMoney(l.amount, rfq.currencyCode) : null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Create RFQ
// ---------------------------------------------------------------------------

export async function createRfqAction(
  ctx: AuthContext,
  params: {
    supplierName: string;
    supplierEmail?: string;
    supplierPhone?: string;
    supplierAddress?: string;
    lines: Array<{
      description: string;
      shortDescription?: string;
      quantity?: number;
      unitPrice?: number;
    }>;
    issueDate?: string;
    responseDeadline?: string;
    reference?: string;
    notes?: string;
    currencyCode?: string;
    sendEmail?: boolean;
    personalMessage?: string;
  }
) {
  if (!params.supplierName?.trim()) {
    return { error: "Supplier name is required to create an RFQ." };
  }
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    return { error: "At least one item line is required to create an RFQ." };
  }

  const org = await getOrganizationDetails(ctx);
  const currencyCode = (params.currencyCode || org.defaultCurrency || "GBP").toUpperCase();

  const supplier = await resolveContact(ctx, {
    customerName: params.supplierName,
    customerEmail: params.supplierEmail,
    customerPhone: params.supplierPhone,
    customerAddress: params.supplierAddress,
    type: "supplier",
  });

  const rfqNumber = await getNextNumber(
    ctx.organizationId,
    "request_for_quotation",
    "rfq_number",
    "RFQ"
  );

  const today = new Date().toISOString().split("T")[0];
  const issueDate = normalizeDateInput(params.issueDate) || today;
  const responseDeadline = normalizeDateInput(params.responseDeadline) || null;
  const responseToken = randomBytes(24).toString("hex");

  let subtotal = 0;
  const processedLines = params.lines.map((l, i) => {
    const qty = Number(l.quantity) > 0 ? Number(l.quantity) : 1;
    const unitPriceMajor = Number(l.unitPrice) > 0 ? Number(l.unitPrice) : 0;
    const amount = decimalToMinorUnits(qty * unitPriceMajor, currencyCode);
    subtotal += amount;
    return {
      description: l.description.trim(),
      shortDescription: l.shortDescription?.trim() || null,
      quantity: Math.round(qty * 100),
      unitPrice: decimalToMinorUnits(unitPriceMajor, currencyCode),
      accountId: null,
      taxRateId: null,
      taxAmount: 0,
      amount,
      sortOrder: i,
    };
  });

  const [created] = await db
    .insert(requestForQuotation)
    .values({
      organizationId: ctx.organizationId,
      contactId: supplier.id,
      rfqNumber,
      issueDate,
      responseDeadline,
      reference: params.reference?.trim() || null,
      notes: params.notes?.trim() || null,
      subtotal,
      taxTotal: 0,
      total: subtotal,
      currencyCode,
      responseToken,
      createdBy: ctx.userId,
    })
    .returning();

  await db.insert(requestForQuotationLine).values(
    processedLines.map((l) => ({
      rfqId: created.id,
      ...l,
    }))
  );

  logAudit({
    ctx,
    action: "create",
    entityType: "request_for_quotation",
    entityId: created.id,
  });

  const baseUrl = getPublicAppUrl();
  let emailResult: Record<string, unknown> | undefined;
  if (params.sendEmail) {
    emailResult = await sendRfqEmailAction(ctx, {
      rfqNumber: created.rfqNumber,
      recipientEmail: params.supplierEmail || supplier.email || undefined,
      personalMessage: params.personalMessage,
    });
  }

  return {
    success: true,
    id: created.id,
    rfqNumber: created.rfqNumber,
    status: emailResult && "success" in emailResult ? "sent" : created.status,
    supplierName: supplier.name,
    supplierEmail: supplier.email || params.supplierEmail || null,
    issueDate: created.issueDate,
    responseDeadline: created.responseDeadline,
    reference: created.reference,
    lineCount: processedLines.length,
    viewUrl: `${baseUrl}/purchases/rfqs/${created.id}`,
    supplierSubmitUrl: `${baseUrl}/rfq/${responseToken}`,
    ...(emailResult ? { emailResult } : {}),
  };
}

// ---------------------------------------------------------------------------
// Edit RFQ
// ---------------------------------------------------------------------------

export async function editRfqAction(
  ctx: AuthContext,
  params: {
    rfqNumber: string;
    supplierName?: string;
    issueDate?: string;
    responseDeadline?: string | null;
    reference?: string | null;
    notes?: string | null;
    lines?: Array<{
      description: string;
      shortDescription?: string | null;
      quantity?: number;
      unitPrice?: number;
    }>;
  }
) {
  const existing = await findRfqByNumber(ctx, params.rfqNumber);
  if (!existing) {
    return { error: `RFQ "${params.rfqNumber}" not found.` };
  }

  if (existing.status === "converted" || existing.status === "cancelled") {
    return {
      error: `Cannot edit ${existing.rfqNumber} because it is ${existing.status}.`,
    };
  }

  const patch: Record<string, unknown> = { updatedAt: new Date() };

  if (params.supplierName?.trim()) {
    const supplier = await resolveContact(ctx, {
      customerName: params.supplierName,
      type: "supplier",
    });
    patch.contactId = supplier.id;
  }

  if (params.issueDate !== undefined) {
    const normalized = normalizeDateInput(params.issueDate);
    if (normalized) patch.issueDate = normalized;
  }

  if (params.responseDeadline !== undefined) {
    patch.responseDeadline = params.responseDeadline
      ? normalizeDateInput(params.responseDeadline) || params.responseDeadline
      : null;
  }

  if (params.reference !== undefined) {
    patch.reference = params.reference?.trim() || null;
  }

  if (params.notes !== undefined) {
    patch.notes = params.notes?.trim() || null;
  }

  if (Array.isArray(params.lines) && params.lines.length > 0) {
    const currencyCode = existing.currencyCode || "GBP";
    let subtotal = 0;
    const processedLines = params.lines.map((l, i) => {
      const qty = Number(l.quantity) > 0 ? Number(l.quantity) : 1;
      const unitPriceMajor = Number(l.unitPrice) > 0 ? Number(l.unitPrice) : 0;
      const amount = decimalToMinorUnits(qty * unitPriceMajor, currencyCode);
      subtotal += amount;
      return {
        rfqId: existing.id,
        description: l.description.trim(),
        shortDescription: l.shortDescription?.trim() || null,
        quantity: Math.round(qty * 100),
        unitPrice: decimalToMinorUnits(unitPriceMajor, currencyCode),
        accountId: null,
        taxRateId: null,
        taxAmount: 0,
        amount,
        sortOrder: i,
      };
    });

    patch.subtotal = subtotal;
    patch.taxTotal = 0;
    patch.total = subtotal + (existing.deliveryFee || 0);

    await db
      .delete(requestForQuotationLine)
      .where(eq(requestForQuotationLine.rfqId, existing.id));
    await db.insert(requestForQuotationLine).values(processedLines);
  }

  const [updated] = await db
    .update(requestForQuotation)
    .set(patch)
    .where(eq(requestForQuotation.id, existing.id))
    .returning();

  logAudit({
    ctx,
    action: "update",
    entityType: "request_for_quotation",
    entityId: existing.id,
    changes: diffChanges(
      existing as unknown as Record<string, unknown>,
      updated as unknown as Record<string, unknown>
    ),
  });

  const baseUrl = getPublicAppUrl();
  return {
    success: true,
    id: updated.id,
    rfqNumber: updated.rfqNumber,
    status: updated.status,
    issueDate: updated.issueDate,
    responseDeadline: updated.responseDeadline,
    reference: updated.reference,
    notes: updated.notes,
    lineCount: params.lines?.length ?? existing.lines.length,
    viewUrl: `${baseUrl}/purchases/rfqs/${updated.id}`,
  };
}

// ---------------------------------------------------------------------------
// Reopen RFQ for Revision
// ---------------------------------------------------------------------------

export async function reopenRfqAction(
  ctx: AuthContext,
  params: {
    rfqNumber: string;
    notifySupplier?: boolean;
    recipientEmail?: string;
    personalMessage?: string;
  }
) {
  const existing = await findRfqByNumber(ctx, params.rfqNumber);
  if (!existing) {
    return { error: `RFQ "${params.rfqNumber}" not found.` };
  }

  if (existing.status !== "received") {
    return {
      error: `Only RFQs with status "received" can be reopened for revision (${existing.rfqNumber} is currently "${existing.status}").`,
    };
  }

  let responseToken = existing.responseToken;
  if (!responseToken) {
    responseToken = randomBytes(24).toString("hex");
  }

  const [updated] = await db
    .update(requestForQuotation)
    .set({
      status: "sent",
      responseToken,
      updatedAt: new Date(),
    })
    .where(eq(requestForQuotation.id, existing.id))
    .returning();

  logAudit({
    ctx,
    action: "reopen",
    entityType: "request_for_quotation",
    entityId: existing.id,
    changes: { previousStatus: existing.status, newStatus: "sent" },
  });

  let emailResult: Record<string, unknown> | undefined;
  if (params.notifySupplier) {
    emailResult = await sendRfqEmailAction(ctx, {
      rfqNumber: existing.rfqNumber,
      recipientEmail: params.recipientEmail,
      personalMessage:
        params.personalMessage ||
        `We have reopened ${existing.rfqNumber} for revision. Please update your quotation using the link below.`,
    });
  }

  const baseUrl = getPublicAppUrl();
  return {
    success: true,
    id: updated.id,
    rfqNumber: updated.rfqNumber,
    previousStatus: existing.status,
    status: updated.status,
    supplierName: existing.contact?.name || "Supplier",
    supplierSubmitUrl: `${baseUrl}/rfq/${responseToken}`,
    viewUrl: `${baseUrl}/purchases/rfqs/${updated.id}`,
    ...(emailResult ? { emailResult } : {}),
  };
}

// ---------------------------------------------------------------------------
// Send RFQ Email to Supplier
// ---------------------------------------------------------------------------

export async function sendRfqEmailAction(
  ctx: AuthContext,
  params: {
    rfqNumber: string;
    recipientEmail?: string;
    subject?: string;
    personalMessage?: string;
  }
) {
  const found = await findRfqByNumber(ctx, params.rfqNumber);
  if (!found) {
    return { error: `RFQ "${params.rfqNumber}" not found.` };
  }

  if (found.status === "converted" || found.status === "cancelled") {
    return {
      error: `Cannot send ${found.rfqNumber} because it is ${found.status}.`,
    };
  }

  const email = (params.recipientEmail || found.contact?.email || "").trim();
  if (!email || !email.includes("@")) {
    return {
      error: `No email address found for supplier ${found.contact?.name || "Supplier"}. Please specify an email address, e.g. "Send RFQ ${found.rfqNumber} to supplier@example.com".`,
    };
  }

  let responseToken = found.responseToken;
  if (!responseToken) {
    responseToken = randomBytes(24).toString("hex");
    await db
      .update(requestForQuotation)
      .set({ responseToken })
      .where(eq(requestForQuotation.id, found.id));
  }

  const org = await db.query.organization.findFirst({
    where: eq(organization.id, ctx.organizationId),
  });

  const baseUrl = getPublicAppUrl();
  const submitUrl = `${baseUrl}/rfq/${responseToken}`;
  const subject =
    params.subject ||
    `Request for Quotation ${found.rfqNumber} from ${org?.name || "Fixbooks"}`;

  const html = await renderDocumentEmailHtml({
    organizationName: org?.name || "Fixbooks Business",
    contactName: found.contact?.name || "Supplier",
    documentType: "rfq",
    documentNumber: found.rfqNumber,
    personalMessage: params.personalMessage || undefined,
    amountFormatted: undefined,
    issueDateFormatted: formatDate(found.issueDate),
    dueDateFormatted: found.responseDeadline
      ? formatDate(found.responseDeadline)
      : undefined,
    viewUrl: submitUrl,
    buttonLabel: "Submit Quotation",
  });

  let pdfBuffer: Buffer | undefined;
  let pdfFilename: string | undefined;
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
    console.error("[Bot RFQ Send] Failed to render PDF:", pdfErr);
  }

  await sendDocumentEmail({
    orgId: ctx.organizationId,
    userId: ctx.userId,
    documentType: "rfq",
    documentId: found.id,
    recipientEmail: email,
    subject,
    body: html,
    attachPdf: Boolean(pdfBuffer),
    pdfBuffer,
    pdfFilename,
    replyTo: org?.contactEmail || undefined,
  });

  const nextStatus = found.status === "draft" ? "sent" : found.status;
  await db
    .update(requestForQuotation)
    .set({
      status: nextStatus,
      sentAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(requestForQuotation.id, found.id));

  logAudit({
    ctx,
    action: "send",
    entityType: "request_for_quotation",
    entityId: found.id,
    changes: { previousStatus: found.status, recipientEmail: email },
  });

  return {
    success: true,
    rfqNumber: found.rfqNumber,
    supplierName: found.contact?.name || "Supplier",
    recipientEmail: email,
    status: nextStatus,
    supplierSubmitUrl: submitUrl,
    viewUrl: `${baseUrl}/purchases/rfqs/${found.id}`,
  };
}

// ---------------------------------------------------------------------------
// Convert RFQ to PO
// ---------------------------------------------------------------------------

export async function convertRfqToPoAction(
  ctx: AuthContext,
  params: {
    rfqNumber: string;
    sendEmail?: boolean;
    recipientEmail?: string;
    personalMessage?: string;
  }
) {
  const rfq = await findRfqByNumber(ctx, params.rfqNumber);
  if (!rfq) {
    return { error: `RFQ "${params.rfqNumber}" not found.` };
  }
  if (rfq.status === "converted") {
    return {
      error: `${rfq.rfqNumber} has already been converted${
        rfq.convertedPo?.poNumber ? ` to ${rfq.convertedPo.poNumber}` : ""
      }.`,
    };
  }
  if (rfq.status === "cancelled") {
    return { error: `Cancelled RFQ ${rfq.rfqNumber} cannot be converted to a PO.` };
  }

  const poNumber = await getNextNumber(
    ctx.organizationId,
    "purchase_order",
    "po_number",
    "PO"
  );
  const today = new Date().toISOString().split("T")[0];
  const computedDueDate =
    computeDueDateFromLeadTime(today, rfq.leadTime) ??
    rfq.responseDeadline ??
    null;

  const noteParts = [
    rfq.notes,
    rfq.leadTime ? `Lead Time: ${rfq.leadTime}` : null,
    rfq.supplierQuoteRef ? `Supplier Quote Ref: ${rfq.supplierQuoteRef}` : null,
    rfq.supplierNotes ? `Supplier Notes: ${rfq.supplierNotes}` : null,
  ].filter(Boolean);

  const extraRef = rfq.supplierQuoteRef?.trim() || rfq.reference?.trim() || null;
  const poReference =
    extraRef && extraRef !== rfq.rfqNumber
      ? `${rfq.rfqNumber} · ${extraRef}`
      : rfq.rfqNumber;

  const [po] = await db
    .insert(purchaseOrder)
    .values({
      organizationId: ctx.organizationId,
      contactId: rfq.contactId,
      poNumber,
      issueDate: today,
      deliveryDate: computedDueDate,
      reference: poReference,
      notes: noteParts.length > 0 ? noteParts.join("\n") : null,
      subtotal: rfq.subtotal + (rfq.deliveryFee || 0),
      taxTotal: rfq.taxTotal,
      total: rfq.total,
      currencyCode: rfq.currencyCode,
      createdBy: ctx.userId,
    })
    .returning();

  const poLines = rfq.lines.map((l) => ({
    purchaseOrderId: po.id,
    description: l.shortDescription
      ? `${l.description}\n${l.shortDescription}`
      : l.description,
    quantity: l.quantity,
    unitPrice: l.unitPrice,
    accountId: l.accountId,
    taxRateId: l.taxRateId,
    taxAmount: l.taxAmount,
    amount: l.amount,
    sortOrder: l.sortOrder,
  }));

  if (rfq.deliveryFee && rfq.deliveryFee > 0) {
    poLines.push({
      purchaseOrderId: po.id,
      description: "Delivery",
      quantity: 100,
      unitPrice: rfq.deliveryFee,
      accountId: rfq.lines[0]?.accountId || null,
      taxRateId: rfq.lines[0]?.taxRateId || null,
      taxAmount: 0,
      amount: rfq.deliveryFee,
      sortOrder: poLines.length,
    });
  }

  if (poLines.length > 0) {
    await db.insert(purchaseOrderLine).values(poLines);
  }

  await db
    .update(requestForQuotation)
    .set({
      status: "converted",
      convertedPoId: po.id,
      updatedAt: new Date(),
    })
    .where(eq(requestForQuotation.id, rfq.id));

  logAudit({
    ctx,
    action: "convert",
    entityType: "request_for_quotation",
    entityId: rfq.id,
    changes: { convertedPoId: po.id, poNumber },
  });

  let emailResult: Record<string, unknown> | undefined;
  if (params.sendEmail) {
    emailResult = await sendPurchaseOrderEmailAction(ctx, {
      poNumber: po.poNumber,
      recipientEmail: params.recipientEmail,
      personalMessage: params.personalMessage,
    });
  }

  const baseUrl = getPublicAppUrl();
  return {
    success: true,
    rfqNumber: rfq.rfqNumber,
    poId: po.id,
    poNumber: po.poNumber,
    status: emailResult && "success" in emailResult ? "sent" : po.status,
    supplierName: rfq.contact?.name || "Supplier",
    issueDate: po.issueDate,
    expectedReadyDate: po.deliveryDate,
    total: po.total,
    totalFormatted: formatMoney(po.total, po.currencyCode),
    lineCount: poLines.length,
    viewUrl: `${baseUrl}/purchases/orders/${po.id}`,
    ...(emailResult ? { emailResult } : {}),
  };
}

// ---------------------------------------------------------------------------
// Retrieve Purchase Orders
// ---------------------------------------------------------------------------

export async function listPurchaseOrdersAction(
  ctx: AuthContext,
  params: {
    status?: string;
    supplierName?: string;
    search?: string;
    limit?: number;
  } = {}
) {
  const limit = Math.min(Math.max(Number(params.limit) || 10, 1), 25);
  const conditions = [
    eq(purchaseOrder.organizationId, ctx.organizationId),
    notDeleted(purchaseOrder.deletedAt),
  ];

  const validStatuses = ["draft", "sent", "partial", "received", "closed", "void"];
  if (params.status && validStatuses.includes(params.status.toLowerCase())) {
    conditions.push(
      eq(
        purchaseOrder.status,
        params.status.toLowerCase() as (typeof purchaseOrder.status.enumValues)[number]
      )
    );
  }

  const supplierFilter = (params.supplierName || "").trim();
  if (supplierFilter) {
    const matchedContacts = await db
      .select({ id: contact.id })
      .from(contact)
      .where(
        and(
          eq(contact.organizationId, ctx.organizationId),
          ilike(contact.name, `%${supplierFilter}%`)
        )
      );
    if (matchedContacts.length === 0) {
      return { purchaseOrders: [], count: 0 };
    }
    conditions.push(
      inArray(
        purchaseOrder.contactId,
        matchedContacts.map((c) => c.id)
      )
    );
  }

  const searchFilter = (params.search || "").trim();
  if (searchFilter) {
    const pattern = `%${searchFilter}%`;
    const matchedContacts = await db
      .select({ id: contact.id })
      .from(contact)
      .where(
        and(
          eq(contact.organizationId, ctx.organizationId),
          ilike(contact.name, pattern)
        )
      );
    const searchConds = [
      ilike(purchaseOrder.poNumber, pattern),
      ilike(purchaseOrder.reference, pattern),
      ilike(purchaseOrder.supplierReference, pattern),
    ];
    if (matchedContacts.length > 0) {
      searchConds.push(
        inArray(
          purchaseOrder.contactId,
          matchedContacts.map((c) => c.id)
        )
      );
    }
    conditions.push(or(...searchConds)!);
  }

  const rows = await db.query.purchaseOrder.findMany({
    where: and(...conditions),
    orderBy: [desc(purchaseOrder.createdAt)],
    limit,
    with: {
      contact: { columns: { id: true, name: true, email: true } },
      lines: { orderBy: (l, { asc }) => [asc(l.sortOrder)] },
    },
  });

  const poIds = rows.map((p) => p.id);
  const sourceRfqByPoId = new Map<string, string>();
  if (poIds.length > 0) {
    const linkedRfqs = await db.query.requestForQuotation.findMany({
      where: and(
        eq(requestForQuotation.organizationId, ctx.organizationId),
        inArray(requestForQuotation.convertedPoId, poIds),
        notDeleted(requestForQuotation.deletedAt)
      ),
      columns: { rfqNumber: true, convertedPoId: true },
    });
    for (const r of linkedRfqs) {
      if (r.convertedPoId) sourceRfqByPoId.set(r.convertedPoId, r.rfqNumber);
    }
  }

  const baseUrl = getPublicAppUrl();
  return {
    count: rows.length,
    purchaseOrders: rows.map((p) => ({
      id: p.id,
      poNumber: p.poNumber,
      status: p.status,
      supplierName: p.contact?.name || "Unknown Supplier",
      supplierEmail: p.contact?.email || null,
      issueDate: p.issueDate,
      expectedReadyDate: p.deliveryDate,
      reference: p.reference,
      supplierReference: p.supplierReference,
      sourceRfqNumber: sourceRfqByPoId.get(p.id) || null,
      currencyCode: p.currencyCode,
      total: p.total,
      totalFormatted: formatMoney(p.total, p.currencyCode),
      lineCount: p.lines.length,
      viewUrl: `${baseUrl}/purchases/orders/${p.id}`,
    })),
  };
}

export async function getPurchaseOrderDetailsAction(
  ctx: AuthContext,
  poNumberOrId: string
) {
  const po = await findPurchaseOrderByNumber(ctx, poNumberOrId);
  if (!po) {
    return { error: `Purchase Order "${poNumberOrId}" not found.` };
  }

  const sourceRfq = await db.query.requestForQuotation.findFirst({
    where: and(
      eq(requestForQuotation.organizationId, ctx.organizationId),
      eq(requestForQuotation.convertedPoId, po.id),
      notDeleted(requestForQuotation.deletedAt)
    ),
    columns: { id: true, rfqNumber: true },
  });

  const baseUrl = getPublicAppUrl();
  return {
    id: po.id,
    poNumber: po.poNumber,
    status: po.status,
    supplierName: po.contact?.name || "Unknown Supplier",
    supplierEmail: po.contact?.email || null,
    issueDate: po.issueDate,
    expectedReadyDate: po.deliveryDate,
    reference: po.reference,
    supplierReference: po.supplierReference,
    sourceRfqNumber: sourceRfq?.rfqNumber || null,
    notes: po.notes,
    currencyCode: po.currencyCode,
    subtotal: po.subtotal,
    taxTotal: po.taxTotal,
    total: po.total,
    totalFormatted: formatMoney(po.total, po.currencyCode),
    viewUrl: `${baseUrl}/purchases/orders/${po.id}`,
    lines: po.lines.map((l) => ({
      description: l.description,
      quantityOrdered: l.quantity / 100,
      quantityReceived: l.quantityReceived / 100,
      quantityBilled: l.quantityBilled / 100,
      unitPriceFormatted: formatMoney(l.unitPrice, po.currencyCode),
      amountFormatted: formatMoney(l.amount, po.currencyCode),
    })),
  };
}

// ---------------------------------------------------------------------------
// Create Purchase Order
// ---------------------------------------------------------------------------

export async function createPurchaseOrderAction(
  ctx: AuthContext,
  params: {
    supplierName: string;
    supplierEmail?: string;
    supplierPhone?: string;
    supplierAddress?: string;
    lines: Array<{
      description: string;
      shortDescription?: string;
      quantity?: number;
      unitPrice: number;
    }>;
    issueDate?: string;
    deliveryDate?: string;
    reference?: string;
    supplierReference?: string;
    notes?: string;
    currencyCode?: string;
    taxRatePercent?: number;
    sendEmail?: boolean;
    personalMessage?: string;
  }
) {
  if (!params.supplierName?.trim()) {
    return { error: "Supplier name is required to create a Purchase Order." };
  }
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    return { error: "At least one line item is required to create a Purchase Order." };
  }

  const org = await getOrganizationDetails(ctx);
  const currencyCode = (params.currencyCode || org.defaultCurrency || "GBP").toUpperCase();

  const supplier = await resolveContact(ctx, {
    customerName: params.supplierName,
    customerEmail: params.supplierEmail,
    customerPhone: params.supplierPhone,
    customerAddress: params.supplierAddress,
    type: "supplier",
  });

  const poNumber = await getNextNumber(
    ctx.organizationId,
    "purchase_order",
    "po_number",
    "PO"
  );

  const today = new Date().toISOString().split("T")[0];
  const issueDate = normalizeDateInput(params.issueDate) || today;
  const deliveryDate = normalizeDateInput(params.deliveryDate) || null;

  let taxRateId: string | null = null;
  if (params.taxRatePercent !== undefined && params.taxRatePercent !== null) {
    taxRateId = (await resolveTaxRateId(ctx, params.taxRatePercent)) ?? null;
  }
  const ratesMap = taxRateId ? await preloadTaxRates([taxRateId]) : new Map<string, number>();

  let subtotal = 0;
  const processedLines = params.lines.map((l, i) => {
    const qty = Number(l.quantity) > 0 ? Number(l.quantity) : 1;
    const unitPriceMajor = Number(l.unitPrice) || 0;
    const amount = decimalToMinorUnits(qty * unitPriceMajor, currencyCode);
    subtotal += amount;
    const taxAmount = taxRateId ? calcTax(amount, ratesMap.get(taxRateId) ?? 0) : 0;
    const fullDescription = l.shortDescription?.trim()
      ? `${l.description.trim()}\n${l.shortDescription.trim()}`
      : l.description.trim();
    return {
      description: fullDescription,
      quantity: Math.round(qty * 100),
      unitPrice: decimalToMinorUnits(unitPriceMajor, currencyCode),
      accountId: null,
      taxRateId,
      discountPercent: 0,
      taxAmount,
      amount,
      sortOrder: i,
    };
  });

  const taxTotal = processedLines.reduce((sum, l) => sum + l.taxAmount, 0);
  const total = subtotal + taxTotal;

  const [created] = await db
    .insert(purchaseOrder)
    .values({
      organizationId: ctx.organizationId,
      contactId: supplier.id,
      poNumber,
      issueDate,
      deliveryDate,
      reference: params.reference?.trim() || null,
      supplierReference: params.supplierReference?.trim() || null,
      notes: params.notes?.trim() || null,
      subtotal,
      taxTotal,
      total,
      currencyCode,
      createdBy: ctx.userId,
    })
    .returning();

  await db.insert(purchaseOrderLine).values(
    processedLines.map((l) => ({
      purchaseOrderId: created.id,
      ...l,
    }))
  );

  logAudit({
    ctx,
    action: "create",
    entityType: "purchase_order",
    entityId: created.id,
  });

  let emailResult: Record<string, unknown> | undefined;
  if (params.sendEmail) {
    emailResult = await sendPurchaseOrderEmailAction(ctx, {
      poNumber: created.poNumber,
      recipientEmail: params.supplierEmail || supplier.email || undefined,
      personalMessage: params.personalMessage,
    });
  }

  const baseUrl = getPublicAppUrl();
  return {
    success: true,
    id: created.id,
    poNumber: created.poNumber,
    status: emailResult && "success" in emailResult ? "sent" : created.status,
    supplierName: supplier.name,
    supplierEmail: supplier.email || params.supplierEmail || null,
    issueDate: created.issueDate,
    expectedReadyDate: created.deliveryDate,
    reference: created.reference,
    supplierReference: created.supplierReference,
    total: created.total,
    totalFormatted: formatMoney(created.total, currencyCode),
    lineCount: processedLines.length,
    viewUrl: `${baseUrl}/purchases/orders/${created.id}`,
    ...(emailResult ? { emailResult } : {}),
  };
}

// ---------------------------------------------------------------------------
// Send Purchase Order Email to Supplier
// ---------------------------------------------------------------------------

export async function sendPurchaseOrderEmailAction(
  ctx: AuthContext,
  params: {
    poNumber: string;
    recipientEmail?: string;
    subject?: string;
    personalMessage?: string;
  }
) {
  const found = await findPurchaseOrderByNumber(ctx, params.poNumber);
  if (!found) {
    return { error: `Purchase Order "${params.poNumber}" not found.` };
  }

  if (found.status === "void" || found.status === "closed") {
    return {
      error: `Cannot send ${found.poNumber} because it is ${found.status}.`,
    };
  }

  const email = (params.recipientEmail || found.contact?.email || "").trim();
  if (!email || !email.includes("@")) {
    return {
      error: `No email address found for supplier ${found.contact?.name || "Supplier"}. Please specify an email address, e.g. "Send PO ${found.poNumber} to supplier@example.com".`,
    };
  }

  const org = await db.query.organization.findFirst({
    where: eq(organization.id, ctx.organizationId),
  });

  const totalFormatted = formatMoney(found.total, found.currencyCode);
  const subject =
    params.subject ||
    `Purchase Order ${found.poNumber} from ${org?.name || "Fixbooks"}`;

  const html = await renderDocumentEmailHtml({
    organizationName: org?.name || "Fixbooks Business",
    contactName: found.contact?.name || "Supplier",
    documentType: "purchase_order",
    documentNumber: found.poNumber,
    personalMessage: params.personalMessage || undefined,
    amountFormatted: totalFormatted,
    issueDateFormatted: formatDate(found.issueDate),
    dueDateFormatted: found.deliveryDate
      ? formatDate(found.deliveryDate)
      : undefined,
  });

  let pdfBuffer: Buffer | undefined;
  let pdfFilename: string | undefined;
  try {
    const template = await db.query.documentTemplate.findFirst({
      where: and(
        eq(documentTemplate.organizationId, ctx.organizationId),
        eq(documentTemplate.type, "purchase_order"),
        eq(documentTemplate.isDefault, true),
        notDeleted(documentTemplate.deletedAt)
      ),
    });

    const orgInfo = await buildSenderSnapshot(ctx.organizationId);
    const contactInfo = found.contact
      ? buildRecipientSnapshot(found.contact)
      : { name: "Unknown" };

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
        reference: pdfReference,
        notes: found.notes,
      },
      orgInfo,
      contactInfo,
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

    pdfBuffer = Buffer.from(buf);
    pdfFilename = `purchase-order-${found.poNumber}.pdf`;
  } catch (pdfErr) {
    console.error("[Bot PO Send] Failed to render PDF:", pdfErr);
  }

  await sendDocumentEmail({
    orgId: ctx.organizationId,
    userId: ctx.userId,
    documentType: "purchase_order",
    documentId: found.id,
    recipientEmail: email,
    subject,
    body: html,
    attachPdf: Boolean(pdfBuffer),
    pdfBuffer,
    pdfFilename,
    replyTo: getPoInboundReplyTo(found.id, org?.contactEmail),
  });

  const nextStatus = found.status === "draft" ? "sent" : found.status;
  await db
    .update(purchaseOrder)
    .set({
      status: nextStatus,
      sentAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(purchaseOrder.id, found.id));

  logAudit({
    ctx,
    action: "send",
    entityType: "purchase_order",
    entityId: found.id,
    changes: { previousStatus: found.status, recipientEmail: email },
  });

  const baseUrl = getPublicAppUrl();
  return {
    success: true,
    poNumber: found.poNumber,
    supplierName: found.contact?.name || "Supplier",
    recipientEmail: email,
    total: totalFormatted,
    status: nextStatus,
    viewUrl: `${baseUrl}/purchases/orders/${found.id}`,
  };
}
