"use client";

import { useState, useEffect, useMemo } from "react";
import { useParams } from "next/navigation";
import {
  Receipt,
  CreditCard,
  ChevronDown,
  ChevronUp,
  Loader2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  PortalFilterBar,
  PortalPagination,
  type PortalSortOrder,
} from "@/components/supplier-portal/portal-list-controls";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/date";

interface SupplierBill {
  id: string;
  billNumber: string;
  issueDate: string;
  dueDate: string;
  status: string;
  reference: string | null;
  currencyCode: string;
  subtotal: number;
  taxTotal: number;
  total: number;
  amountPaid: number;
  amountDue: number;
  paidAt: string | null;
  lines: Array<{
    id: string;
    description: string;
    quantity: number;
    unitPrice: number;
    amount: number;
  }>;
}

interface SupplierPayment {
  id: string;
  paymentNumber: string;
  date: string;
  amount: number;
  method: string;
  reference: string | null;
  notes: string | null;
  currencyCode: string;
}

const billStatusClass: Record<string, string> = {
  received: "border-blue-200 bg-blue-50 text-blue-700",
  pending_approval: "border-amber-200 bg-amber-50 text-amber-700",
  partial: "border-amber-200 bg-amber-50 text-amber-700",
  paid: "border-emerald-200 bg-emerald-50 text-emerald-700",
  overdue: "border-red-200 bg-red-50 text-red-700",
};

const methodLabels: Record<string, string> = {
  bank_transfer: "Bank Transfer",
  cash: "Cash",
  check: "Check",
  card: "Card",
  other: "Other",
};

export default function SupplierPortalBillsPage() {
  const { token } = useParams<{ token: string }>();
  const [bills, setBills] = useState<SupplierBill[]>([]);
  const [payments, setPayments] = useState<SupplierPayment[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Bills filters & pagination
  const [billStatusFilter, setBillStatusFilter] = useState<"all" | "unpaid" | "paid" | "overdue">("all");
  const [billSearch, setBillSearch] = useState("");
  const [billDateFrom, setBillDateFrom] = useState("");
  const [billDateTo, setBillDateTo] = useState("");
  const [billSort, setBillSort] = useState<PortalSortOrder>("newest");
  const [billPage, setBillPage] = useState(1);
  const [billPageSize, setBillPageSize] = useState(10);

  // Payments filters & pagination
  const [paySearch, setPaySearch] = useState("");
  const [payDateFrom, setPayDateFrom] = useState("");
  const [payDateTo, setPayDateTo] = useState("");
  const [paySort, setPaySort] = useState<PortalSortOrder>("newest");
  const [payPage, setPayPage] = useState(1);
  const [payPageSize, setPayPageSize] = useState(10);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/supplier-portal/${token}/bills`)
      .then((r) => (r.ok ? r.json() : { bills: [], payments: [] }))
      .then((d) => {
        setBills(d.bills || []);
        setPayments(d.payments || []);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [token]);

  useEffect(() => {
    setBillPage(1);
  }, [billStatusFilter, billSearch, billDateFrom, billDateTo, billSort]);

  useEffect(() => {
    setPayPage(1);
  }, [paySearch, payDateFrom, payDateTo, paySort]);

  const filteredBills = useMemo(() => {
    const q = billSearch.trim().toLowerCase();
    const list = bills.filter((b) => {
      if (billStatusFilter === "paid" && b.status !== "paid") return false;
      if (billStatusFilter === "overdue" && b.status !== "overdue") return false;
      if (
        billStatusFilter === "unpaid" &&
        b.status !== "received" &&
        b.status !== "partial" &&
        b.status !== "overdue" &&
        b.status !== "pending_approval"
      ) {
        return false;
      }
      if (billDateFrom && b.issueDate < billDateFrom) return false;
      if (billDateTo && b.issueDate > billDateTo) return false;
      if (q) {
        const hay = [
          b.billNumber,
          b.reference,
          ...b.lines.map((l) => l.description),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (billSort === "oldest") return a.issueDate.localeCompare(b.issueDate);
      if (billSort === "highest") return b.total - a.total;
      if (billSort === "lowest") return a.total - b.total;
      return b.issueDate.localeCompare(a.issueDate);
    });
  }, [bills, billStatusFilter, billSearch, billDateFrom, billDateTo, billSort]);

  const paginatedBills = useMemo(() => {
    const start = (billPage - 1) * billPageSize;
    return filteredBills.slice(start, start + billPageSize);
  }, [filteredBills, billPage, billPageSize]);

  const filteredPayments = useMemo(() => {
    const q = paySearch.trim().toLowerCase();
    const list = payments.filter((p) => {
      if (payDateFrom && p.date < payDateFrom) return false;
      if (payDateTo && p.date > payDateTo) return false;
      if (q) {
        const hay = [
          p.paymentNumber,
          p.reference,
          p.notes,
          methodLabels[p.method] || p.method,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (paySort === "oldest") return a.date.localeCompare(b.date);
      if (paySort === "highest") return b.amount - a.amount;
      if (paySort === "lowest") return a.amount - b.amount;
      return b.date.localeCompare(a.date);
    });
  }, [payments, paySearch, payDateFrom, payDateTo, paySort]);

  const paginatedPayments = useMemo(() => {
    const start = (payPage - 1) * payPageSize;
    return filteredPayments.slice(start, start + payPageSize);
  }, [filteredPayments, payPage, payPageSize]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-sm text-gray-500">
        <Loader2 className="size-4 animate-spin mr-2 text-emerald-600" />
        Loading bills and payments...
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Bills Section */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Bills</h2>
            <p className="text-xs text-gray-500">
              Track bills recorded on your account and their current payment status.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { key: "all", label: `All (${bills.length})` },
                {
                  key: "unpaid",
                  label: `Unpaid (${bills.filter((b) => b.status !== "paid").length})`,
                },
                {
                  key: "paid",
                  label: `Paid (${bills.filter((b) => b.status === "paid").length})`,
                },
                {
                  key: "overdue",
                  label: `Overdue (${bills.filter((b) => b.status === "overdue").length})`,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setBillStatusFilter(tab.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border ${
                  billStatusFilter === tab.key
                    ? "bg-emerald-600 text-white border-emerald-600"
                    : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <PortalFilterBar
          search={billSearch}
          onSearchChange={setBillSearch}
          searchPlaceholder="Search bill #, ref, or item..."
          dateFrom={billDateFrom}
          onDateFromChange={setBillDateFrom}
          dateTo={billDateTo}
          onDateToChange={setBillDateTo}
          sortOrder={billSort}
          onSortOrderChange={setBillSort}
          onClear={() => {
            setBillSearch("");
            setBillDateFrom("");
            setBillDateTo("");
            setBillSort("newest");
          }}
        />

        {filteredBills.length === 0 ? (
          <div className="rounded-xl border border-gray-200 bg-white p-10 text-center shadow-sm">
            <Receipt className="size-9 text-gray-300 mx-auto mb-2.5" />
            <p className="text-sm font-medium text-gray-700">
              {bills.length > 0 ? "No bills match your filters" : "No bills recorded yet"}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {paginatedBills.map((b) => {
              const isExpanded = expandedId === b.id;
              return (
                <div
                  key={b.id}
                  className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden"
                >
                  <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-base text-gray-900">
                          {b.billNumber}
                        </span>
                        <Badge
                          variant="outline"
                          className={`capitalize text-xs ${
                            billStatusClass[b.status] ||
                            "border-gray-200 bg-gray-100 text-gray-700"
                          }`}
                        >
                          {b.status.replace("_", " ")}
                        </Badge>
                        {b.reference && (
                          <span className="text-xs text-gray-500">
                            Ref: {b.reference}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-gray-500">
                        Issued {formatDate(b.issueDate)} · Due{" "}
                        {formatDate(b.dueDate)}
                      </p>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <div className="text-right">
                        <p className="font-mono font-semibold text-base text-gray-900">
                          {formatMoney(b.total, b.currencyCode)}
                        </p>
                        {b.amountDue > 0 ? (
                          <p className="text-xs text-amber-700 font-mono">
                            Due: {formatMoney(b.amountDue, b.currencyCode)}
                          </p>
                        ) : (
                          <p className="text-xs text-emerald-700">Paid in full</p>
                        )}
                      </div>

                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setExpandedId(isExpanded ? null : b.id)}
                        className="bg-transparent dark:bg-transparent text-gray-500 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-100 hover:text-gray-900 dark:hover:text-gray-900"
                      >
                        {isExpanded ? (
                          <ChevronUp className="size-4" />
                        ) : (
                          <ChevronDown className="size-4" />
                        )}
                      </Button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="border-t border-gray-200 bg-gray-50/70 px-4 sm:px-5 py-4 space-y-3">
                      <div className="rounded-lg border border-gray-200 bg-white overflow-hidden">
                        <table className="w-full text-sm">
                          <thead className="bg-gray-50 border-b border-gray-200 text-xs text-gray-500">
                            <tr>
                              <th className="text-left px-3 py-2 font-medium">
                                Description
                              </th>
                              <th className="text-right px-3 py-2 font-medium">
                                Qty
                              </th>
                              <th className="text-right px-3 py-2 font-medium">
                                Unit Price
                              </th>
                              <th className="text-right px-3 py-2 font-medium">
                                Amount
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {b.lines.map((l) => (
                              <tr key={l.id}>
                                <td className="px-3 py-2.5 font-medium text-gray-900">
                                  {l.description}
                                </td>
                                <td className="px-3 py-2.5 text-right font-mono text-gray-700">
                                  {l.quantity / 100}
                                </td>
                                <td className="px-3 py-2.5 text-right font-mono text-gray-700">
                                  {formatMoney(l.unitPrice, b.currencyCode)}
                                </td>
                                <td className="px-3 py-2.5 text-right font-mono font-medium text-gray-900">
                                  {formatMoney(l.amount, b.currencyCode)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="flex justify-end">
                        <div className="w-full sm:w-64 rounded-lg border border-gray-200 bg-white p-3 text-xs space-y-1">
                          <div className="flex justify-between text-gray-600">
                            <span>Total</span>
                            <span className="font-mono font-medium text-gray-900">
                              {formatMoney(b.total, b.currencyCode)}
                            </span>
                          </div>
                          <div className="flex justify-between text-emerald-700">
                            <span>Paid</span>
                            <span className="font-mono">
                              {formatMoney(b.amountPaid, b.currencyCode)}
                            </span>
                          </div>
                          <div className="flex justify-between pt-1.5 border-t border-gray-200 font-semibold text-gray-900 text-sm">
                            <span>Balance Due</span>
                            <span className="font-mono">
                              {formatMoney(b.amountDue, b.currencyCode)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            <PortalPagination
              page={billPage}
              pageSize={billPageSize}
              totalItems={filteredBills.length}
              onPageChange={setBillPage}
              onPageSizeChange={setBillPageSize}
            />
          </div>
        )}
      </section>

      {/* Payments History Section */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Payment History</h2>
          <p className="text-xs text-gray-500">
            Payments issued to your account.
          </p>
        </div>

        <PortalFilterBar
          search={paySearch}
          onSearchChange={setPaySearch}
          searchPlaceholder="Search payment #, reference, or method..."
          dateFrom={payDateFrom}
          onDateFromChange={setPayDateFrom}
          dateTo={payDateTo}
          onDateToChange={setPayDateTo}
          sortOrder={paySort}
          onSortOrderChange={setPaySort}
          onClear={() => {
            setPaySearch("");
            setPayDateFrom("");
            setPayDateTo("");
            setPaySort("newest");
          }}
        />

        {filteredPayments.length === 0 ? (
          <div className="rounded-xl border border-gray-200 bg-white p-10 text-center shadow-sm">
            <CreditCard className="size-9 text-gray-300 mx-auto mb-2.5" />
            <p className="text-sm font-medium text-gray-700">
              {payments.length > 0 ? "No payments match your filters" : "No payments recorded yet"}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 border-b border-gray-200 text-xs text-gray-500">
                    <tr>
                      <th className="text-left px-4 py-3 font-medium">Payment #</th>
                      <th className="text-left px-4 py-3 font-medium">Date</th>
                      <th className="text-left px-4 py-3 font-medium">Method</th>
                      <th className="text-left px-4 py-3 font-medium">Reference</th>
                      <th className="text-right px-4 py-3 font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {paginatedPayments.map((p) => (
                      <tr key={p.id}>
                        <td className="px-4 py-3 font-mono font-medium text-gray-900">
                          {p.paymentNumber}
                        </td>
                        <td className="px-4 py-3 text-gray-600">
                          {formatDate(p.date)}
                        </td>
                        <td className="px-4 py-3 text-gray-600">
                          {methodLabels[p.method] || p.method}
                        </td>
                        <td className="px-4 py-3 text-gray-500">
                          {p.reference || "—"}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold text-emerald-700">
                          {formatMoney(p.amount, p.currencyCode)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <PortalPagination
              page={payPage}
              pageSize={payPageSize}
              totalItems={filteredPayments.length}
              onPageChange={setPayPage}
              onPageSizeChange={setPayPageSize}
            />
          </div>
        )}
      </section>
    </div>
  );
}
