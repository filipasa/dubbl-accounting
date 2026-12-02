import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  requestForQuotation,
  requestForQuotationLine,
  organization,
} from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import { decimalToMinorUnits } from "@/lib/money";
import { uploadObject } from "@/lib/s3";
import { z } from "zod";

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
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
        lines: { orderBy: (l, { asc }) => [asc(l.sortOrder)] },
      },
    });

    if (!rfq) {
      return NextResponse.json(
        { error: "Request for quotation not found" },
        { status: 404 }
      );
    }

    if (rfq.status === "converted" || rfq.status === "cancelled") {
      return NextResponse.json(
        {
          error:
            rfq.status === "converted"
              ? "This RFQ has already been accepted and converted to a Purchase Order."
              : "This RFQ has been cancelled and is no longer accepting quotes.",
        },
        { status: 400 }
      );
    }

    const contentType = request.headers.get("content-type") || "";
    let linesInput: Array<{ id: string; unitPrice: number }> = [];
    let currencyCode = rfq.currencyCode || "GBP";
    let leadTime: string | null = null;
    let deliveryFeeMajor = 0;
    let taxRatePercent = 0;
    let quoteValidUntil: string | null = null;
    let supplierQuoteRef: string | null = null;
    let supplierNotes: string | null = null;
    let uploadedFile: File | null = null;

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

      const maybeFile = formData.get("file");
      if (maybeFile && typeof maybeFile === "object" && "arrayBuffer" in maybeFile && maybeFile.size > 0) {
        uploadedFile = maybeFile as File;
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
    }

    const priceByLineId = new Map(linesInput.map((l) => [l.id, l.unitPrice]));

    // Validate & upload optional file
    let attachmentName = rfq.attachmentName;
    let attachmentKey = rfq.attachmentKey;
    let attachmentContentType = rfq.attachmentContentType;

    if (uploadedFile) {
      if (uploadedFile.size > MAX_FILE_BYTES) {
        return NextResponse.json(
          { error: "File must be 10 MB or smaller" },
          { status: 400 }
        );
      }
      const mime = uploadedFile.type || "application/octet-stream";
      if (mime !== "application/octet-stream" && !ALLOWED_MIME_TYPES.has(mime)) {
        return NextResponse.json(
          { error: "Unsupported file type. Please upload PDF, image, Word, Excel, or CSV." },
          { status: 400 }
        );
      }

      const fileBuf = Buffer.from(await uploadedFile.arrayBuffer());
      const safeName = uploadedFile.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
      const s3Key = `rfqs/${rfq.organizationId}/${rfq.id}/${Date.now()}-${safeName}`;

      if (process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY && process.env.S3_BUCKET) {
        await uploadObject(s3Key, fileBuf, mime);
        attachmentKey = s3Key;
      } else {
        attachmentKey = `data:${mime};base64,${fileBuf.toString("base64")}`;
      }
      attachmentName = uploadedFile.name;
      attachmentContentType = mime;
    }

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
        updatedAt: new Date(),
      })
      .where(eq(requestForQuotation.id, rfq.id))
      .returning();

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
