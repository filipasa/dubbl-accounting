import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  requestForQuotation,
  requestForQuotationLine,
  organization,
  emailConfig,
  member,
  users,
} from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import { decimalToMinorUnits, formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { resolvePublicBaseUrl } from "@/lib/public-url";
import { sendPlatformEmail } from "@/lib/email/resend-client";
import { sendEmail } from "@/lib/email/smtp-client";
import { uploadObject, getObjectBuffer } from "@/lib/s3";
import { randomUUID } from "crypto";
import { z } from "zod";
import {
  isSpecCheckableFile,
  type SpecCheckResult,
} from "@/lib/purchases/spec-verifier";

export const maxDuration = 60;

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB per file
const MAX_TOTAL_BYTES = 25 * 1024 * 1024; // 25 MB total across all files
const MAX_FILES = 10;

interface RfqAttachmentRecord {
  id: string;
  name: string;
  key: string;
  contentType: string;
  size?: number;
}

function normalizeAttachments(rfq: {
  attachments?: RfqAttachmentRecord[] | null;
  attachmentName?: string | null;
  attachmentKey?: string | null;
  attachmentContentType?: string | null;
}): RfqAttachmentRecord[] {
  if (Array.isArray(rfq.attachments) && rfq.attachments.length > 0) {
    return rfq.attachments;
  }
  if (rfq.attachmentName && rfq.attachmentKey) {
    return [
      {
        id: "legacy-0",
        name: rfq.attachmentName,
        key: rfq.attachmentKey,
        contentType: rfq.attachmentContentType || "application/octet-stream",
      },
    ];
  }
  return [];
}
const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
  "text/csv",
]);

const linePriceSchema = z.object({
  id: z.string().min(1),
  unitPrice: z.number().min(0),
});

export async function GET(
  _request: Request,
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
        contact: { columns: { id: true, name: true, email: true } },
        lines: {
          orderBy: (l, { asc }) => [asc(l.sortOrder)],
        },
      },
    });

    if (!rfq) {
      return NextResponse.json(
        { error: "Request for quotation not found" },
        { status: 404 }
      );
    }

    const org = await db.query.organization.findFirst({
      where: eq(organization.id, rfq.organizationId),
      columns: { name: true, logo: true, contactEmail: true, defaultCurrency: true },
    });

    return NextResponse.json({
      rfq: {
        id: rfq.id,
        rfqNumber: rfq.rfqNumber,
        issueDate: rfq.issueDate,
        responseDeadline: rfq.responseDeadline,
        status: rfq.status,
        reference: rfq.reference,
        notes: rfq.notes,
        currencyCode: rfq.currencyCode || org?.defaultCurrency || "GBP",
        subtotal: rfq.subtotal,
        deliveryFee: rfq.deliveryFee,
        taxTotal: rfq.taxTotal,
        total: rfq.total,
        leadTime: rfq.leadTime,
        quoteValidUntil: rfq.quoteValidUntil,
        supplierQuoteRef: rfq.supplierQuoteRef,
        supplierNotes: rfq.supplierNotes,
        attachmentName: rfq.attachmentName,
        attachments: normalizeAttachments(rfq).map((a) => ({
          id: a.id,
          name: a.name,
          contentType: a.contentType,
          size: a.size,
        })),
        specCheck: rfq.specCheck ?? null,
        receivedAt: rfq.receivedAt,
        contact: rfq.contact,
        lines: rfq.lines.map((l) => ({
          id: l.id,
          description: l.description,
          shortDescription: l.shortDescription,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          amount: l.amount,
          taxAmount: l.taxAmount,
        })),
      },
      organization: {
        name: org?.name || "Company",
        logoUrl: org?.logo || null,
        email: org?.contactEmail || null,
      },
    });
  } catch (err) {
    console.error("[Public RFQ GET] Error:", err);
    return NextResponse.json(
      { error: "Failed to load RFQ" },
      { status: 500 }
    );
  }
}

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
        contact: { columns: { id: true, name: true, email: true } },
        lines: { orderBy: (l, { asc }) => [asc(l.sortOrder)] },
      },
    });

    if (!rfq) {
      return NextResponse.json(
        { error: "Request for quotation not found" },
        { status: 404 }
      );
    }

    if (
      rfq.status === "received" ||
      rfq.status === "converted" ||
      rfq.status === "cancelled"
    ) {
      return NextResponse.json(
        {
          error:
            rfq.status === "received"
              ? "This quotation has already been submitted and locked. Please contact the buyer if you need to submit a revision."
              : rfq.status === "converted"
              ? "This RFQ has already been accepted and converted to a Purchase Order."
              : "This RFQ has been cancelled and is no longer accepting quotes.",
        },
        { status: 400 }
      );
    }

    const isRevision = Boolean(rfq.receivedAt);

    const contentType = request.headers.get("content-type") || "";
    let linesInput: Array<{ id: string; unitPrice: number }> = [];
    let currencyCode = rfq.currencyCode || "GBP";
    let leadTime: string | null = null;
    let deliveryFeeMajor = 0;
    let taxRatePercent = 0;
    let quoteValidUntil: string | null = null;
    let supplierQuoteRef: string | null = null;
    let supplierNotes: string | null = null;
    const uploadedFiles: File[] = [];
    let keepAttachmentIds: string[] | null = null;
    let preUploadedAttachments: RfqAttachmentRecord[] = [];
    let submittedSpecCheck: SpecCheckResult | null | undefined = undefined;

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const linesRaw = String(formData.get("lines") || "[]");
      linesInput = z.array(linePriceSchema).parse(JSON.parse(linesRaw));

      const rawCurrency = String(formData.get("currencyCode") || "").trim().toUpperCase();
      if (/^[A-Z]{3}$/.test(rawCurrency)) currencyCode = rawCurrency;

      leadTime = String(formData.get("leadTime") || "").trim() || null;
      deliveryFeeMajor = Math.max(0, parseFloat(String(formData.get("deliveryFee") || "0")) || 0);
      taxRatePercent = Math.max(0, Math.min(100, parseFloat(String(formData.get("taxRatePercent") || "0")) || 0));
      quoteValidUntil = String(formData.get("quoteValidUntil") || "").trim() || null;
      supplierQuoteRef = String(formData.get("supplierQuoteRef") || "").trim() || null;
      supplierNotes = String(formData.get("supplierNotes") || "").trim() || null;

      const keepRaw = formData.get("keepAttachmentIds");
      if (typeof keepRaw === "string" && keepRaw.trim()) {
        try {
          const parsedKeep = JSON.parse(keepRaw);
          if (Array.isArray(parsedKeep)) {
            keepAttachmentIds = parsedKeep.map(String);
          }
        } catch {
          // ignore malformed keepAttachmentIds
        }
      }

      const multiEntries = formData.getAll("files");
      for (const entry of multiEntries) {
        if (entry && typeof entry === "object" && "arrayBuffer" in entry && entry.size > 0) {
          uploadedFiles.push(entry as File);
        }
      }
      const singleEntry = formData.get("file");
      if (singleEntry && typeof singleEntry === "object" && "arrayBuffer" in singleEntry && singleEntry.size > 0) {
        uploadedFiles.push(singleEntry as File);
      }
    } else {
      const body = await request.json();
      linesInput = z.array(linePriceSchema).parse(body.lines || []);
      if (typeof body.currencyCode === "string" && /^[A-Z]{3}$/.test(body.currencyCode.toUpperCase())) {
        currencyCode = body.currencyCode.toUpperCase();
      }
      leadTime = body.leadTime ? String(body.leadTime).trim() : null;
      deliveryFeeMajor = Math.max(0, Number(body.deliveryFee) || 0);
      taxRatePercent = Math.max(0, Math.min(100, Number(body.taxRatePercent) || 0));
      quoteValidUntil = body.quoteValidUntil ? String(body.quoteValidUntil).trim() : null;
      supplierQuoteRef = body.supplierQuoteRef ? String(body.supplierQuoteRef).trim() : null;
      supplierNotes = body.supplierNotes ? String(body.supplierNotes).trim() : null;

      if (Array.isArray(body.keepAttachmentIds)) {
        keepAttachmentIds = body.keepAttachmentIds.map(String);
      }
      if (Array.isArray(body.uploadedAttachments)) {
        const expectedPrefix = `rfqs/${rfq.organizationId}/${rfq.id}/`;
        for (const item of body.uploadedAttachments) {
          if (
            item &&
            typeof item.id === "string" &&
            typeof item.name === "string" &&
            typeof item.key === "string" &&
            (item.key.startsWith(expectedPrefix) || item.key.startsWith("data:"))
          ) {
            preUploadedAttachments.push({
              id: item.id,
              name: item.name,
              key: item.key,
              contentType:
                typeof item.contentType === "string"
                  ? item.contentType
                  : "application/octet-stream",
              size: typeof item.size === "number" ? item.size : undefined,
            });
          }
        }
      }

      if (body.specCheck && typeof body.specCheck === "object") {
        const sc = body.specCheck as Record<string, unknown>;
        if (
          sc.status === "passed" ||
          sc.status === "warning" ||
          sc.status === "error"
        ) {
          submittedSpecCheck = {
            status: sc.status,
            checkedAt:
              typeof sc.checkedAt === "string"
                ? sc.checkedAt
                : new Date().toISOString(),
            checkedFiles: Array.isArray(sc.checkedFiles)
              ? sc.checkedFiles.map(String)
              : [],
            summary: typeof sc.summary === "string" ? sc.summary : "",
            discrepancies: Array.isArray(sc.discrepancies)
              ? (sc.discrepancies as SpecCheckResult["discrepancies"])
              : [],
            missingFromPdf: Array.isArray(sc.missingFromPdf)
              ? (sc.missingFromPdf as SpecCheckResult["missingFromPdf"])
              : [],
            matchedHighlights: Array.isArray(sc.matchedHighlights)
              ? sc.matchedHighlights.map(String)
              : [],
            acknowledgedBySupplier: Boolean(sc.acknowledgedBySupplier),
          };
        }
      } else if (body.specCheck === null) {
        submittedSpecCheck = null;
      }
    }

    const priceByLineId = new Map(linesInput.map((l) => [l.id, l.unitPrice]));

    // Validate & upload optional files (supports multiple files + pre-uploaded files)
    const existingAttachments = normalizeAttachments(rfq);
    const retainedAttachments =
      keepAttachmentIds !== null
        ? existingAttachments.filter((a) => keepAttachmentIds!.includes(a.id))
        : existingAttachments;

    if (
      retainedAttachments.length +
        preUploadedAttachments.length +
        uploadedFiles.length >
      MAX_FILES
    ) {
      return NextResponse.json(
        { error: `You can attach up to ${MAX_FILES} files per quotation.` },
        { status: 400 }
      );
    }

    const totalNewBytes = uploadedFiles.reduce((sum, f) => sum + f.size, 0);
    if (totalNewBytes > MAX_TOTAL_BYTES) {
      return NextResponse.json(
        { error: "Total uploaded file size must be 25 MB or smaller." },
        { status: 400 }
      );
    }

    const newAttachments: RfqAttachmentRecord[] = [...preUploadedAttachments];
    const emailAttachments: Array<{ filename: string; content: Buffer }> = [];

    for (const uploadedFile of uploadedFiles) {
      if (uploadedFile.size > MAX_FILE_BYTES) {
        return NextResponse.json(
          { error: `"${uploadedFile.name}" exceeds the 10 MB per-file limit.` },
          { status: 400 }
        );
      }
      const mime = uploadedFile.type || "application/octet-stream";
      if (mime !== "application/octet-stream" && !ALLOWED_MIME_TYPES.has(mime)) {
        return NextResponse.json(
          { error: `Unsupported file type for "${uploadedFile.name}". Please upload PDF, image, Word, Excel, or CSV.` },
          { status: 400 }
        );
      }

      const fileBuf = Buffer.from(await uploadedFile.arrayBuffer());
      emailAttachments.push({ filename: uploadedFile.name, content: fileBuf });
      const safeName = uploadedFile.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
      const s3Key = `rfqs/${rfq.organizationId}/${rfq.id}/${Date.now()}-${randomUUID().slice(0, 8)}-${safeName}`;

      let key: string;
      if (process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY && process.env.S3_BUCKET) {
        try {
          await uploadObject(s3Key, fileBuf, mime);
          key = s3Key;
        } catch (s3Err) {
          console.error("[Public RFQ POST] S3 upload failed, falling back to inline data URI:", s3Err);
          key = `data:${mime};base64,${fileBuf.toString("base64")}`;
        }
      } else {
        key = `data:${mime};base64,${fileBuf.toString("base64")}`;
      }

      newAttachments.push({
        id: randomUUID(),
        name: uploadedFile.name,
        key,
        contentType: mime,
        size: uploadedFile.size,
      });
    }

    const finalAttachments = [...retainedAttachments, ...newAttachments];
    const primaryAttachment = finalAttachments[0] ?? null;
    const attachmentName = primaryAttachment?.name ?? null;
    const attachmentKey = primaryAttachment?.key ?? null;
    const attachmentContentType = primaryAttachment?.contentType ?? null;

    let subtotal = 0;
    let itemsTaxTotal = 0;

    for (const line of rfq.lines) {
      const unitPriceMajor = priceByLineId.has(line.id)
        ? Math.max(0, priceByLineId.get(line.id)!)
        : line.unitPrice / 100;
      const qty = line.quantity / 100;
      const unitPriceMinor = decimalToMinorUnits(unitPriceMajor, currencyCode);
      const lineAmount = decimalToMinorUnits(qty * unitPriceMajor, currencyCode);
      const lineTax = taxRatePercent > 0 ? Math.round((lineAmount * taxRatePercent) / 100) : 0;

      subtotal += lineAmount;
      itemsTaxTotal += lineTax;

      await db
        .update(requestForQuotationLine)
        .set({
          unitPrice: unitPriceMinor,
          amount: lineAmount,
          taxAmount: lineTax,
        })
        .where(eq(requestForQuotationLine.id, line.id));
    }

    const deliveryFeeMinor = decimalToMinorUnits(deliveryFeeMajor, currencyCode);
    const deliveryTax =
      taxRatePercent > 0 && deliveryFeeMinor > 0
        ? Math.round((deliveryFeeMinor * taxRatePercent) / 100)
        : 0;
    const taxTotal = itemsTaxTotal + deliveryTax;
    const total = subtotal + deliveryFeeMinor + taxTotal;

    const hasCheckableAttachments = finalAttachments.some((a) =>
      isSpecCheckableFile(a.name, a.contentType)
    );
    const nextSpecCheck = !hasCheckableAttachments
      ? null
      : submittedSpecCheck !== undefined
      ? submittedSpecCheck
      : rfq.specCheck ?? null;

    const [updated] = await db
      .update(requestForQuotation)
      .set({
        status: "received",
        receivedAt: new Date(),
        currencyCode,
        subtotal,
        deliveryFee: deliveryFeeMinor,
        taxTotal,
        total,
        leadTime,
        quoteValidUntil,
        supplierQuoteRef,
        supplierNotes,
        attachmentName,
        attachmentKey,
        attachmentContentType,
        attachments: finalAttachments,
        specCheck: nextSpecCheck,
        updatedAt: new Date(),
      })
      .where(eq(requestForQuotation.id, rfq.id))
      .returning();

    // Send email notification to the buyer organization confirming the supplier's quotation
    try {
      const org = await db.query.organization.findFirst({
        where: eq(organization.id, rfq.organizationId),
        columns: { name: true, contactEmail: true },
      });
      const smtp = await db.query.emailConfig.findFirst({
        where: eq(emailConfig.organizationId, rfq.organizationId),
      });

      const isDeliverable = (email: string | null | undefined): email is string =>
        Boolean(
          email &&
            email.includes("@") &&
            !email.endsWith(".local") &&
            !email.endsWith(".dev") &&
            !email.endsWith(".example")
        );

      const recipientSet = new Set<string>();
      if (isDeliverable(org?.contactEmail)) recipientSet.add(org.contactEmail);
      if (smtp?.isVerified && isDeliverable(smtp.fromEmail)) recipientSet.add(smtp.fromEmail);

      if (rfq.createdBy) {
        const creator = await db.query.users.findFirst({
          where: eq(users.id, rfq.createdBy),
          columns: { email: true },
        });
        if (isDeliverable(creator?.email)) recipientSet.add(creator.email);
      }

      if (recipientSet.size === 0) {
        const orgMembers = await db
          .select({ email: users.email, role: member.role })
          .from(member)
          .innerJoin(users, eq(member.userId, users.id))
          .where(eq(member.organizationId, rfq.organizationId));
        for (const m of orgMembers) {
          if ((m.role === "owner" || m.role === "admin") && isDeliverable(m.email)) {
            recipientSet.add(m.email);
          }
        }
        if (recipientSet.size === 0) {
          for (const m of orgMembers) {
            if (isDeliverable(m.email)) recipientSet.add(m.email);
          }
        }
      }

      if (recipientSet.size > 0) {
        const supplierName = rfq.contact?.name || "Supplier";
        const baseUrl = resolvePublicBaseUrl(request);
        const rfqUrl = `${baseUrl}/purchases/rfqs/${rfq.id}`;
        const esc = (s: string) =>
          s
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");

        const detailRows = [
          `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;">Supplier</td><td style="padding:6px 0;font-weight:600;color:#111827;">${esc(supplierName)}</td></tr>`,
          `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;">Quoted Total</td><td style="padding:6px 0;font-weight:600;color:#111827;">${esc(formatMoney(total, currencyCode))}</td></tr>`,
          deliveryFeeMinor > 0
            ? `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;">Delivery Fee</td><td style="padding:6px 0;color:#111827;">${esc(formatMoney(deliveryFeeMinor, currencyCode))}</td></tr>`
            : "",
          leadTime
            ? `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;">Lead Time</td><td style="padding:6px 0;color:#111827;">${esc(leadTime)}</td></tr>`
            : "",
          supplierQuoteRef
            ? `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;">Supplier Quote Ref</td><td style="padding:6px 0;color:#111827;">${esc(supplierQuoteRef)}</td></tr>`
            : "",
          quoteValidUntil
            ? `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;">Valid Until</td><td style="padding:6px 0;color:#111827;">${esc(formatDate(quoteValidUntil))}</td></tr>`
            : "",
          finalAttachments.length > 0
            ? `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;">Attachments (${finalAttachments.length})</td><td style="padding:6px 0;color:#111827;">${finalAttachments.map((a) => esc(a.name)).join(", ")}</td></tr>`
            : "",
        ]
          .filter(Boolean)
          .join("");

        const html = `
          <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111827;">
            <p style="font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;color:#059669;margin:0 0 6px;">${isRevision ? "Revised Supplier Quotation Received" : "Supplier Quotation Received"}</p>
            <h1 style="font-size:20px;margin:0 0 12px;">${esc(rfq.rfqNumber)} — ${esc(supplierName)}</h1>
            <p style="font-size:14px;color:#4b5563;line-height:1.5;margin:0 0 20px;">
              <strong>${esc(supplierName)}</strong> has submitted ${isRevision ? "a revised" : "their"} quotation for <strong>${esc(rfq.rfqNumber)}</strong>.
            </p>
            <table style="width:100%;border-collapse:collapse;font-size:14px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:12px;margin-bottom:20px;">
              ${detailRows}
            </table>
            ${
              supplierNotes
                ? `<div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:12px 14px;margin-bottom:20px;">
                    <p style="font-size:12px;font-weight:600;color:#6b7280;margin:0 0 4px;">Supplier Notes</p>
                    <p style="font-size:13px;color:#374151;margin:0;white-space:pre-wrap;">${esc(supplierNotes)}</p>
                  </div>`
                : ""
            }
            <a href="${rfqUrl}" style="display:inline-block;background:#059669;color:#ffffff;text-decoration:none;font-size:14px;font-weight:500;padding:11px 22px;border-radius:6px;">
              Review RFQ in Fixbooks
            </a>
          </div>
        `;

        const subject = `${isRevision ? "Revised Quotation Received" : "Quotation Received"}: ${rfq.rfqNumber} from ${supplierName}`;

        // Attach uploaded files to the confirmation email (capped at 8 MB total so email providers accept it)
        const MAX_EMAIL_ATTACHMENT_BYTES = 8 * 1024 * 1024;
        const resolvedEmailAttachments: Array<{ filename: string; content: Buffer }> = [];
        let emailAttBytes = 0;

        for (const att of emailAttachments) {
          if (emailAttBytes + att.content.length <= MAX_EMAIL_ATTACHMENT_BYTES) {
            resolvedEmailAttachments.push(att);
            emailAttBytes += att.content.length;
          }
        }

        if (preUploadedAttachments.length > 0) {
          for (const att of preUploadedAttachments) {
            if (att.size && emailAttBytes + att.size > MAX_EMAIL_ATTACHMENT_BYTES) {
              continue;
            }
            try {
              let buf: Buffer | null = null;
              if (att.key.startsWith("data:")) {
                const m = att.key.match(/^data:[^;]+;base64,(.*)$/);
                if (m) buf = Buffer.from(m[1], "base64");
              } else {
                const res = await getObjectBuffer(att.key);
                buf = res.buffer;
              }
              if (buf && emailAttBytes + buf.length <= MAX_EMAIL_ATTACHMENT_BYTES) {
                resolvedEmailAttachments.push({ filename: att.name, content: buf });
                emailAttBytes += buf.length;
              }
            } catch {
              // Skip if fetching attachment for email fails; file is still downloadable in Fixbooks
            }
          }
        }

        const attachments =
          resolvedEmailAttachments.length > 0 ? resolvedEmailAttachments : undefined;

        for (const to of recipientSet) {
          if (smtp && smtp.isVerified) {
            await sendEmail(smtp, { to, subject, html, attachments });
          } else {
            await sendPlatformEmail({
              to,
              subject,
              html,
              from: process.env.EMAIL_FROM || "Fixbooks <noreply@fixbooks.io>",
              replyTo: rfq.contact?.email || undefined,
              attachments,
            });
          }
        }
      }
    } catch (notifyErr) {
      console.error("[Public RFQ POST] Failed to send confirmation email:", notifyErr);
    }

    return NextResponse.json({
      success: true,
      rfq: {
        id: updated.id,
        rfqNumber: updated.rfqNumber,
        status: updated.status,
        currencyCode: updated.currencyCode,
        subtotal: updated.subtotal,
        deliveryFee: updated.deliveryFee,
        taxTotal: updated.taxTotal,
        total: updated.total,
        leadTime: updated.leadTime,
        quoteValidUntil: updated.quoteValidUntil,
        supplierQuoteRef: updated.supplierQuoteRef,
        supplierNotes: updated.supplierNotes,
        attachmentName: updated.attachmentName,
        attachments: finalAttachments.map((a) => ({
          id: a.id,
          name: a.name,
          contentType: a.contentType,
          size: a.size,
        })),
        specCheck: updated.specCheck ?? null,
        receivedAt: updated.receivedAt,
      },
    });
  } catch (err) {
    console.error("[Public RFQ POST] Error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to submit quotation" },
      { status: 500 }
    );
  }
}
