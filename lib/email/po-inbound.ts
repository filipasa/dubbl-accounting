import { db } from "@/lib/db";
import {
  purchaseOrder,
  contact,
  organization,
  users,
  member,
} from "@/lib/db/schema";
import { eq, and, ne, ilike, inArray, desc } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import { sendPlatformEmail } from "@/lib/email/resend-client";
import {
  storePoAttachment,
  validatePoAttachment,
  type PoAttachment,
} from "@/lib/purchases/po-attachments";
import {
  runAndSavePoSpecCheck,
  type SpecCheckResult,
} from "@/lib/purchases/spec-verifier";
import { getPublicAppUrl } from "@/lib/public-url";

const UUID_PATTERN =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const FREEMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "hotmail.co.uk",
  "live.com",
  "yahoo.com",
  "yahoo.co.uk",
  "icloud.com",
  "me.com",
  "protonmail.com",
  "proton.me",
  "aol.com",
  "mail.com",
  "yandex.com",
  "ukr.net",
]);

/**
 * Returns the PO-scoped inbound Reply-To address when INBOUND_EMAIL_DOMAIN is configured
 * (e.g. `po+<po-id>@inbound.fixbooks.io`), otherwise falls back to the organization's normal reply-to email.
 */
export function getPoInboundReplyTo(
  poId: string,
  fallbackReplyTo?: string | null
): string | undefined {
  const domain = process.env.INBOUND_EMAIL_DOMAIN?.trim().replace(/^@/, "");
  if (domain && poId) {
    return `po+${poId}@${domain}`;
  }
  return fallbackReplyTo?.trim() || undefined;
}

/**
 * Extracts a bare lowercase email address from headers like:
 * `"VIP Master <sales@vipmaster.com>"` -> `"sales@vipmaster.com"`.
 */
export function extractEmailAddress(raw: string): string {
  const trimmed = (raw || "").trim();
  const angle = trimmed.match(/<([^<>@\s]+@[^<>@\s]+)>/);
  if (angle) return angle[1].trim().toLowerCase();
  const plain = trimmed.match(/([^\s<>,"']+@[^\s<>,"']+)/);
  return plain ? plain[1].trim().toLowerCase() : trimmed.toLowerCase();
}

/**
 * Parses `po+<uuid>@...` from To/CC recipient lists.
 */
export function extractPoIdFromRecipients(recipients: string[]): string | null {
  const re = new RegExp(`^po\\+(${UUID_PATTERN})@`, "i");
  for (const raw of recipients) {
    const email = extractEmailAddress(raw);
    const m = email.match(re);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/**
 * Finds candidate PO numbers like `PO-00007`, `PO 00007`, `PO#7` in subject/body/filenames.
 */
export function extractPoNumbersFromText(text: string): string[] {
  const found = new Set<string>();
  const re = /(?:^|[^A-Za-z0-9])PO[\s\-#_]*0*(\d{1,7})(?=$|[^0-9])/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text || "")) !== null) {
    const digits = match[1];
    found.add(`PO-${digits.padStart(5, "0")}`);
    found.add(`PO-${digits}`);
  }
  return Array.from(found);
}

/**
 * Determines whether an inbound email attachment is a real document we should keep
 * (filters out tiny inline email signature icons while keeping PDFs, docs, and real images).
 */
export function shouldKeepInboundAttachment(att: {
  filename: string;
  contentType: string;
  size: number;
  contentDisposition?: string | null;
  contentId?: string | null;
}): boolean {
  const mime = (att.contentType || "").split(";")[0].trim().toLowerCase();
  const lowerName = (att.filename || "").toLowerCase();
  const isInline =
    (att.contentDisposition || "").toLowerCase() === "inline" ||
    Boolean(att.contentId);

  // Always keep PDFs and Office/CSV documents
  if (
    mime === "application/pdf" ||
    lowerName.endsWith(".pdf") ||
    lowerName.endsWith(".xlsx") ||
    lowerName.endsWith(".xls") ||
    lowerName.endsWith(".docx") ||
    lowerName.endsWith(".doc") ||
    lowerName.endsWith(".csv")
  ) {
    return true;
  }

  // Skip small inline signature logos (e.g. image001.png < 40KB)
  if (isInline && mime.startsWith("image/") && att.size < 40 * 1024) {
    return false;
  }

  return validatePoAttachment(att.filename, att.contentType, att.size) === null;
}

export interface InboundAttachmentInput {
  id?: string;
  filename: string;
  contentType: string;
  buffer: Buffer;
  contentDisposition?: string | null;
  contentId?: string | null;
}

export interface InboundEmailInput {
  emailId?: string;
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  text?: string | null;
  html?: string | null;
  attachments: InboundAttachmentInput[];
}

export interface InboundProcessResult {
  matched: boolean;
  matchStrategy?: "reply_to_po_id" | "po_number" | "single_open_po";
  purchaseOrderId?: string;
  poNumber?: string;
  organizationId?: string;
  addedAttachments: Array<{ id: string; name: string; size?: number }>;
  skippedCount: number;
  specCheck?: SpecCheckResult | null;
  forwardedTo?: string | null;
  reason?: string;
}

async function resolveTargetPo(input: InboundEmailInput): Promise<{
  po:
    | (typeof purchaseOrder.$inferSelect & {
        contact: { id: string; name: string; email: string | null } | null;
        organization: { id: string; name: string; contactEmail: string | null } | null;
      })
    | null;
  strategy?: "reply_to_po_id" | "po_number" | "single_open_po";
}> {
  const allRecipients = [...(input.to || []), ...(input.cc || [])];

  // Strategy 1: Exact `po+<uuid>@...` Reply-To match
  const poIdFromAddress = extractPoIdFromRecipients(allRecipients);
  if (poIdFromAddress) {
    const found = await db.query.purchaseOrder.findFirst({
      where: and(
        eq(purchaseOrder.id, poIdFromAddress),
        notDeleted(purchaseOrder.deletedAt)
      ),
      with: {
        contact: { columns: { id: true, name: true, email: true } },
        organization: { columns: { id: true, name: true, contactEmail: true } },
      },
    });
    if (found) {
      return { po: found, strategy: "reply_to_po_id" };
    }
  }

  // Strategy 2: Dedicated inbox address (e.g. orders@inbound.fixbooks.io)
  // Identify candidate organizations from sender email (either a supplier contact OR an internal user forwarding the email)
  const senderEmail = extractEmailAddress(input.from);
  const senderDomain = senderEmail.includes("@") ? senderEmail.split("@")[1] : "";

  const orgIds = new Set<string>();
  const supplierContactIds = new Set<string>();

  if (senderEmail) {
    const exactContacts = await db
      .select({ id: contact.id, organizationId: contact.organizationId })
      .from(contact)
      .where(
        and(ilike(contact.email, senderEmail), notDeleted(contact.deletedAt))
      );
    for (const c of exactContacts) {
      orgIds.add(c.organizationId);
      supplierContactIds.add(c.id);
    }

    // Domain match for business supplier emails (e.g. accounting@vipmaster.com vs sales@vipmaster.com)
    if (supplierContactIds.size === 0 && senderDomain && !FREEMAIL_DOMAINS.has(senderDomain)) {
      const domainContacts = await db
        .select({ id: contact.id, organizationId: contact.organizationId })
        .from(contact)
        .where(
          and(
            ilike(contact.email, `%@${senderDomain}`),
            notDeleted(contact.deletedAt)
          )
        );
      for (const c of domainContacts) {
        orgIds.add(c.organizationId);
        supplierContactIds.add(c.id);
      }
    }

    // Internal user forwarding a supplier email from their own inbox
    const matchedUser = await db.query.users.findFirst({
      where: ilike(users.email, senderEmail),
      columns: { id: true },
    });
    if (matchedUser) {
      const memberships = await db
        .select({ organizationId: member.organizationId })
        .from(member)
        .where(eq(member.userId, matchedUser.id));
      for (const m of memberships) {
        orgIds.add(m.organizationId);
      }
    }

    // Also check organization.contactEmail
    const matchedOrgs = await db
      .select({ id: organization.id })
      .from(organization)
      .where(ilike(organization.contactEmail, senderEmail));
    for (const o of matchedOrgs) {
      orgIds.add(o.id);
    }
  }

  if (orgIds.size === 0) {
    return { po: null };
  }

  const orgIdList = Array.from(orgIds);

  // Extract PO numbers from subject, attachment filenames, and email text
  const searchCorpus = [
    input.subject || "",
    ...input.attachments.map((a) => a.filename || ""),
    (input.text || "").slice(0, 4000),
  ].join("\n");
  const candidatePoNumbers = extractPoNumbersFromText(searchCorpus);

  if (candidatePoNumbers.length > 0) {
    // Prefer matching both org + supplier contact if known
    if (supplierContactIds.size > 0) {
      const exactSupplierPo = await db.query.purchaseOrder.findFirst({
        where: and(
          inArray(purchaseOrder.organizationId, orgIdList),
          inArray(purchaseOrder.contactId, Array.from(supplierContactIds)),
          inArray(purchaseOrder.poNumber, candidatePoNumbers),
          ne(purchaseOrder.status, "void"),
          notDeleted(purchaseOrder.deletedAt)
        ),
        orderBy: [desc(purchaseOrder.createdAt)],
        with: {
          contact: { columns: { id: true, name: true, email: true } },
          organization: { columns: { id: true, name: true, contactEmail: true } },
        },
      });
      if (exactSupplierPo) {
        return { po: exactSupplierPo, strategy: "po_number" };
      }
    }

    // Otherwise match by org + PO number (e.g. forwarded by an internal user)
    const orgPo = await db.query.purchaseOrder.findFirst({
      where: and(
        inArray(purchaseOrder.organizationId, orgIdList),
        inArray(purchaseOrder.poNumber, candidatePoNumbers),
        ne(purchaseOrder.status, "void"),
        notDeleted(purchaseOrder.deletedAt)
      ),
      orderBy: [desc(purchaseOrder.createdAt)],
      with: {
        contact: { columns: { id: true, name: true, email: true } },
        organization: { columns: { id: true, name: true, contactEmail: true } },
      },
    });
    if (orgPo) {
      return { po: orgPo, strategy: "po_number" };
    }
  }

  // Strategy 3: No PO number mentioned, but sender matches a supplier with exactly 1 open PO
  if (supplierContactIds.size > 0) {
    const openPos = await db.query.purchaseOrder.findMany({
      where: and(
        inArray(purchaseOrder.organizationId, orgIdList),
        inArray(purchaseOrder.contactId, Array.from(supplierContactIds)),
        inArray(purchaseOrder.status, ["sent", "partial"]),
        notDeleted(purchaseOrder.deletedAt)
      ),
      limit: 2,
      with: {
        contact: { columns: { id: true, name: true, email: true } },
        organization: { columns: { id: true, name: true, contactEmail: true } },
      },
    });
    if (openPos.length === 1) {
      return { po: openPos[0], strategy: "single_open_po" };
    }
  }

  return { po: null };
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Matches an inbound email to a Purchase Order, stores valid document attachments on that PO,
 * and forwards a copy of the email to the organization's contactEmail so the buyer never misses a reply.
 */
export async function processInboundPoEmail(
  input: InboundEmailInput
): Promise<InboundProcessResult> {
  const { po, strategy } = await resolveTargetPo(input);
  if (!po) {
    return {
      matched: false,
      addedAttachments: [],
      skippedCount: input.attachments.length,
      reason: "No matching Purchase Order found for inbound email.",
    };
  }

  const existing: PoAttachment[] = Array.isArray(po.attachments) ? po.attachments : [];
  const existingIds = new Set(existing.map((a) => a.id));
  const newAttachments: PoAttachment[] = [];
  let skippedCount = 0;

  for (const att of input.attachments) {
    const deterministicId =
      input.emailId && att.id ? `email-${input.emailId}-${att.id}` : undefined;

    if (deterministicId && existingIds.has(deterministicId)) {
      skippedCount++;
      continue;
    }

    if (
      !shouldKeepInboundAttachment({
        filename: att.filename,
        contentType: att.contentType,
        size: att.buffer.length,
        contentDisposition: att.contentDisposition,
        contentId: att.contentId,
      })
    ) {
      skippedCount++;
      continue;
    }

    const stored = await storePoAttachment({
      orgId: po.organizationId,
      poId: po.id,
      name: att.filename || "supplier-order.pdf",
      contentType: att.contentType || "application/pdf",
      buffer: att.buffer,
      source: "email",
      id: deterministicId,
    });
    newAttachments.push(stored);
  }

  let specCheck: SpecCheckResult | null = null;
  if (newAttachments.length > 0) {
    await db
      .update(purchaseOrder)
      .set({
        attachments: [...existing, ...newAttachments],
        updatedAt: new Date(),
      })
      .where(eq(purchaseOrder.id, po.id));

    try {
      specCheck = await runAndSavePoSpecCheck(po.id, po.organizationId);
    } catch (specErr) {
      console.error("[Inbound PO Email] Spec verification failed:", specErr);
    }
  }

  // Forward a copy of the reply to the organization's inbox so the buyer never misses a supplier message
  let forwardedTo: string | null = null;
  const forwardTarget = po.organization?.contactEmail?.trim();
  const senderEmail = extractEmailAddress(input.from);
  const shouldForward =
    Boolean(forwardTarget) &&
    forwardTarget!.toLowerCase() !== senderEmail &&
    process.env.INBOUND_EMAIL_FORWARD_ENABLED !== "false";

  if (shouldForward && forwardTarget) {
    try {
      const baseUrl = getPublicAppUrl();
      const poUrl = `${baseUrl}/purchases/orders/${po.id}`;
      const attachedSummary =
        newAttachments.length > 0
          ? `<p style="margin:6px 0 0;font-size:13px;color:#065f46;"><strong>Automatically attached to ${escapeHtml(po.poNumber)}:</strong> ${newAttachments.map((a) => escapeHtml(a.name)).join(", ")}</p>`
          : `<p style="margin:6px 0 0;font-size:13px;color:#475569;">No new PDF/document attachments were found on this email.</p>`;

      const specBannerHtml =
        specCheck?.status === "warning"
          ? `<div style="margin:10px 0 0;padding:10px 12px;border-radius:6px;background:#fffbeb;border:1px solid #fcd34d;color:#78350f;font-size:12px;">
              <strong>⚠️ Specification Warning (${specCheck.discrepancies.length} ${specCheck.discrepancies.length === 1 ? "discrepancy" : "discrepancies"}):</strong>
              <ul style="margin:6px 0 0;padding-left:18px;">
                ${specCheck.discrepancies
                  .map(
                    (d) =>
                      `<li><strong>${escapeHtml(d.item)} — ${escapeHtml(d.field)}:</strong> Requested <em>${escapeHtml(d.requested)}</em>, Found in PDF: <span style="color:#b91c1c;"><strong>${escapeHtml(d.foundInPdf)}</strong></span></li>`
                  )
                  .join("")}
              </ul>
            </div>`
          : specCheck?.status === "passed"
          ? `<p style="margin:6px 0 0;font-size:12px;color:#065f46;">✅ <strong>Specification check passed:</strong> ${escapeHtml(specCheck.summary)}</p>`
          : "";

      const bodyHtml = input.html
        ? input.html
        : `<pre style="white-space:pre-wrap;font-family:sans-serif;font-size:14px;color:#111827;">${escapeHtml(input.text || "(No email body)")}</pre>`;

      const wrappedHtml = `
        <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:680px;">
          <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;padding:12px 16px;margin-bottom:16px;">
            <p style="margin:0;font-size:13px;color:#064e3b;">
              <strong>Supplier email linked to ${escapeHtml(po.poNumber)}</strong>
              (${escapeHtml(po.contact?.name || senderEmail)}) &middot;
              <a href="${poUrl}" style="color:#059669;text-decoration:underline;">Open in Fixbooks</a>
            </p>
            ${attachedSummary}
            ${specBannerHtml}
            <p style="margin:6px 0 0;font-size:12px;color:#475569;">From: ${escapeHtml(input.from)}</p>
          </div>
          <div>${bodyHtml}</div>
        </div>
      `;

      await sendPlatformEmail({
        to: forwardTarget,
        replyTo: senderEmail || undefined,
        subject: `[${po.poNumber}] ${input.subject || "Supplier Reply"}`,
        html: wrappedHtml,
        attachments: input.attachments
          .filter((a) =>
            shouldKeepInboundAttachment({
              filename: a.filename,
              contentType: a.contentType,
              size: a.buffer.length,
              contentDisposition: a.contentDisposition,
              contentId: a.contentId,
            })
          )
          .map((a) => ({
            filename: a.filename || "attachment.pdf",
            content: a.buffer,
          })),
      });
      forwardedTo = forwardTarget;
    } catch (fwdErr) {
      console.error("[Inbound PO Email] Failed to forward copy to org inbox:", fwdErr);
    }
  }

  return {
    matched: true,
    matchStrategy: strategy,
    purchaseOrderId: po.id,
    poNumber: po.poNumber,
    organizationId: po.organizationId,
    addedAttachments: newAttachments.map((a) => ({
      id: a.id,
      name: a.name,
      size: a.size,
    })),
    skippedCount,
    specCheck,
    forwardedTo,
  };
}
