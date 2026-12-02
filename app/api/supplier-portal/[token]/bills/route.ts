import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { bill, payment } from "@/lib/db/schema";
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

    logSupplierPortalActivity(ctx.accessId, "view_supplier_bills", undefined, undefined, request);

    const [bills, payments] = await Promise.all([
      db.query.bill.findMany({
        where: and(
          eq(bill.organizationId, ctx.organizationId),
          eq(bill.contactId, ctx.contactId),
          ne(bill.status, "draft"),
          ne(bill.status, "void"),
          notDeleted(bill.deletedAt)
        ),
        with: {
          lines: {
            orderBy: (l, { asc }) => [asc(l.sortOrder)],
          },
        },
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

    return NextResponse.json({
      bills: bills.map((b) => ({
        id: b.id,
        billNumber: b.billNumber,
        issueDate: b.issueDate,
        dueDate: b.dueDate,
        status: b.status,
        reference: b.reference,
        currencyCode: b.currencyCode || ctx.organization.defaultCurrency || "GBP",
        subtotal: b.subtotal,
        taxTotal: b.taxTotal,
        total: b.total,
        amountPaid: b.amountPaid,
        amountDue: b.amountDue,
        paidAt: b.paidAt,
        lines: b.lines.map((l) => ({
          id: l.id,
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          amount: l.amount,
        })),
      })),
      payments: payments.map((p) => ({
        id: p.id,
        paymentNumber: p.paymentNumber,
        date: p.date,
        amount: p.amount,
        method: p.method,
        reference: p.reference,
        notes: p.notes,
        currencyCode: p.currencyCode || ctx.organization.defaultCurrency || "GBP",
      })),
    });
  } catch (err) {
    console.error("[Supplier Portal Bills] Error:", err);
    return NextResponse.json(
      { error: "Failed to load bills and payments" },
      { status: 500 }
    );
  }
}
