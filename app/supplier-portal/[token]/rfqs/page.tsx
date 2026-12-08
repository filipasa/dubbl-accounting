"use client";

import { useState, useEffect, useMemo } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import {
  FileQuestion,
  Download,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  Loader2,
  Paperclip,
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

interface SupplierRfq {
  id: string;
  rfqNumber: string;
  issueDate: string;
  responseDeadline: string | null;
  status: string;
  reference: string | null;
  notes: string | null;
  currencyCode: string;
  subtotal: number;
  deliveryFee: number;
  taxTotal: number;
  total: number;
  leadTime: string | null;
  quoteValidUntil: string | null;
  supplierQuoteRef: string | null;
  supplierNotes: string | null;
  attachmentName: string | null;
  attachments?: Array<{ id: string; name: string; size?: number }>;
  receivedAt: string | null;
  responseToken: string | null;
  convertedPo?: { id: string; poNumber: string } | null;
  lines: Array<{
    id: string;
    description: string;
    shortDescription: string | null;
    quantity: number;
    unitPrice: number;
    amount: number;
  }>;
}

const statusConfig: Record<string, { label: string; className: string }> = {
  sent: {
    label: "Awaiting Quote",
    className: "border-blue-200 bg-blue-50 text-blue-700",
  },
  received: {
    label: "Quote Submitted",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
  converted: {
    label: "Converted to PO",
    className: "border-purple-200 bg-purple-50 text-purple-700",
  },
  cancelled: {
    label: "Cancelled",
    className: "border-red-200 bg-red-50 text-red-700",
  },
};

export default function SupplierPortalRfqsPage() {
  const { token } = useParams<{ token: string }>();
  const [rfqs, setRfqs] = useState<SupplierRfq[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"all" | "sent" | "received" | "converted">("all");
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sortOrder, setSortOrder] = useState<PortalSortOrder>("newest");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/supplier-portal/${token}/rfqs`)
      .then((r) => (r.ok ? r.json() : { rfqs: [] }))
      .then((d) => setRfqs(d.rfqs || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [token]);

  useEffect(() => {
    setPage(1);
  }, [filter, search, dateFrom, dateTo, sortOrder]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rfqs.filter((r) => {
      if (filter !== "all" && r.status !== filter) return false;
      if (dateFrom && r.issueDate < dateFrom) return false;
      if (dateTo && r.issueDate > dateTo) return false;
      if (q) {
        const hay = [
          r.rfqNumber,
          r.reference,
          r.supplierQuoteRef,
          r.convertedPo?.poNumber,
          ...r.lines.map((l) => l.description),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortOrder === "oldest") return a.issueDate.localeCompare(b.issueDate);
      if (sortOrder === "highest") return b.total - a.total;
      if (sortOrder === "lowest") return a.total - b.total;
      return b.issueDate.localeCompare(a.issueDate);
    });
  }, [rfqs, filter, search, dateFrom, dateTo, sortOrder]);

  const paginated = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, page, pageSize]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-sm text-gray-500">
        <Loader2 className="size-4 animate-spin mr-2 text-emerald-600" />
        Loading RFQs...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Requests for Quotation
          </h2>
          <p className="text-xs text-gray-500">
            View requested items, download RFQ PDFs, and submit your pricing.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { key: "all", label: `All (${rfqs.length})` },
              {
                key: "sent",
                label: `Awaiting Quote (${rfqs.filter((r) => r.status === "sent").length})`,
              },
              {
                key: "received",
                label: `Submitted (${rfqs.filter((r) => r.status === "received").length})`,
              },
              {
                key: "converted",
                label: `Converted (${rfqs.filter((r) => r.status === "converted").length})`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilter(tab.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border ${
                filter === tab.key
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
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search RFQ #, ref, PO #, or item..."
        dateFrom={dateFrom}
        onDateFromChange={setDateFrom}
        dateTo={dateTo}
        onDateToChange={setDateTo}
        sortOrder={sortOrder}
        onSortOrderChange={setSortOrder}
        onClear={() => {
          setSearch("");
          setDateFrom("");
          setDateTo("");
          setSortOrder("newest");
        }}
      />

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-gray-200 bg-white p-12 text-center shadow-sm">
          <FileQuestion className="size-10 text-gray-300 mx-auto mb-3" />
          <p className="text-sm font-medium text-gray-700">No RFQs found</p>
          <p className="text-xs text-gray-500 mt-1">
            {rfqs.length > 0
              ? "Try adjusting your search or date filters."
              : "When the buyer sends you a Request for Quotation, it will appear here."}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {paginated.map((rfq) => {
            const isExpanded = expandedId === rfq.id;
            const totalQty = Number(
              (rfq.lines.reduce((sum, l) => sum + (l.quantity || 0), 0) / 100).toFixed(2)
            );
            const cfg = statusConfig[rfq.status] || {
              label: rfq.status,
              className: "border-gray-200 bg-gray-100 text-gray-700",
            };

            return (
              <div
                key={rfq.id}
                className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden"
              >
                <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-base text-gray-900">
                        {rfq.rfqNumber}
                      </span>
                      <Badge variant="outline" className={`text-xs ${cfg.className}`}>
                        {rfq.status === "sent" && rfq.receivedAt
                          ? "Reopened for Revision"
                          : rfq.status === "converted" && rfq.convertedPo
                          ? `Converted → ${rfq.convertedPo.poNumber}`
                          : cfg.label}
                      </Badge>
                      {rfq.reference && (
                        <span className="text-xs text-gray-500">
                          Ref: {rfq.reference}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-gray-500">
                      Issued {formatDate(rfq.issueDate)}
                      {rfq.responseDeadline
                        ? ` · Response due ${formatDate(rfq.responseDeadline)}`
                        : ""}
                      {" · "}
                      {totalQty}{" "}
                      {totalQty === 1 ? "item" : "items"}
                      {rfq.total > 0 && (
                        <>
                          {" · Quoted "}
                          <span className="font-mono font-semibold text-gray-800">
                            {formatMoney(rfq.total, rfq.currencyCode)}
                          </span>
                        </>
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Button
                      variant="outline"
                      size="sm"
                      asChild
                      className="bg-white dark:bg-white text-gray-700 dark:text-gray-700 border-gray-300 dark:border-gray-300 hover:bg-gray-50 dark:hover:bg-gray-100 hover:text-gray-900 dark:hover:text-gray-900"
                    >
                      <a
                        href={`/api/supplier-portal/${token}/rfqs/${rfq.id}/pdf`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <Download className="mr-1.5 size-3.5" />
                        PDF
                      </a>
                    </Button>

                    {rfq.responseToken && rfq.status === "sent" && (
                      <Button
                        size="sm"
                        asChild
                        className="bg-emerald-600 hover:bg-emerald-700 text-white"
                      >
                        <Link href={`/rfq/${rfq.responseToken}`}>
                          {rfq.receivedAt ? "Revise Quotation" : "Submit Quotation"}
                          <ExternalLink className="ml-1.5 size-3.5" />
                        </Link>
                      </Button>
                    )}

                    {rfq.responseToken && rfq.status === "received" && (
                      <Button
                        variant="outline"
                        size="sm"
                        asChild
                        className="bg-white dark:bg-white text-emerald-700 dark:text-emerald-700 border-emerald-300 dark:border-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-50 hover:text-emerald-800 dark:hover:text-emerald-800"
                      >
                        <Link href={`/rfq/${rfq.responseToken}`}>
                          View Submitted Quote
                          <ExternalLink className="ml-1.5 size-3.5" />
                        </Link>
                      </Button>
                    )}

                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setExpandedId(isExpanded ? null : rfq.id)
                      }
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
                  <div className="border-t border-gray-200 bg-gray-50/70 px-4 sm:px-5 py-4 space-y-4">
                    <div className="rounded-lg border border-gray-200 bg-white overflow-hidden">
                      <table className="w-full text-sm">
                        <thead className="bg-gray-50 border-b border-gray-200 text-xs text-gray-500">
                          <tr>
                            <th className="text-left px-3 py-2 font-medium">
                              Product / Service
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
                          {rfq.lines.map((l) => (
                            <tr key={l.id}>
                              <td className="px-3 py-2.5">
                                <p className="font-medium text-gray-900">
                                  {l.description}
                                </p>
                                {l.shortDescription && (
                                  <p className="text-xs text-gray-500 mt-0.5 whitespace-pre-wrap">
                                    {l.shortDescription}
                                  </p>
                                )}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-gray-700">
                                {l.quantity / 100}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-gray-700">
                                {l.unitPrice > 0
                                  ? formatMoney(l.unitPrice, rfq.currencyCode)
                                  : "—"}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-medium text-gray-900">
                                {l.amount > 0
                                  ? formatMoney(l.amount, rfq.currencyCode)
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {(rfq.leadTime ||
                      rfq.deliveryFee > 0 ||
                      rfq.supplierQuoteRef ||
                      rfq.attachmentName ||
                      (rfq.attachments && rfq.attachments.length > 0) ||
                      rfq.supplierNotes) && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-white rounded-lg border border-gray-200 p-3.5">
                        {rfq.leadTime && (
                          <div>
                            <span className="text-gray-500 block">Lead Time</span>
                            <span className="font-medium text-gray-900">
                              {rfq.leadTime}
                            </span>
                          </div>
                        )}
                        {rfq.deliveryFee > 0 && (
                          <div>
                            <span className="text-gray-500 block">Delivery Fee</span>
                            <span className="font-mono font-medium text-gray-900">
                              {formatMoney(rfq.deliveryFee, rfq.currencyCode)}
                            </span>
                          </div>
                        )}
                        {rfq.supplierQuoteRef && (
                          <div>
                            <span className="text-gray-500 block">Your Ref</span>
                            <span className="font-medium text-gray-900">
                              {rfq.supplierQuoteRef}
                            </span>
                          </div>
                        )}
                        {((rfq.attachments && rfq.attachments.length > 0) || rfq.attachmentName) && (
                          <div>
                            <span className="text-gray-500 block">
                              {rfq.attachments && rfq.attachments.length > 1 ? "Attachments" : "Attachment"}
                            </span>
                            <div className="space-y-1 mt-0.5">
                              {(rfq.attachments && rfq.attachments.length > 0
                                ? rfq.attachments
                                : [{ id: "legacy-0", name: rfq.attachmentName || "" }]
                              ).map((att) => (
                                <a
                                  key={att.id}
                                  href={`/api/supplier-portal/${token}/rfqs/${rfq.id}/attachment?fileId=${encodeURIComponent(att.id)}`}
                                  download={att.name}
                                  title={`Download ${att.name}`}
                                  className="font-medium text-emerald-700 hover:text-emerald-800 hover:underline flex items-center gap-1 truncate max-w-full"
                                >
                                  <Paperclip className="size-3 shrink-0" />
                                  <span className="truncate">{att.name}</span>
                                  <Download className="size-3 shrink-0 opacity-70" />
                                </a>
                              ))}
                            </div>
                          </div>
                        )}
                        {rfq.supplierNotes && (
                          <div className="col-span-2 sm:col-span-4 pt-2 border-t border-gray-100">
                            <span className="text-gray-500 block mb-0.5">
                              Your Notes
                            </span>
                            <p className="text-gray-700 whitespace-pre-wrap">
                              {rfq.supplierNotes}
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <PortalPagination
            page={page}
            pageSize={pageSize}
            totalItems={filtered.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      )}
    </div>
  );
}
