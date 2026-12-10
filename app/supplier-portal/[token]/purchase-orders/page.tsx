"use client";

import { useState, useEffect, useMemo } from "react";
import { useParams } from "next/navigation";
import {
  ShoppingCart,
  Download,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pencil,
  Check,
  X,
  Plus,
  Paperclip,
  Upload,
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
import { SpecCheckBanner } from "@/components/purchases/spec-check-banner";
import type { SpecCheckResult } from "@/lib/purchases/spec-verifier";

interface SupplierPo {
  id: string;
  poNumber: string;
  issueDate: string;
  deliveryDate: string | null;
  status: string;
  reference: string | null;
  supplierReference: string | null;
  attachments?: Array<{
    id: string;
    name: string;
    contentType?: string;
    size?: number;
    uploadedAt?: string;
    source?: "buyer" | "supplier" | "email";
  }>;
  specCheck?: SpecCheckResult | null;
  sourceRfq?: { id: string; rfqNumber: string } | null;
  notes: string | null;
  currencyCode: string;
  subtotal: number;
  taxTotal: number;
  total: number;
  lines: Array<{
    id: string;
    description: string;
    quantity: number;
    unitPrice: number;
    taxAmount: number;
    amount: number;
    quantityReceived: number;
  }>;
}

const poStatusClass: Record<string, string> = {
  sent: "border-blue-200 bg-blue-50 text-blue-700",
  partial: "border-amber-200 bg-amber-50 text-amber-700",
  received: "border-emerald-200 bg-emerald-50 text-emerald-700",
  closed: "border-gray-200 bg-gray-100 text-gray-700",
  void: "border-red-200 bg-red-50 text-red-700",
};

function getDisplayPoReference(
  reference: string | null,
  rfqNumber?: string | null
): string | null {
  const trimmed = reference?.trim();
  if (!trimmed) return null;
  if (!rfqNumber) return trimmed;
  const escaped = rfqNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = trimmed
    .replace(new RegExp(`^${escaped}(?:\\s*[·\\-:/|]\\s*|$)`, "i"), "")
    .trim();
  return stripped || null;
}

export default function SupplierPortalPurchaseOrdersPage() {
  const { token } = useParams<{ token: string }>();
  const [pos, setPos] = useState<SupplierPo[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<"all" | "sent" | "partial" | "received" | "closed">("all");
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sortOrder, setSortOrder] = useState<PortalSortOrder>("newest");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingRefPoId, setEditingRefPoId] = useState<string | null>(null);
  const [refDraft, setRefDraft] = useState("");
  const [savingRef, setSavingRef] = useState(false);
  const [refError, setRefError] = useState<string | null>(null);
  const [uploadingPoId, setUploadingPoId] = useState<string | null>(null);
  const [deletingAttachmentId, setDeletingAttachmentId] = useState<string | null>(null);
  const [attachmentErrorByPo, setAttachmentErrorByPo] = useState<Record<string, string>>({});

  async function handleUploadPoAttachments(poId: string, files: FileList | null) {
    if (!token || !files || files.length === 0) return;
    setUploadingPoId(poId);
    setAttachmentErrorByPo((prev) => ({ ...prev, [poId]: "" }));
    try {
      const formData = new FormData();
      for (const file of Array.from(files)) {
        formData.append("files", file);
      }
      const res = await fetch(
        `/api/supplier-portal/${token}/purchase-orders/${poId}/attachments`,
        {
          method: "POST",
          body: formData,
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to upload file");
      }
      setPos((prev) =>
        prev.map((p) =>
          p.id === poId
            ? {
                ...p,
                attachments: data.attachments || [],
                specCheck:
                  data.specCheck !== undefined ? data.specCheck : p.specCheck,
              }
            : p
        )
      );
    } catch (err) {
      setAttachmentErrorByPo((prev) => ({
        ...prev,
        [poId]: err instanceof Error ? err.message : "Failed to upload file",
      }));
    } finally {
      setUploadingPoId(null);
    }
  }

  async function handleDeletePoAttachment(poId: string, fileId: string) {
    if (!token) return;
    setDeletingAttachmentId(fileId);
    setAttachmentErrorByPo((prev) => ({ ...prev, [poId]: "" }));
    try {
      const res = await fetch(
        `/api/supplier-portal/${token}/purchase-orders/${poId}/attachments?fileId=${encodeURIComponent(fileId)}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to remove file");
      }
      setPos((prev) =>
        prev.map((p) =>
          p.id === poId
            ? {
                ...p,
                attachments: data.attachments || [],
                specCheck:
                  data.specCheck !== undefined ? data.specCheck : p.specCheck,
              }
            : p
        )
      );
    } catch (err) {
      setAttachmentErrorByPo((prev) => ({
        ...prev,
        [poId]: err instanceof Error ? err.message : "Failed to remove file",
      }));
    } finally {
      setDeletingAttachmentId(null);
    }
  }

  async function handleSaveSupplierRef(poId: string) {
    if (!token) return;
    setSavingRef(true);
    setRefError(null);
    try {
      const res = await fetch(
        `/api/supplier-portal/${token}/purchase-orders/${poId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            supplierReference: refDraft.trim() || null,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to save reference");
      }
      setPos((prev) =>
        prev.map((p) =>
          p.id === poId
            ? { ...p, supplierReference: data.purchaseOrder?.supplierReference ?? null }
            : p
        )
      );
      setEditingRefPoId(null);
    } catch (err) {
      setRefError(
        err instanceof Error ? err.message : "Failed to save reference"
      );
    } finally {
      setSavingRef(false);
    }
  }

  useEffect(() => {
    if (!token) return;
    fetch(`/api/supplier-portal/${token}/purchase-orders`)
      .then((r) => (r.ok ? r.json() : { purchaseOrders: [] }))
      .then((d) => setPos(d.purchaseOrders || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [token]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter, search, dateFrom, dateTo, sortOrder]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = pos.filter((p) => {
      if (statusFilter !== "all" && p.status !== statusFilter) return false;
      if (dateFrom && p.issueDate < dateFrom) return false;
      if (dateTo && p.issueDate > dateTo) return false;
      if (q) {
        const hay = [
          p.poNumber,
          p.reference,
          p.supplierReference,
          p.sourceRfq?.rfqNumber,
          p.notes,
          ...p.lines.map((l) => l.description),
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
  }, [pos, statusFilter, search, dateFrom, dateTo, sortOrder]);

  const paginated = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, page, pageSize]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-sm text-gray-500">
        <Loader2 className="size-4 animate-spin mr-2 text-emerald-600" />
        Loading purchase orders...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Purchase Orders</h2>
          <p className="text-xs text-gray-500">
            Review issued purchase orders, expected ready dates, and download PDF copies.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { key: "all", label: `All (${pos.length})` },
              { key: "sent", label: `Ordered (${pos.filter((p) => p.status === "sent").length})` },
              { key: "partial", label: `Partial (${pos.filter((p) => p.status === "partial").length})` },
              { key: "received", label: `Received (${pos.filter((p) => p.status === "received").length})` },
              { key: "closed", label: `Closed (${pos.filter((p) => p.status === "closed").length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border ${
                statusFilter === tab.key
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
        searchPlaceholder="Search PO #, order ref, RFQ #, or item..."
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
          <ShoppingCart className="size-10 text-gray-300 mx-auto mb-3" />
          <p className="text-sm font-medium text-gray-700">
            No purchase orders found
          </p>
          <p className="text-xs text-gray-500 mt-1">
            {pos.length > 0
              ? "Try adjusting your search or date filters."
              : "Issued purchase orders will appear here automatically."}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {paginated.map((po) => {
            const isExpanded = expandedId === po.id;
            const totalQty = Number(
              (po.lines.reduce((sum, l) => sum + (l.quantity || 0), 0) / 100).toFixed(2)
            );
            const displayRef = getDisplayPoReference(
              po.reference,
              po.sourceRfq?.rfqNumber
            );
            return (
              <div
                key={po.id}
                className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden"
              >
                <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-base text-gray-900">
                        {po.poNumber}
                      </span>
                      <Badge
                        variant="outline"
                        className={`capitalize text-xs ${
                          poStatusClass[po.status] ||
                          "border-gray-200 bg-gray-100 text-gray-700"
                        }`}
                      >
                        {po.status}
                      </Badge>
                      {po.sourceRfq && (
                        <Badge
                          variant="outline"
                          className="border-emerald-200 bg-emerald-50 text-emerald-700 font-mono text-xs"
                        >
                          From {po.sourceRfq.rfqNumber}
                        </Badge>
                      )}
                      {displayRef && (
                        <span className="text-xs text-gray-500">
                          Ref: {displayRef}
                        </span>
                      )}
                    </div>

                    {/* Supplier Reference (editable while PO is open) */}
                    {(() => {
                      const canEditRef = po.status === "sent" || po.status === "partial";
                      const isEditing = editingRefPoId === po.id;
                      if (isEditing) {
                        return (
                          <div className="pt-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <input
                                type="text"
                                value={refDraft}
                                onChange={(e) => setRefDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    handleSaveSupplierRef(po.id);
                                  } else if (e.key === "Escape") {
                                    setEditingRefPoId(null);
                                    setRefError(null);
                                  }
                                }}
                                placeholder="Enter your order / factory ref..."
                                maxLength={120}
                                autoFocus
                                className="h-7 w-52 sm:w-64 rounded-md border border-gray-300 dark:border-gray-300 bg-white dark:bg-white px-2.5 text-xs text-gray-900 dark:text-gray-900 placeholder:text-gray-400 focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                              />
                              <button
                                type="button"
                                disabled={savingRef}
                                onClick={() => handleSaveSupplierRef(po.id)}
                                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium disabled:opacity-50"
                              >
                                {savingRef ? (
                                  <Loader2 className="size-3 animate-spin" />
                                ) : (
                                  <Check className="size-3" />
                                )}
                                Save
                              </button>
                              <button
                                type="button"
                                disabled={savingRef}
                                onClick={() => {
                                  setEditingRefPoId(null);
                                  setRefError(null);
                                }}
                                className="inline-flex items-center h-7 px-2 rounded-md border border-gray-300 bg-white hover:bg-gray-50 text-gray-600 text-xs"
                              >
                                <X className="size-3" />
                              </button>
                            </div>
                            {refError && (
                              <p className="text-[11px] text-red-600">{refError}</p>
                            )}
                          </div>
                        );
                      }

                      if (po.supplierReference) {
                        return (
                          <div className="flex items-center gap-1.5 pt-0.5">
                            <span className="inline-flex items-center rounded-md border border-gray-200 bg-gray-50 px-2 py-0.5 text-[11px] font-medium text-gray-700">
                              Your Ref:{" "}
                              <span className="ml-1 font-mono text-gray-900">
                                {po.supplierReference}
                              </span>
                            </span>
                            {canEditRef && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingRefPoId(po.id);
                                  setRefDraft(po.supplierReference || "");
                                  setRefError(null);
                                }}
                                className="inline-flex items-center gap-1 text-[11px] text-gray-500 hover:text-emerald-700"
                                title="Edit your reference"
                              >
                                <Pencil className="size-3" />
                                Edit
                              </button>
                            )}
                          </div>
                        );
                      }

                      if (canEditRef) {
                        return (
                          <div className="pt-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingRefPoId(po.id);
                                setRefDraft("");
                                setRefError(null);
                              }}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 hover:text-emerald-800"
                            >
                              <Plus className="size-3" />
                              Add Your Order Ref
                            </button>
                          </div>
                        );
                      }

                      return null;
                    })()}

                    {/* Supplier Order PDF / Attachments */}
                    {(() => {
                      const canUpload = po.status === "sent" || po.status === "partial";
                      const attachments = po.attachments || [];
                      const isUploading = uploadingPoId === po.id;
                      const attError = attachmentErrorByPo[po.id];
                      if (!canUpload && attachments.length === 0) return null;

                      return (
                        <div className="pt-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {attachments.map((att) => (
                              <span
                                key={att.id}
                                className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/70 px-2 py-0.5 text-[11px] font-medium text-emerald-800 max-w-[240px]"
                              >
                                <a
                                  href={`/api/supplier-portal/${token}/purchase-orders/${po.id}/attachments?fileId=${encodeURIComponent(att.id)}`}
                                  download={att.name}
                                  title={`Download ${att.name}`}
                                  className="inline-flex items-center gap-1 hover:underline truncate"
                                >
                                  <Paperclip className="size-3 shrink-0" />
                                  <span className="truncate">{att.name}</span>
                                </a>
                                {canUpload && att.source === "supplier" && (
                                  <button
                                    type="button"
                                    disabled={deletingAttachmentId === att.id}
                                    onClick={() => handleDeletePoAttachment(po.id, att.id)}
                                    title="Remove attachment"
                                    className="ml-0.5 text-emerald-700/70 hover:text-red-600 disabled:opacity-50"
                                  >
                                    {deletingAttachmentId === att.id ? (
                                      <Loader2 className="size-3 animate-spin" />
                                    ) : (
                                      <X className="size-3" />
                                    )}
                                  </button>
                                )}
                              </span>
                            ))}
                            {canUpload && (
                              <label
                                className={`inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 hover:text-emerald-800 cursor-pointer ${
                                  isUploading ? "opacity-60 pointer-events-none" : ""
                                }`}
                              >
                                {isUploading ? (
                                  <Loader2 className="size-3 animate-spin" />
                                ) : (
                                  <Upload className="size-3" />
                                )}
                                {isUploading
                                  ? "Uploading..."
                                  : attachments.length > 0
                                  ? "Add PDF"
                                  : "Upload Order PDF"}
                                <input
                                  type="file"
                                  multiple
                                  accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.docx,.doc,.csv"
                                  className="hidden"
                                  disabled={isUploading}
                                  onChange={(e) => {
                                    handleUploadPoAttachments(po.id, e.target.files);
                                    e.target.value = "";
                                  }}
                                />
                              </label>
                            )}
                          </div>
                          {attError && (
                            <p className="text-[11px] text-red-600">{attError}</p>
                          )}
                          {(po.specCheck || isUploading) && (
                            <div className="pt-1 max-w-2xl">
                              <SpecCheckBanner
                                forceLight
                                compact
                                specCheck={po.specCheck}
                                checking={isUploading}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    <p className="text-xs text-gray-500">
                      Issued {formatDate(po.issueDate)}
                      {po.deliveryDate
                        ? ` · Expected Ready ${formatDate(po.deliveryDate)}`
                        : ""}
                      {" · "}
                      {totalQty}{" "}
                      {totalQty === 1 ? "item" : "items"}
                    </p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono font-semibold text-base text-gray-900">
                      {formatMoney(po.total, po.currencyCode)}
                    </span>

                    <Button
                      variant="outline"
                      size="sm"
                      asChild
                      className="bg-white dark:bg-white text-gray-700 dark:text-gray-700 border-gray-300 dark:border-gray-300 hover:bg-gray-50 dark:hover:bg-gray-100 hover:text-gray-900 dark:hover:text-gray-900"
                    >
                      <a
                        href={`/api/supplier-portal/${token}/purchase-orders/${po.id}/pdf`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <Download className="mr-1.5 size-3.5" />
                        PDF
                      </a>
                    </Button>

                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setExpandedId(isExpanded ? null : po.id)}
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
                          {po.lines.map((l) => (
                            <tr key={l.id}>
                              <td className="px-3 py-2.5 font-medium text-gray-900">
                                {l.description}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-gray-700">
                                {l.quantity / 100}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-gray-700">
                                {formatMoney(l.unitPrice, po.currencyCode)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-medium text-gray-900">
                                {formatMoney(l.amount, po.currencyCode)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex justify-end">
                      <div className="w-full sm:w-64 rounded-lg border border-gray-200 bg-white p-3 text-xs space-y-1">
                        <div className="flex justify-between text-gray-600">
                          <span>Subtotal</span>
                          <span className="font-mono">
                            {formatMoney(po.subtotal, po.currencyCode)}
                          </span>
                        </div>
                        {po.taxTotal > 0 && (
                          <div className="flex justify-between text-gray-600">
                            <span>Tax</span>
                            <span className="font-mono">
                              {formatMoney(po.taxTotal, po.currencyCode)}
                            </span>
                          </div>
                        )}
                        <div className="flex justify-between pt-1.5 border-t border-gray-200 font-semibold text-gray-900 text-sm">
                          <span>Total</span>
                          <span className="font-mono">
                            {formatMoney(po.total, po.currencyCode)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {po.notes && (
                      <div className="rounded-lg border border-gray-200 bg-white p-3 text-xs text-gray-700 whitespace-pre-wrap">
                        <span className="font-semibold text-gray-900 block mb-0.5">
                          Order Notes
                        </span>
                        {po.notes}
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
