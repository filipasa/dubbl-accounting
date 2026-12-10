"use client";

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useParams } from "next/navigation";
import {
  CheckCircle2,
  Upload,
  FileText,
  X,
  Loader2,
  AlertCircle,
  Send,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { getCurrencySymbol } from "@/lib/currency/iso4217";
import { SpecCheckBanner } from "@/components/purchases/spec-check-banner";
import type { SpecCheckResult } from "@/lib/purchases/spec-verifier";

interface PublicRfqLine {
  id: string;
  description: string;
  shortDescription?: string | null;
  quantity: number;
  unitPrice: number;
  amount: number;
  taxAmount: number;
}

interface PublicRfqData {
  rfq: {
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
    attachments?: Array<{ id: string; name: string; contentType?: string; size?: number }>;
    specCheck?: SpecCheckResult | null;
    receivedAt: string | null;
    contact: { id: string; name: string; email: string | null } | null;
    lines: PublicRfqLine[];
  };
  organization: {
    name: string;
    logoUrl: string | null;
    email: string | null;
  };
}

export default function PublicRfqResponsePage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<PublicRfqData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitProgress, setSubmitProgress] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Form state
  const [unitPrices, setUnitPrices] = useState<Record<string, string>>({});
  const [currencyCode, setCurrencyCode] = useState("GBP");
  const [leadTime, setLeadTime] = useState("");
  const [deliveryFee, setDeliveryFee] = useState("");
  const [taxRatePercent, setTaxRatePercent] = useState("");
  const [quoteValidUntil, setQuoteValidUntil] = useState("");
  const [supplierQuoteRef, setSupplierQuoteRef] = useState("");
  const [supplierNotes, setSupplierNotes] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [keptAttachments, setKeptAttachments] = useState<
    Array<{ id: string; name: string; contentType?: string; size?: number }>
  >([]);
  const [specCheck, setSpecCheck] = useState<SpecCheckResult | null>(null);
  const [checkingSpec, setCheckingSpec] = useState(false);
  const [specAcknowledged, setSpecAcknowledged] = useState(false);
  const [attachmentsDirty, setAttachmentsDirty] = useState(false);
  const specAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/rfq/${token}`)
      .then(async (r) => {
        if (!r.ok) {
          const d = await r.json().catch(() => ({}));
          throw new Error(d.error || "Request for quotation not found");
        }
        return r.json();
      })
      .then((res: PublicRfqData) => {
        setData(res);
        setCurrencyCode(res.rfq.currencyCode || "GBP");
        setLeadTime(res.rfq.leadTime || "");
        setDeliveryFee(
          res.rfq.deliveryFee > 0 ? (res.rfq.deliveryFee / 100).toFixed(2) : ""
        );
        setQuoteValidUntil(res.rfq.quoteValidUntil || "");
        setSupplierQuoteRef(res.rfq.supplierQuoteRef || "");
        setSupplierNotes(res.rfq.supplierNotes || "");
        if (Array.isArray(res.rfq.attachments) && res.rfq.attachments.length > 0) {
          setKeptAttachments(res.rfq.attachments);
        } else if (res.rfq.attachmentName) {
          setKeptAttachments([{ id: "legacy-0", name: res.rfq.attachmentName }]);
        } else {
          setKeptAttachments([]);
        }
        setSpecCheck(res.rfq.specCheck ?? null);
        setSpecAcknowledged(Boolean(res.rfq.specCheck?.acknowledgedBySupplier));
        setAttachmentsDirty(false);

        const initialPrices: Record<string, string> = {};
        for (const l of res.rfq.lines) {
          initialPrices[l.id] =
            l.unitPrice > 0 ? (l.unitPrice / 100).toFixed(2) : "";
        }
        setUnitPrices(initialPrices);

        if (res.rfq.subtotal > 0 && res.rfq.taxTotal > 0) {
          const taxableBase = res.rfq.subtotal + (res.rfq.deliveryFee || 0);
          if (taxableBase > 0) {
            const pct = Math.round((res.rfq.taxTotal / taxableBase) * 100);
            if (pct > 0) setTaxRatePercent(String(pct));
          }
        }
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to load RFQ");
      })
      .finally(() => setLoading(false));
  }, [token]);

  const currencySymbol = getCurrencySymbol(currencyCode);

  const summary = useMemo(() => {
    if (!data) return { subtotal: 0, delivery: 0, tax: 0, total: 0 };
    const subtotalMajor = data.rfq.lines.reduce((sum, l) => {
      const price = parseFloat(unitPrices[l.id] || "0") || 0;
      const qty = l.quantity / 100;
      return sum + qty * price;
    }, 0);
    const deliveryMajor = Math.max(0, parseFloat(deliveryFee || "0") || 0);
    const taxPct = Math.max(0, Math.min(100, parseFloat(taxRatePercent || "0") || 0));
    const taxMajor = ((subtotalMajor + deliveryMajor) * taxPct) / 100;
    const totalMajor = subtotalMajor + deliveryMajor + taxMajor;
    return {
      subtotal: Math.round(subtotalMajor * 100),
      delivery: Math.round(deliveryMajor * 100),
      tax: Math.round(taxMajor * 100),
      total: Math.round(totalMajor * 100),
    };
  }, [data, unitPrices, deliveryFee, taxRatePercent]);

  const isCheckable = (name: string, contentType?: string) => {
    const mime = (contentType || "").toLowerCase();
    if (
      mime === "application/pdf" ||
      mime === "image/png" ||
      mime === "image/jpeg" ||
      mime === "image/webp"
    ) {
      return true;
    }
    return /\.(pdf|png|jpe?g|webp)$/i.test(name);
  };

  const runSpecCheck = useCallback(
    async (
      currentFiles: File[],
      currentKept: Array<{ id: string; name: string; contentType?: string; size?: number }>
    ) => {
      if (!token) return;
      const checkableNew = currentFiles.filter((f) => isCheckable(f.name, f.type));
      const checkableKept = currentKept.filter((a) =>
        isCheckable(a.name, a.contentType)
      );

      if (checkableNew.length === 0 && checkableKept.length === 0) {
        specAbortRef.current?.abort();
        setSpecCheck(null);
        setSpecAcknowledged(false);
        setCheckingSpec(false);
        return;
      }

      // Respect Vercel's 4.5 MB single-request limit for direct verify-pdf calls
      const MAX_VERIFY_BODY = 4 * 1024 * 1024;
      let totalBytes = 0;
      const filesToSend: File[] = [];
      for (const f of checkableNew) {
        if (totalBytes + f.size <= MAX_VERIFY_BODY) {
          filesToSend.push(f);
          totalBytes += f.size;
        }
      }

      if (filesToSend.length === 0 && checkableKept.length === 0) {
        setSpecCheck({
          status: "error",
          checkedAt: new Date().toISOString(),
          checkedFiles: checkableNew.map((f) => f.name),
          summary:
            "Attached PDF exceeds 4 MB for instant preview verification — please review specifications manually before submitting.",
          discrepancies: [],
          missingFromPdf: [],
          matchedHighlights: [],
        });
        setCheckingSpec(false);
        return;
      }

      specAbortRef.current?.abort();
      const controller = new AbortController();
      specAbortRef.current = controller;

      setCheckingSpec(true);
      setSpecAcknowledged(false);
      try {
        const fd = new FormData();
        if (checkableKept.length > 0) {
          fd.append(
            "keepAttachmentIds",
            JSON.stringify(checkableKept.map((a) => a.id))
          );
        }
        for (const f of filesToSend) {
          fd.append("files", f);
        }
        const res = await fetch(`/api/rfq/${token}/verify-pdf`, {
          method: "POST",
          body: fd,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const json = await res.json().catch(() => ({}));
        setSpecCheck(json.specCheck ?? null);
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        setSpecCheck({
          status: "error",
          checkedAt: new Date().toISOString(),
          checkedFiles: filesToSend.map((f) => f.name),
          summary:
            "Automatic specification check was temporarily unavailable. You can still submit your quotation.",
          discrepancies: [],
          missingFromPdf: [],
          matchedHighlights: [],
        });
      } finally {
        if (!controller.signal.aborted) {
          setCheckingSpec(false);
        }
      }
    },
    [token]
  );

  useEffect(() => {
    if (!attachmentsDirty || !data) return;
    if (
      data.rfq.status === "received" ||
      data.rfq.status === "converted" ||
      data.rfq.status === "cancelled"
    ) {
      return;
    }
    const timer = setTimeout(() => {
      runSpecCheck(files, keptAttachments);
    }, 350);
    return () => clearTimeout(timer);
  }, [attachmentsDirty, files, keptAttachments, data, runSpecCheck]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!data) return;
    setSubmitError(null);

    if (checkingSpec) {
      setSubmitError("Please wait a moment while we finish checking your attached PDF against the RFQ specifications.");
      return;
    }
    if (specCheck?.status === "warning" && !specAcknowledged) {
      setSubmitError(
        "Please review the specification discrepancy warning(s) above and tick the confirmation box before submitting."
      );
      return;
    }

    const hasAnyPrice = data.rfq.lines.some(
      (l) => (parseFloat(unitPrices[l.id] || "0") || 0) > 0
    );
    if (!hasAnyPrice && files.length === 0 && keptAttachments.length === 0) {
      setSubmitError("Please enter at least one unit price or attach your quotation file(s).");
      return;
    }

    setSubmitting(true);
    setSubmitProgress(null);
    try {
      const VERCEL_SAFE_SINGLE_FILE_BYTES = 4 * 1024 * 1024; // 4 MB (under Vercel's 4.5 MB limit)
      const uploadedAttachments: Array<{
        id: string;
        name: string;
        key: string;
        contentType: string;
        size?: number;
      }> = [];

      // Upload each file individually so multi-file submissions never exceed Vercel's 4.5 MB request limit
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        setSubmitProgress(
          files.length > 1
            ? `Uploading file ${i + 1} of ${files.length}...`
            : "Uploading file..."
        );

        if (f.size > 10 * 1024 * 1024) {
          throw new Error(
            `"${f.name}" is ${(f.size / (1024 * 1024)).toFixed(1)} MB. Maximum file size is 10 MB.`
          );
        }

        if (f.size > VERCEL_SAFE_SINGLE_FILE_BYTES) {
          // Request presigned S3 URL for large files (> 4 MB)
          const presignRes = await fetch(`/api/rfq/${token}/upload`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "presign",
              name: f.name,
              contentType: f.type || "application/octet-stream",
              size: f.size,
            }),
          });
          const presignJson = await presignRes.json().catch(() => ({}));
          if (!presignRes.ok || !presignJson.uploadUrl || !presignJson.attachment) {
            throw new Error(
              presignJson.error ||
                `"${f.name}" is ${(f.size / (1024 * 1024)).toFixed(1)} MB. Please compress it under 4 MB and try again.`
            );
          }

          try {
            const putRes = await fetch(presignJson.uploadUrl, {
              method: "PUT",
              headers: {
                "Content-Type": f.type || "application/octet-stream",
              },
              body: f,
            });
            if (!putRes.ok) {
              throw new Error(`Upload failed (${putRes.status})`);
            }
            uploadedAttachments.push(presignJson.attachment);
          } catch {
            throw new Error(
              `"${f.name}" is ${(f.size / (1024 * 1024)).toFixed(1)} MB and could not be uploaded directly. Please compress it under 4 MB (or split into smaller files) and try again.`
            );
          }
        } else {
          const fileForm = new FormData();
          fileForm.append("file", f);
          const upRes = await fetch(`/api/rfq/${token}/upload`, {
            method: "POST",
            body: fileForm,
          });
          if (upRes.status === 413) {
            throw new Error(
              `"${f.name}" is too large for a single upload. Please compress it under 4 MB and try again.`
            );
          }
          const upJson = await upRes.json().catch(() => ({}));
          if (!upRes.ok || !upJson.attachment) {
            throw new Error(upJson.error || `Failed to upload "${f.name}"`);
          }
          uploadedAttachments.push(upJson.attachment);
        }
      }

      setSubmitProgress("Submitting quotation...");

      const res = await fetch(`/api/rfq/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lines: data.rfq.lines.map((l) => ({
            id: l.id,
            unitPrice: Math.max(0, parseFloat(unitPrices[l.id] || "0") || 0),
          })),
          currencyCode,
          leadTime: leadTime.trim() || null,
          deliveryFee: deliveryFee.trim() ? parseFloat(deliveryFee) || 0 : 0,
          taxRatePercent: taxRatePercent.trim() ? parseFloat(taxRatePercent) || 0 : 0,
          quoteValidUntil: quoteValidUntil.trim() || null,
          supplierQuoteRef: supplierQuoteRef.trim() || null,
          supplierNotes: supplierNotes.trim() || null,
          keepAttachmentIds: keptAttachments.map((a) => a.id),
          uploadedAttachments,
          specCheck: specCheck
            ? {
                ...specCheck,
                acknowledgedBySupplier:
                  specCheck.status === "warning" ? specAcknowledged : false,
              }
            : null,
        }),
      });

      const resJson = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(resJson.error || "Failed to submit quotation");
      }

      setSubmitted(true);
      setFiles([]);
      const updatedAttachments =
        resJson.rfq?.attachments ??
        (resJson.rfq?.attachmentName
          ? [{ id: "legacy-0", name: resJson.rfq.attachmentName }]
          : []);
      setKeptAttachments(updatedAttachments);
      setData((prev) =>
        prev
          ? {
              ...prev,
              rfq: {
                ...prev.rfq,
                status: "received",
                receivedAt: resJson.rfq?.receivedAt ?? new Date().toISOString(),
                currencyCode: resJson.rfq?.currencyCode || currencyCode,
                subtotal: resJson.rfq?.subtotal ?? summary.subtotal,
                deliveryFee: resJson.rfq?.deliveryFee ?? summary.delivery,
                taxTotal: resJson.rfq?.taxTotal ?? summary.tax,
                total: resJson.rfq?.total ?? summary.total,
                leadTime: resJson.rfq?.leadTime ?? (leadTime || null),
                quoteValidUntil: resJson.rfq?.quoteValidUntil ?? (quoteValidUntil || null),
                supplierQuoteRef: resJson.rfq?.supplierQuoteRef ?? (supplierQuoteRef || null),
                supplierNotes: resJson.rfq?.supplierNotes ?? (supplierNotes || null),
                attachmentName: resJson.rfq?.attachmentName ?? prev.rfq.attachmentName,
                attachments: updatedAttachments,
                lines: prev.rfq.lines.map((l) => {
                  const priceMajor = Math.max(0, parseFloat(unitPrices[l.id] || "0") || 0);
                  const qty = l.quantity / 100;
                  return {
                    ...l,
                    unitPrice: Math.round(priceMajor * 100),
                    amount: Math.round(qty * priceMajor * 100),
                  };
                }),
              },
            }
          : prev
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to submit quotation";
      setSubmitError(
        msg.toLowerCase().includes("failed to fetch")
          ? "Network error while uploading. If your file is larger than 4 MB, please compress it and try again."
          : msg
      );
    } finally {
      setSubmitting(false);
      setSubmitProgress(null);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
        <div className="flex items-center gap-2 text-sm text-gray-500">
          <Loader2 className="size-4 animate-spin" />
          Loading request for quotation...
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl border bg-white p-8 text-center shadow-sm space-y-3">
          <AlertCircle className="size-10 text-red-500 mx-auto" />
          <h1 className="text-lg font-semibold text-gray-900">
            Quotation Link Unavailable
          </h1>
          <p className="text-sm text-gray-500">
            {error || "This request for quotation link is invalid or has expired."}
          </p>
        </div>
      </div>
    );
  }

  const { rfq, organization } = data;
  const isClosed = rfq.status === "converted" || rfq.status === "cancelled";
  const isLockedSubmitted = submitted || rfq.status === "received";
  const isReopenedForRevision = rfq.status === "sent" && Boolean(rfq.receivedAt);

  const statusBadgeClass =
    rfq.status === "received"
      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
      : rfq.status === "sent"
      ? "border-blue-200 bg-blue-50 text-blue-700"
      : rfq.status === "converted"
      ? "border-purple-200 bg-purple-50 text-purple-700"
      : rfq.status === "cancelled"
      ? "border-red-200 bg-red-50 text-red-700"
      : "border-gray-200 bg-gray-100 text-gray-700";

  const lightInputClass =
    "bg-white dark:bg-white text-gray-900 dark:text-gray-900 border-gray-300 dark:border-gray-300 placeholder:text-gray-400 dark:placeholder:text-gray-400 focus-visible:border-emerald-500 focus-visible:ring-emerald-500/20";

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 [color-scheme:light] py-8 px-4 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        {/* Header Card */}
        <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-600">
                Request for Quotation
              </p>
              <h1 className="text-2xl font-bold text-gray-900">
                {rfq.rfqNumber}
              </h1>
              <p className="text-sm text-gray-500">
                From <span className="font-medium text-gray-800">{organization.name}</span>
                {rfq.contact?.name ? (
                  <>
                    {" · "}For <span className="font-medium text-gray-800">{rfq.contact.name}</span>
                  </>
                ) : null}
              </p>
            </div>
            {organization.logoUrl && (
              <img
                src={organization.logoUrl}
                alt={organization.name}
                className="h-10 max-w-[160px] object-contain self-start"
              />
            )}
          </div>

          <div className="mt-4 pt-4 border-t border-gray-200 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <p className="text-gray-500">Issue Date</p>
              <p className="font-medium text-gray-900 mt-0.5">
                {formatDate(rfq.issueDate)}
              </p>
            </div>
            {rfq.responseDeadline && (
              <div>
                <p className="text-gray-500">Response Deadline</p>
                <p className="font-medium text-gray-900 mt-0.5">
                  {formatDate(rfq.responseDeadline)}
                </p>
              </div>
            )}
            {rfq.reference && (
              <div>
                <p className="text-gray-500">Reference</p>
                <p className="font-medium text-gray-900 mt-0.5">{rfq.reference}</p>
              </div>
            )}
            <div>
              <p className="text-gray-500">Status</p>
              <div className="mt-0.5">
                <Badge variant="outline" className={`capitalize ${statusBadgeClass}`}>
                  {rfq.status === "received" ? "Quote Submitted" : rfq.status}
                </Badge>
              </div>
            </div>
          </div>

          {rfq.notes && (
            <div className="mt-4 rounded-lg bg-gray-50 border border-gray-200 p-3 text-xs text-gray-700 whitespace-pre-wrap">
              <span className="font-semibold text-gray-900 block mb-1">
                Buyer Notes &amp; Requirements
              </span>
              {rfq.notes}
            </div>
          )}
        </div>

        {/* Closed Banner */}
        {isClosed && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            {rfq.status === "converted"
              ? "This RFQ has already been accepted and converted into a Purchase Order. No further changes can be submitted."
              : "This RFQ has been cancelled and is no longer accepting quotes."}
          </div>
        )}

        {/* Reopened for Revision Banner */}
        {isReopenedForRevision && !isLockedSubmitted && !isClosed && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-800">
            This RFQ has been reopened for revision by {organization.name}. Your previous quotation is pre-filled below — update any details and submit again.
          </div>
        )}

        {/* Locked / Submitted Read-Only Receipt */}
        {isLockedSubmitted ? (
          <div className="rounded-xl border border-emerald-200 bg-white p-6 sm:p-8 shadow-sm space-y-6">
            <div className="text-center space-y-2">
              <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <CheckCircle2 className="size-7" />
              </div>
              <h2 className="text-xl font-semibold text-gray-900">
                Quotation Submitted
              </h2>
              <p className="text-sm text-gray-500">
                Your pricing and details for{" "}
                <span className="font-medium text-gray-800">{rfq.rfqNumber}</span>{" "}
                have been received by {organization.name}
                {rfq.receivedAt ? ` on ${formatDate(rfq.receivedAt)}` : ""}.
              </p>
            </div>

            {/* Submitted Line Items */}
            <div className="rounded-lg border border-gray-200 overflow-hidden">
              <div className="bg-gray-50 px-4 py-2.5 border-b border-gray-200 text-xs font-semibold uppercase tracking-wider text-gray-500">
                Submitted Pricing
              </div>
              <div className="divide-y divide-gray-200">
                {rfq.lines.map((line, idx) => (
                  <div
                    key={line.id}
                    className="px-4 py-3 flex items-start justify-between gap-4 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-gray-900">
                        {idx + 1}. {line.description}
                      </p>
                      {line.shortDescription && (
                        <p className="text-xs text-gray-500 mt-0.5 whitespace-pre-wrap">
                          {line.shortDescription}
                        </p>
                      )}
                      <p className="text-xs text-gray-500 mt-0.5">
                        Qty: {line.quantity / 100} × {formatMoney(line.unitPrice, currencyCode)}
                      </p>
                    </div>
                    <p className="font-mono font-medium text-gray-900 shrink-0">
                      {formatMoney(line.amount, currencyCode)}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* Totals & Metadata */}
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm space-y-1.5">
              <div className="flex justify-between text-gray-600">
                <span>Items Subtotal</span>
                <span className="font-mono">{formatMoney(rfq.subtotal, currencyCode)}</span>
              </div>
              {rfq.deliveryFee > 0 && (
                <div className="flex justify-between text-gray-600">
                  <span>Delivery / Shipping</span>
                  <span className="font-mono">{formatMoney(rfq.deliveryFee, currencyCode)}</span>
                </div>
              )}
              {rfq.taxTotal > 0 && (
                <div className="flex justify-between text-gray-600">
                  <span>VAT / Tax</span>
                  <span className="font-mono">{formatMoney(rfq.taxTotal, currencyCode)}</span>
                </div>
              )}
              <div className="flex justify-between pt-2 border-t border-gray-200 font-semibold text-gray-900">
                <span>Quoted Total</span>
                <span className="font-mono">{formatMoney(rfq.total, currencyCode)}</span>
              </div>

              {(rfq.leadTime || rfq.supplierQuoteRef || rfq.quoteValidUntil || rfq.attachmentName) && (
                <div className="pt-3 mt-2 border-t border-gray-200 space-y-1.5 text-xs">
                  {rfq.leadTime && (
                    <div className="flex justify-between">
                      <span className="text-gray-500">Lead Time</span>
                      <span className="font-medium text-gray-900">{rfq.leadTime}</span>
                    </div>
                  )}
                  {rfq.supplierQuoteRef && (
                    <div className="flex justify-between">
                      <span className="text-gray-500">Your Quote Ref</span>
                      <span className="font-medium text-gray-900">{rfq.supplierQuoteRef}</span>
                    </div>
                  )}
                  {rfq.quoteValidUntil && (
                    <div className="flex justify-between">
                      <span className="text-gray-500">Valid Until</span>
                      <span className="font-medium text-gray-900">
                        {formatDate(rfq.quoteValidUntil)}
                      </span>
                    </div>
                  )}
                  {((rfq.attachments && rfq.attachments.length > 0) || rfq.attachmentName) && (
                    <div className="flex justify-between items-start gap-4">
                      <span className="text-gray-500 shrink-0">
                        {rfq.attachments && rfq.attachments.length > 1 ? "Attachments" : "Attachment"}
                      </span>
                      <div className="text-right space-y-0.5 min-w-0">
                        {rfq.attachments && rfq.attachments.length > 0 ? (
                          rfq.attachments.map((a) => (
                            <p key={a.id} className="font-medium text-gray-900 truncate max-w-[260px]">
                              {a.name}
                            </p>
                          ))
                        ) : (
                          <p className="font-medium text-gray-900 truncate max-w-[260px]">
                            {rfq.attachmentName}
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {rfq.supplierNotes && (
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5 text-xs text-gray-700 whitespace-pre-wrap">
                <span className="font-semibold text-gray-900 block mb-1">Your Notes</span>
                {rfq.supplierNotes}
              </div>
            )}

            <p className="text-center text-xs text-gray-500">
              This quotation is locked. If you need to make a revision, please contact{" "}
              {organization.email ? (
                <a
                  href={`mailto:${organization.email}?subject=${encodeURIComponent(`Revision Request: ${rfq.rfqNumber}`)}`}
                  className="font-medium text-emerald-700 underline hover:text-emerald-800"
                >
                  {organization.name} ({organization.email})
                </a>
              ) : (
                <span className="font-medium text-gray-700">{organization.name}</span>
              )}
              .
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-6">
            {/* Requested Items Pricing */}
            <div className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
              <div className="border-b border-gray-200 px-6 py-4 flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-gray-900">
                    Requested Items
                  </h2>
                  <p className="text-xs text-gray-500">
                    Enter your unit price for each item below.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Label htmlFor="currency" className="text-xs font-medium text-gray-600">
                    Currency
                  </Label>
                  <select
                    id="currency"
                    value={currencyCode}
                    onChange={(e) => setCurrencyCode(e.target.value)}
                    disabled={isClosed}
                    className="h-8 rounded-md border border-gray-300 bg-white px-2.5 text-xs font-medium text-gray-900"
                  >
                    <option value="GBP">GBP (£)</option>
                    <option value="EUR">EUR (€)</option>
                    <option value="USD">USD ($)</option>
                  </select>
                </div>
              </div>

              <div className="divide-y divide-gray-200">
                {rfq.lines.map((line, idx) => {
                  const qty = line.quantity / 100;
                  const price = parseFloat(unitPrices[line.id] || "0") || 0;
                  const lineTotalMinor = Math.round(qty * price * 100);
                  return (
                    <div
                      key={line.id}
                      className="p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center gap-4"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-gray-900">
                          {idx + 1}. {line.description}
                        </p>
                        {line.shortDescription && (
                          <p className="text-xs text-gray-500 whitespace-pre-wrap mt-0.5">
                            {line.shortDescription}
                          </p>
                        )}
                        <p className="text-xs text-gray-500 mt-1">
                          Qty:{" "}
                          <span className="font-mono font-semibold text-gray-800">
                            {qty}
                          </span>
                        </p>
                      </div>

                      <div className="flex items-center gap-3 sm:shrink-0">
                        <div className="w-36">
                          <Label className="text-[11px] font-medium text-gray-600">
                            Unit Price ({currencySymbol})
                          </Label>
                          <Input
                            type="number"
                            min="0"
                            step="0.01"
                            placeholder="0.00"
                            disabled={isClosed}
                            value={unitPrices[line.id] || ""}
                            onChange={(e) =>
                              setUnitPrices((prev) => ({
                                ...prev,
                                [line.id]: e.target.value,
                              }))
                            }
                            className={`mt-1 h-9 text-right font-mono tabular-nums ${lightInputClass}`}
                          />
                        </div>
                        <div className="w-28 text-right">
                          <p className="text-[11px] font-medium text-gray-600">Line Total</p>
                          <p className="mt-2 text-sm font-mono font-semibold text-gray-900 tabular-nums">
                            {formatMoney(lineTotalMinor, currencyCode)}
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Lead Time, Delivery, Tax, Validity, Notes & File Upload */}
            <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm space-y-5 overflow-hidden">
              <h2 className="text-base font-semibold text-gray-900">
                Quotation Details
              </h2>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="leadTime" className="text-xs font-medium text-gray-700">
                    Estimated Lead Time
                  </Label>
                  <Input
                    id="leadTime"
                    disabled={isClosed}
                    value={leadTime}
                    onChange={(e) => setLeadTime(e.target.value)}
                    placeholder="e.g. 2–3 weeks or 15 working days"
                    className={lightInputClass}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="deliveryFee" className="text-xs font-medium text-gray-700">
                    Delivery / Shipping Fee ({currencySymbol}, optional)
                  </Label>
                  <Input
                    id="deliveryFee"
                    type="number"
                    min="0"
                    step="0.01"
                    disabled={isClosed}
                    value={deliveryFee}
                    onChange={(e) => setDeliveryFee(e.target.value)}
                    placeholder="0.00"
                    className={`font-mono tabular-nums ${lightInputClass}`}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="taxRate" className="text-xs font-medium text-gray-700">
                    VAT / Tax % (optional)
                  </Label>
                  <Input
                    id="taxRate"
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    disabled={isClosed}
                    value={taxRatePercent}
                    onChange={(e) => setTaxRatePercent(e.target.value)}
                    placeholder="e.g. 0 or 20"
                    className={`font-mono tabular-nums ${lightInputClass}`}
                  />
                </div>
                <div className="space-y-1.5 min-w-0">
                  <Label htmlFor="validUntil" className="text-xs font-medium text-gray-700">
                    Quote Valid Until (optional)
                  </Label>
                  <Input
                    id="validUntil"
                    type="date"
                    disabled={isClosed}
                    value={quoteValidUntil}
                    onChange={(e) => setQuoteValidUntil(e.target.value)}
                    className={`block w-full min-w-0 max-w-full h-9 appearance-none text-left ${lightInputClass}`}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="quoteRef" className="text-xs font-medium text-gray-700">
                    Your Quote Reference # (optional)
                  </Label>
                  <Input
                    id="quoteRef"
                    disabled={isClosed}
                    value={supplierQuoteRef}
                    onChange={(e) => setSupplierQuoteRef(e.target.value)}
                    placeholder="e.g. SQ-2026-0412"
                    className={lightInputClass}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="supplierNotes" className="text-xs font-medium text-gray-700">
                  Notes / Payment &amp; Delivery Terms (optional)
                </Label>
                <Textarea
                  id="supplierNotes"
                  rows={3}
                  disabled={isClosed}
                  value={supplierNotes}
                  onChange={(e) => setSupplierNotes(e.target.value)}
                  placeholder="Include payment terms, warranty, inclusions, or any clarifications..."
                  className={lightInputClass}
                />
              </div>

              {/* File Upload (Multiple Files) */}
              <div className="space-y-2">
                <Label className="text-xs font-medium text-gray-700">
                  Attach Formal Quotation / Spec Sheets (optional — up to 10 files, PDF/Image/Excel/Word, 10 MB each)
                </Label>

                {(keptAttachments.length > 0 || files.length > 0) && (
                  <div className="space-y-1.5">
                    {keptAttachments.map((att) => (
                      <div
                        key={att.id}
                        className="flex items-center justify-between rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="size-4 text-emerald-600 shrink-0" />
                          <span className="truncate font-medium text-gray-800">
                            {att.name}
                          </span>
                          <span className="text-[11px] text-gray-500 shrink-0">
                            (on file)
                          </span>
                        </div>
                        {!isClosed && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7 text-gray-500 hover:bg-gray-200 hover:text-red-600"
                            onClick={() => {
                              setAttachmentsDirty(true);
                              setKeptAttachments((prev) =>
                                prev.filter((item) => item.id !== att.id)
                              );
                            }}
                          >
                            <X className="size-4" />
                          </Button>
                        )}
                      </div>
                    ))}

                    {files.map((f, idx) => (
                      <div
                        key={`${f.name}-${f.size}-${idx}`}
                        className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-sm"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="size-4 text-emerald-600 shrink-0" />
                          <span className="truncate font-medium text-gray-800">
                            {f.name}
                          </span>
                          <span className="text-xs text-gray-500 shrink-0">
                            ({(f.size / 1024).toFixed(0)} KB)
                          </span>
                        </div>
                        {!isClosed && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7 text-gray-500 hover:bg-emerald-100 hover:text-red-600"
                            onClick={() => {
                              setAttachmentsDirty(true);
                              setFiles((prev) => prev.filter((_, i) => i !== idx));
                            }}
                          >
                            <X className="size-4" />
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {!isClosed && keptAttachments.length + files.length < 10 && (
                  <label className="flex flex-col items-center justify-center rounded-lg border border-dashed border-gray-300 bg-gray-50/60 px-4 py-5 text-center cursor-pointer hover:bg-gray-100/70 transition-colors">
                    <Upload className="size-5 text-gray-400 mb-1.5" />
                    <span className="text-xs font-medium text-gray-700">
                      {keptAttachments.length + files.length > 0
                        ? "Click to add more files (PDF, spec sheets, images, Excel, Word)"
                        : "Click to upload one or more quotation PDFs or spec sheets"}
                    </span>
                    <input
                      type="file"
                      multiple
                      className="hidden"
                      disabled={isClosed}
                      accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.docx,.doc,.csv"
                      onChange={(e) => {
                        const selected = Array.from(e.target.files || []);
                        if (selected.length === 0) return;
                        setAttachmentsDirty(true);
                        setFiles((prev) => {
                          const existingKeys = new Set(
                            prev.map((p) => `${p.name}:${p.size}`)
                          );
                          const merged = [...prev];
                          for (const f of selected) {
                            const key = `${f.name}:${f.size}`;
                            if (!existingKeys.has(key)) {
                              merged.push(f);
                              existingKeys.add(key);
                            }
                          }
                          return merged.slice(0, Math.max(0, 10 - keptAttachments.length));
                        });
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}

                <SpecCheckBanner
                  forceLight
                  specCheck={specCheck}
                  checking={checkingSpec}
                  requireAcknowledge={specCheck?.status === "warning" && !isClosed}
                  acknowledged={specAcknowledged}
                  onAcknowledgeChange={setSpecAcknowledged}
                  onRecheck={
                    !isClosed && (files.length > 0 || keptAttachments.length > 0)
                      ? () => runSpecCheck(files, keptAttachments)
                      : undefined
                  }
                />
              </div>

              {/* Totals Summary */}
              <div className="rounded-lg bg-gray-50 border border-gray-200 p-4 space-y-1.5">
                <div className="flex justify-between text-sm text-gray-600">
                  <span>Items Subtotal</span>
                  <span className="font-mono tabular-nums">
                    {formatMoney(summary.subtotal, currencyCode)}
                  </span>
                </div>
                {summary.delivery > 0 && (
                  <div className="flex justify-between text-sm text-gray-600">
                    <span>Delivery Fee</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(summary.delivery, currencyCode)}
                    </span>
                  </div>
                )}
                {summary.tax > 0 && (
                  <div className="flex justify-between text-sm text-gray-600">
                    <span>VAT / Tax ({taxRatePercent}%)</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(summary.tax, currencyCode)}
                    </span>
                  </div>
                )}
                <div className="h-px bg-gray-200 my-1" />
                <div className="flex justify-between text-base font-semibold text-gray-900">
                  <span>Total Quotation</span>
                  <span className="font-mono tabular-nums">
                    {formatMoney(summary.total, currencyCode)}
                  </span>
                </div>
              </div>

              {submitError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {submitError}
                </div>
              )}

              {!isClosed && (
                <Button
                  type="submit"
                  size="lg"
                  disabled={submitting}
                  className="w-full bg-emerald-600 hover:bg-emerald-700"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="mr-2 size-4 animate-spin" />
                      {submitProgress || "Submitting Quotation..."}
                    </>
                  ) : (
                    <>
                      <Send className="mr-2 size-4" />
                      Submit Quotation
                    </>
                  )}
                </Button>
              )}
            </div>
          </form>
        )}

        <p className="text-center text-xs text-gray-400">
          Powered by Fixbooks
        </p>
      </div>
    </div>
  );
}
