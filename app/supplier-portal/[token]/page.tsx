"use client";

import { useState, useEffect } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import {
  FileQuestion,
  ShoppingCart,
  Receipt,
  CheckCircle2,
  ArrowRight,
  ExternalLink,
  Loader2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/date";

interface OverviewData {
  contact: { id: string; name: string; email: string | null; currencyCode: string };
  organization: { name: string; logoUrl: string | null; email: string | null };
  summary: {
    openRfqsCount: number;
    submittedRfqsCount: number;
    totalRfqsCount: number;
    activePosCount: number;
    totalPosCount: number;
    unpaidBillsCount: number;
    outstandingBillsAmount: number;
    totalPaidAmount: number;
    currencyCode: string;
  };
  openRfqs: Array<{
    id: string;
    rfqNumber: string;
    issueDate: string;
    responseDeadline: string | null;
    status: string;
    responseToken: string | null;
    receivedAt: string | null;
  }>;
  recentPos: Array<{
    id: string;
    poNumber: string;
    issueDate: string;
    deliveryDate: string | null;
    status: string;
    total: number;
    currencyCode: string;
  }>;
  recentBills: Array<{
    id: string;
    billNumber: string;
    issueDate: string;
    dueDate: string;
    status: string;
    total: number;
    amountDue: number;
    currencyCode: string;
  }>;
}

export default function SupplierPortalOverviewPage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/supplier-portal/${token}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [token]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-sm text-gray-500">
        <Loader2 className="size-4 animate-spin mr-2 text-emerald-600" />
        Loading overview...
      </div>
    );
  }

  if (!data) return null;

  const { summary, openRfqs, recentPos, recentBills } = data;
  const currency = summary.currencyCode || "GBP";
  const basePath = `/supplier-portal/${token}`;

  return (
    <div className="space-y-6">
      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Link
          href={`${basePath}/rfqs`}
          className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm hover:border-emerald-300 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-gray-500">Open RFQs</span>
            <FileQuestion className="size-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-gray-900">
            {summary.openRfqsCount}
          </p>
          <p className="mt-1 text-xs text-gray-500">
            {summary.openRfqsCount > 0
              ? "Awaiting your quotation"
              : `${summary.submittedRfqsCount} submitted`}
          </p>
        </Link>

        <Link
          href={`${basePath}/purchase-orders`}
          className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm hover:border-emerald-300 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-gray-500">
              Active Purchase Orders
            </span>
            <ShoppingCart className="size-4 text-blue-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-gray-900">
            {summary.activePosCount}
          </p>
          <p className="mt-1 text-xs text-gray-500">
            {summary.totalPosCount} total orders
          </p>
        </Link>

        <Link
          href={`${basePath}/bills`}
          className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm hover:border-emerald-300 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-gray-500">
              Outstanding Bills
            </span>
            <Receipt className="size-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-bold font-mono text-gray-900">
            {formatMoney(summary.outstandingBillsAmount, currency)}
          </p>
          <p className="mt-1 text-xs text-gray-500">
            {summary.unpaidBillsCount} unpaid{" "}
            {summary.unpaidBillsCount === 1 ? "bill" : "bills"}
          </p>
        </Link>

        <Link
          href={`${basePath}/bills`}
          className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm hover:border-emerald-300 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-gray-500">Total Paid</span>
            <CheckCircle2 className="size-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-bold font-mono text-gray-900">
            {formatMoney(summary.totalPaidAmount, currency)}
          </p>
          <p className="mt-1 text-xs text-gray-500">Payments received</p>
        </Link>
      </div>

      {/* Action Needed: Open RFQs */}
      {openRfqs.length > 0 && (
        <div className="rounded-xl border border-emerald-200 bg-white shadow-sm overflow-hidden">
          <div className="border-b border-emerald-100 bg-emerald-50/60 px-5 py-3.5 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-gray-900">
                Action Needed — Open Requests for Quotation
              </h2>
              <p className="text-xs text-gray-600">
                Submit your pricing and lead time directly online.
              </p>
            </div>
            <Link
              href={`${basePath}/rfqs`}
              className="text-xs font-medium text-emerald-700 hover:text-emerald-800 flex items-center gap-1"
            >
              View all <ArrowRight className="size-3.5" />
            </Link>
          </div>
          <div className="divide-y divide-gray-200">
            {openRfqs.map((rfq) => (
              <div
                key={rfq.id}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-sm text-gray-900">
                      {rfq.rfqNumber}
                    </span>
                    <Badge
                      variant="outline"
                      className="border-blue-200 bg-blue-50 text-blue-700 text-xs"
                    >
                      {rfq.receivedAt ? "Reopened for Revision" : "Awaiting Quote"}
                    </Badge>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Issued {formatDate(rfq.issueDate)}
                    {rfq.responseDeadline
                      ? ` · Due by ${formatDate(rfq.responseDeadline)}`
                      : ""}
                  </p>
                </div>
                {rfq.responseToken ? (
                  <Button
                    size="sm"
                    asChild
                    className="bg-emerald-600 hover:bg-emerald-700 text-white shrink-0"
                  >
                    <Link href={`/rfq/${rfq.responseToken}`}>
                      {rfq.receivedAt ? "Revise Quotation" : "Submit Quotation"}
                      <ExternalLink className="ml-1.5 size-3.5" />
                    </Link>
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    asChild
                    className="bg-white dark:bg-white text-gray-700 dark:text-gray-700 border-gray-300 dark:border-gray-300 hover:bg-gray-50 dark:hover:bg-gray-100 hover:text-gray-900 dark:hover:text-gray-900"
                  >
                    <Link href={`${basePath}/rfqs`}>View RFQ</Link>
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Recent POs & Bills side-by-side */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
          <div className="border-b border-gray-200 px-5 py-3.5 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-gray-900">
              Recent Purchase Orders
            </h2>
            <Link
              href={`${basePath}/purchase-orders`}
              className="text-xs font-medium text-emerald-700 hover:text-emerald-800 flex items-center gap-1"
            >
              View all <ArrowRight className="size-3.5" />
            </Link>
          </div>
          {recentPos.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-gray-400">
              No purchase orders yet.
            </p>
          ) : (
            <div className="divide-y divide-gray-200">
              {recentPos.map((po) => (
                <div
                  key={po.id}
                  className="px-5 py-3 flex items-center justify-between gap-3 text-sm"
                >
                  <div>
                    <p className="font-mono font-medium text-gray-900">
                      {po.poNumber}
                    </p>
                    <p className="text-xs text-gray-500">
                      {formatDate(po.issueDate)}
                      {po.deliveryDate
                        ? ` · Expected Ready ${formatDate(po.deliveryDate)}`
                        : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="font-mono font-semibold text-gray-900">
                      {formatMoney(po.total, po.currencyCode)}
                    </p>
                    <Badge
                      variant="outline"
                      className="capitalize text-[11px] border-gray-200 text-gray-600"
                    >
                      {po.status}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
          <div className="border-b border-gray-200 px-5 py-3.5 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-gray-900">Recent Bills</h2>
            <Link
              href={`${basePath}/bills`}
              className="text-xs font-medium text-emerald-700 hover:text-emerald-800 flex items-center gap-1"
            >
              View all <ArrowRight className="size-3.5" />
            </Link>
          </div>
          {recentBills.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-gray-400">
              No bills recorded yet.
            </p>
          ) : (
            <div className="divide-y divide-gray-200">
              {recentBills.map((b) => (
                <div
                  key={b.id}
                  className="px-5 py-3 flex items-center justify-between gap-3 text-sm"
                >
                  <div>
                    <p className="font-mono font-medium text-gray-900">
                      {b.billNumber}
                    </p>
                    <p className="text-xs text-gray-500">
                      Due {formatDate(b.dueDate)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="font-mono font-semibold text-gray-900">
                      {formatMoney(b.total, b.currencyCode)}
                    </p>
                    <Badge
                      variant="outline"
                      className={
                        b.status === "paid"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700 text-[11px] capitalize"
                          : b.status === "overdue"
                          ? "border-red-200 bg-red-50 text-red-700 text-[11px] capitalize"
                          : "border-amber-200 bg-amber-50 text-amber-700 text-[11px] capitalize"
                      }
                    >
                      {b.status.replace("_", " ")}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
