import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  requestForQuotation,
  purchaseOrder,
  bill,
  payment,
} from "@/lib/db/schema";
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

    const isBrowserNavigation =
      request.headers.get("sec-fetch-mode") === "navigate" ||
      request.headers.get("sec-fetch-dest") === "document" ||
      (request.headers.get("accept")?.includes("text/html") &&
        !request.headers.get("accept")?.includes("application/json"));

    if (isBrowserNavigation) {
      return NextResponse.redirect(
        new URL(`/supplier-portal/${token}`, request.url),
        307
      );
    }

    const resolved = await resolveSupplierPortalToken(token);
    if (!resolved.ok) return resolved.response;
    const { ctx } = resolved;

    logSupplierPortalActivity(ctx.accessId, "view_supplier_overview", undefined, undefined, request);

    const [rfqs, pos, bills, payments] = await Promise.all([
      db.query.requestForQuotation.findMany({
        where: and(
          eq(requestForQuotation.organizationId, ctx.organizationId),
          eq(requestForQuotation.contactId, ctx.contactId),
          ne(requestForQuotation.status, "draft"),
          notDeleted(requestForQuotation.deletedAt)
        ),
        orderBy: [desc(requestForQuotation.issueDate), desc(requestForQuotation.createdAt)],
      }),
      db.query.purchaseOrder.findMany({
        where: and(
          eq(purchaseOrder.organizationId, ctx.organizationId),
          eq(purchaseOrder.contactId, ctx.contactId),
          ne(purchaseOrder.status, "draft"),
          notDeleted(purchaseOrder.deletedAt)
        ),
        orderBy: [desc(purchaseOrder.issueDate), desc(purchaseOrder.createdAt)],
      }),
      db.query.bill.findMany({
        where: and(
          eq(bill.organizationId, ctx.organizationId),
          eq(bill.contactId, ctx.contactId),
          ne(bill.status, "draft"),
          ne(bill.status, "void"),
          notDeleted(bill.deletedAt)
        ),
        orderBy: [desc(bill.issueDate), desc(bill.createdAt)],
      }),
      db.query.payment.findMany({
        where: and(
          eq(payment.organizationId, ctx.organizationId),
          eq(payment.contactId, ctx.contactId),
          eq(payment.type, "made"),
          notDeleted(payment.deletedAt)
        ),
        orderBy: [desc(payment.date), desc(payment.createdAt)],
      }),
    ]);

    const openRfqs = rfqs.filter((r) => r.status === "sent");
    const submittedRfqs = rfqs.filter(
      (r) => r.status === "received" || r.status === "converted"
    );
    const activePos = pos.filter(
      (p) => p.status === "sent" || p.status === "partial"
    );
    const unpaidBills = bills.filter(
      (b) =>
        b.status === "received" ||
        b.status === "partial" ||
        b.status === "overdue"
    );
    const outstandingBillsAmount = unpaidBills.reduce(
      (sum, b) => sum + (b.amountDue || 0),
      0
    );
    const totalPaidAmount = payments.reduce((sum, p) => sum + (p.amount || 0), 0);
    const defaultCurrency =
      ctx.contact.currencyCode || ctx.organization.defaultCurrency || "GBP";

    return NextResponse.json({
      contact: {
        id: ctx.contact.id,
        name: ctx.contact.name,
        email: ctx.contact.email,
        currencyCode: defaultCurrency,
      },
      organization: {
        name: ctx.organization.name,
        logoUrl: ctx.organization.logo,
        email: ctx.organization.contactEmail,
        defaultCurrency: ctx.organization.defaultCurrency || "GBP",
      },
      summary: {
        openRfqsCount: openRfqs.length,
        submittedRfqsCount: submittedRfqs.length,
        totalRfqsCount: rfqs.length,
        activePosCount: activePos.length,
        totalPosCount: pos.length,
        unpaidBillsCount: unpaidBills.length,
        outstandingBillsAmount,
        totalPaidAmount,
        currencyCode: defaultCurrency,
      },
      openRfqs: openRfqs.slice(0, 5).map((r) => ({
        id: r.id,
        rfqNumber: r.rfqNumber,
        issueDate: r.issueDate,
        responseDeadline: r.responseDeadline,
        status: r.status,
        responseToken: r.responseToken,
        receivedAt: r.receivedAt,
      })),
      recentPos: pos.slice(0, 5).map((p) => ({
        id: p.id,
        poNumber: p.poNumber,
        issueDate: p.issueDate,
        deliveryDate: p.deliveryDate,
        status: p.status,
        total: p.total,
        currencyCode: p.currencyCode,
      })),
      recentBills: bills.slice(0, 5).map((b) => ({
        id: b.id,
        billNumber: b.billNumber,
        issueDate: b.issueDate,
        dueDate: b.dueDate,
        status: b.status,
        total: b.total,
        amountDue: b.amountDue,
        currencyCode: b.currencyCode,
      })),
    });
  } catch (err) {
    console.error("[Supplier Portal Overview] Error:", err);
    return NextResponse.json(
      { error: "Failed to load supplier portal" },
      { status: 500 }
    );
  }
}
