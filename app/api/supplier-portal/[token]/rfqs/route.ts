import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { db } from "@/lib/db";
import { requestForQuotation } from "@/lib/db/schema";
import { eq, and, ne, desc } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import {
  resolveSupplierPortalToken,
  logSupplierPortalActivity,
} from "@/lib/portal/supplier-auth";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;
    const resolved = await resolveSupplierPortalToken(token);
    if (!resolved.ok) return resolved.response;
    const { ctx } = resolved;

    logSupplierPortalActivity(ctx.accessId, "view_supplier_rfqs", undefined, undefined, request);

    const rfqs = await db.query.requestForQuotation.findMany({
      where: and(
        eq(requestForQuotation.organizationId, ctx.organizationId),
        eq(requestForQuotation.contactId, ctx.contactId),
        ne(requestForQuotation.status, "draft"),
        notDeleted(requestForQuotation.deletedAt)
      ),
      with: {
        convertedPo: { columns: { id: true, poNumber: true, status: true } },
        lines: {
          orderBy: (l, { asc }) => [asc(l.sortOrder)],
        },
      },
      orderBy: [desc(requestForQuotation.issueDate), desc(requestForQuotation.createdAt)],
    });

    // Ensure every active RFQ has a responseToken so the supplier can click "Submit Quotation"
    const enriched = await Promise.all(
      rfqs.map(async (r) => {
        let responseToken = r.responseToken;
        if (!responseToken && (r.status === "sent" || r.status === "received")) {
          responseToken = randomBytes(24).toString("hex");
          await db
            .update(requestForQuotation)
            .set({ responseToken })
            .where(eq(requestForQuotation.id, r.id));
        }
        return {
          id: r.id,
          rfqNumber: r.rfqNumber,
          issueDate: r.issueDate,
          responseDeadline: r.responseDeadline,
          status: r.status,
          reference: r.reference,
          notes: r.notes,
          currencyCode: r.currencyCode || ctx.organization.defaultCurrency || "GBP",
          subtotal: r.subtotal,
          deliveryFee: r.deliveryFee,
          taxTotal: r.taxTotal,
          total: r.total,
          leadTime: r.leadTime,
          quoteValidUntil: r.quoteValidUntil,
          supplierQuoteRef: r.supplierQuoteRef,
          supplierNotes: r.supplierNotes,
          attachmentName: r.attachmentName,
          attachments:
            Array.isArray(r.attachments) && r.attachments.length > 0
              ? r.attachments.map((a) => ({ id: a.id, name: a.name, size: a.size }))
              : r.attachmentName
              ? [{ id: "legacy-0", name: r.attachmentName }]
              : [],
          receivedAt: r.receivedAt,
          responseToken,
          convertedPo: r.convertedPo
            ? { id: r.convertedPo.id, poNumber: r.convertedPo.poNumber }
            : null,
          lines: r.lines.map((l) => ({
            id: l.id,
            description: l.description,
            shortDescription: l.shortDescription,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            amount: l.amount,
          })),
        };
      })
    );

    return NextResponse.json({ rfqs: enriched });
  } catch (err) {
    console.error("[Supplier Portal RFQs] Error:", err);
    return NextResponse.json(
      { error: "Failed to load RFQs" },
      { status: 500 }
    );
  }
}
