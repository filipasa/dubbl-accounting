"use client";

import { useState, useEffect, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  ArrowLeft,
  Send,
  CheckCircle2,
  FileText,
  Pencil,
  Trash2,
  XCircle,
  FileQuestion,
  Download,
  Link2,
  Paperclip,
  RotateCcw,
} from "lucide-react";
import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DatePicker } from "@/components/ui/date-picker";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { ContactPicker } from "@/components/dashboard/contact-picker";
import { LineItemsEditor, type LineItem } from "@/components/dashboard/line-items-editor";
import { BrandLoader } from "@/components/dashboard/brand-loader";
import { ContentReveal } from "@/components/ui/content-reveal";
import { SendDocumentDialog } from "@/components/dashboard/send-document-dialog";
import { EmailHistory } from "@/components/dashboard/email-history";
import { SpecCheckBanner } from "@/components/purchases/spec-check-banner";
import type { SpecCheckResult } from "@/lib/purchases/spec-verifier";
import { useConfirm } from "@/lib/hooks/use-confirm";
import { useDocumentTitle } from "@/lib/hooks/use-document-title";
import { useEntityTitle } from "@/lib/hooks/use-entity-title";
import { formatMoney, minorUnitsToDecimal } from "@/lib/money";
import { formatDate } from "@/lib/date";
import Link from "next/link";

interface RfqDetail {
  id: string;
  rfqNumber: string;
  contactId: string;
  issueDate: string;
  responseDeadline: string | null;
  status: string;
  reference: string | null;
  notes: string | null;
  subtotal: number;
  taxTotal: number;
  deliveryFee?: number;
  total: number;
  currencyCode: string;
  responseToken?: string | null;
  supplierQuoteRef?: string | null;
  leadTime?: string | null;
  quoteValidUntil?: string | null;
  supplierNotes?: string | null;
  attachmentName?: string | null;
  attachments?: Array<{ id: string; name: string; contentType?: string; size?: number }> | null;
  specCheck?: SpecCheckResult | null;
  receivedAt?: string | null;
  convertedPoId: string | null;
  convertedPo?: { id: string; poNumber: string; status: string } | null;
  contact: { name: string; email: string | null } | null;
  lines: {
    id: string;
    description: string;
    shortDescription?: string | null;
    quantity: number;
    unitPrice: number;
    taxAmount: number;
    amount: number;
    account: { id: string; code: string; name: string } | null;
    taxRate: { id: string; name: string; rate: number } | null;
  }[];
}

const statusColors: Record<string, string> = {
  draft: "",
  sent: "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-300",
  received:
    "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  converted:
    "border-purple-200 bg-purple-50 text-purple-700 dark:border-purple-800 dark:bg-purple-950 dark:text-purple-300",
  cancelled:
    "border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300",
};

const statusLabels: Record<string, string> = {
  draft: "draft",
  sent: "sent",
  received: "quote received",
  converted: "converted to PO",
  cancelled: "cancelled",
};

function EditRfqDrawer({
  open,
  onClose,
  rfq,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  rfq: RfqDetail;
  onSaved: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [contactId, setContactId] = useState(rfq.contactId);
  const [issueDate, setIssueDate] = useState(rfq.issueDate);
  const [responseDeadline, setResponseDeadline] = useState(
    rfq.responseDeadline || ""
  );
  const [reference, setReference] = useState(rfq.reference || "");
  const [notes, setNotes] = useState(rfq.notes || "");
  const [lines, setLines] = useState<LineItem[]>([]);

  useEffect(() => {
    if (open && rfq) {
      setContactId(rfq.contactId);
      setIssueDate(rfq.issueDate);
      setResponseDeadline(rfq.responseDeadline || "");
      setReference(rfq.reference || "");
      setNotes(rfq.notes || "");
      setLines(
        rfq.lines.length > 0
          ? rfq.lines.map((l) => ({
              description: l.description,
              shortDescription: l.shortDescription || "",
              quantity: String(l.quantity / 100),
              unitPrice:
                l.unitPrice > 0
                  ? minorUnitsToDecimal(l.unitPrice, rfq.currencyCode || "GBP")
                  : "",
              accountId: l.account?.id || "",
              taxRateId: l.taxRate?.id || "",
            }))
          : [
              {
                description: "",
                quantity: "1",
                unitPrice: "",
                accountId: "",
                taxRateId: "",
              },
            ]
      );
    }
  }, [open, rfq]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const orgId = localStorage.getItem("activeOrgId");
    if (!orgId) return;
    if (!contactId) {
      toast.error("Please select a supplier");
      return;
    }
    const validLines = lines.filter((l) => l.description.trim());
    if (validLines.length === 0) {
      toast.error("Add at least one line item");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/v1/rfqs/${rfq.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-organization-id": orgId,
        },
        body: JSON.stringify({
          contactId,
          issueDate,
          responseDeadline: responseDeadline || null,
          reference: reference || null,
          notes: notes || null,
          lines: validLines.map((l) => ({
            description: l.description.trim(),
            shortDescription: l.shortDescription?.trim() || null,
            quantity: parseFloat(l.quantity) || 1,
            unitPrice: parseFloat(l.unitPrice) || 0,
            accountId: l.accountId || null,
            taxRateId: l.taxRateId || null,
          })),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Failed to update RFQ");
      }
      toast.success("RFQ updated");
      onClose();
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update RFQ");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      <SheetContent className="sm:max-w-2xl w-full p-0 flex flex-col">
        <SheetHeader className="px-4 pt-4 pb-3 sm:px-6 sm:pt-6 sm:pb-4 border-b space-y-3">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400">
              <FileQuestion className="size-5" />
            </div>
            <div>
              <SheetTitle className="text-lg">
                Edit {rfq.rfqNumber}
              </SheetTitle>
              <SheetDescription>
                Update RFQ details or enter supplier-quoted unit prices.
              </SheetDescription>
            </div>
          </div>
        </SheetHeader>
        <form
          onSubmit={handleSubmit}
          className="flex flex-col flex-1 overflow-hidden"
        >
          <div className="flex-1 overflow-y-auto space-y-6 px-4 py-4 sm:px-6 sm:py-5">
            <div className="space-y-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                RFQ Details
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Supplier *</Label>
                  <ContactPicker
                    value={contactId}
                    onChange={setContactId}
                    type="supplier"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Reference</Label>
                  <Input
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    placeholder="RFQ reference"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Issue Date</Label>
                  <DatePicker
                    value={issueDate}
                    onChange={setIssueDate}
                    placeholder="Issue date"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Response Deadline</Label>
                  <DatePicker
                    value={responseDeadline}
                    onChange={setResponseDeadline}
                    placeholder="Quote needed by"
                  />
                </div>
              </div>
            </div>

            <div className="h-px bg-border" />

            <div className="space-y-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Line Items
              </p>
              <LineItemsEditor
                lines={lines}
                onChange={setLines}
                accountTypeFilter={["expense"]}
                taxContext="purchase"
              />
            </div>

            <div className="h-px bg-border" />

            <div className="space-y-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Notes
              </p>
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Specifications, delivery requirements, or notes for supplier..."
                rows={3}
              />
            </div>
          </div>

          <div className="sticky bottom-0 z-10 flex items-center justify-end gap-3 border-t bg-background/80 px-4 py-3 sm:px-6 sm:py-4 backdrop-blur-sm">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={saving}
              className="bg-emerald-600 hover:bg-emerald-700"
            >
              {saving ? "Saving..." : "Save changes"}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

export default function RfqDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [rfq, setRfq] = useState<RfqDetail | null>(null);
  const [orgName, setOrgName] = useState("");
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [sendDialogOpen, setSendDialogOpen] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [verifyingSpec, setVerifyingSpec] = useState(false);
  const [emailHistoryKey, setEmailHistoryKey] = useState(0);

  useDocumentTitle("Purchases · RFQ Details");
  useEntityTitle(rfq?.rfqNumber);

  const orgId =
    typeof window !== "undefined" ? localStorage.getItem("activeOrgId") : null;

  const fetchRfq = useCallback(() => {
    if (!orgId) return;
    fetch(`/api/v1/rfqs/${id}`, {
      headers: { "x-organization-id": orgId },
    })
      .then((r) => r.json())
      .then((data) => {
        if (data.rfq) setRfq(data.rfq);
      })
      .finally(() => setLoading(false));
  }, [id, orgId]);

  useEffect(() => {
    fetchRfq();
    if (!orgId) return;
    fetch("/api/v1/organization", { headers: { "x-organization-id": orgId } })
      .then((r) => r.json())
      .then((data) => {
        if (data.organization?.name) setOrgName(data.organization.name);
      })
      .catch(() => {});
  }, [fetchRfq, orgId]);

  async function handleDownloadPdf() {
    if (!orgId || !rfq) return;
    setDownloadingPdf(true);
    try {
      const res = await fetch(`/api/v1/rfqs/${id}/pdf?download=1`, {
        headers: { "x-organization-id": orgId },
      });
      if (!res.ok) {
        toast.error("Failed to download PDF");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `rfq-${rfq.rfqNumber}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error("Failed to download PDF");
    } finally {
      setDownloadingPdf(false);
    }
  }

  async function handleVerifySpec() {
    if (!orgId) return;
    setVerifyingSpec(true);
    try {
      const res = await fetch(`/api/v1/rfqs/${id}/verify-spec`, {
        method: "POST",
        headers: { "x-organization-id": orgId },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Could not verify PDF specification");
        return;
      }
      setRfq((prev) => (prev ? { ...prev, specCheck: data.specCheck ?? null } : prev));
      if (data.specCheck?.status === "passed") {
        toast.success("PDF specification check passed");
      } else if (data.specCheck?.status === "warning") {
        toast.warning(
          `Found ${data.specCheck.discrepancies?.length || 1} specification discrepancy`
        );
      }
    } catch {
      toast.error("Failed to run specification check");
    } finally {
      setVerifyingSpec(false);
    }
  }

  async function handleMarkReceived() {
    if (!orgId) return;
    setActing(true);
    try {
      const res = await fetch(`/api/v1/rfqs/${id}/receive`, {
        method: "POST",
        headers: { "x-organization-id": orgId },
      });
      if (res.ok) {
        toast.success("Marked as quote received");
        fetchRfq();
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || "Failed to update status");
      }
    } finally {
      setActing(false);
    }
  }

  async function handleConvert() {
    if (!orgId) return;
    setActing(true);
    try {
      const res = await fetch(`/api/v1/rfqs/${id}/convert`, {
        method: "POST",
        headers: { "x-organization-id": orgId },
      });
      if (res.ok) {
        const data = await res.json();
        toast.success("Purchase order created from RFQ");
        router.push(`/purchases/orders/${data.purchaseOrder.id}`);
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || "Failed to convert to purchase order");
      }
    } finally {
      setActing(false);
    }
  }

  async function handleReopen() {
    if (!orgId) return;
    const ok = await confirm({
      title: "Reopen RFQ for supplier revision?",
      description:
        "This will unlock the supplier's quotation link so they can update and resubmit their quote. Their current pricing will remain pre-filled.",
      confirmLabel: "Reopen for Revision",
    });
    if (!ok) return;

    setActing(true);
    try {
      const res = await fetch(`/api/v1/rfqs/${id}/reopen`, {
        method: "POST",
        headers: { "x-organization-id": orgId },
      });
      if (res.ok) {
        toast.success("RFQ reopened — supplier can now submit a revised quotation");
        fetchRfq();
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || "Failed to reopen RFQ");
      }
    } finally {
      setActing(false);
    }
  }

  async function handleCancel() {
    if (!orgId) return;
    const ok = await confirm({
      title: "Cancel this RFQ?",
      description: "Cancelled RFQs can no longer be converted to a purchase order.",
      confirmLabel: "Cancel RFQ",
      destructive: true,
    });
    if (!ok) return;

    setActing(true);
    try {
      const res = await fetch(`/api/v1/rfqs/${id}/cancel`, {
        method: "POST",
        headers: { "x-organization-id": orgId },
      });
      if (res.ok) {
        toast.success("RFQ cancelled");
        fetchRfq();
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || "Failed to cancel RFQ");
      }
    } finally {
      setActing(false);
    }
  }

  async function handleDelete() {
    if (!orgId) return;
    const ok = await confirm({
      title: "Delete this RFQ?",
      description: "This action cannot be undone.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!ok) return;

    setActing(true);
    try {
      const res = await fetch(`/api/v1/rfqs/${id}`, {
        method: "DELETE",
        headers: { "x-organization-id": orgId },
      });
      if (res.ok) {
        toast.success("RFQ deleted");
        router.push("/purchases/rfqs");
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || "Failed to delete RFQ");
      }
    } finally {
      setActing(false);
    }
  }

  if (loading) return <BrandLoader />;
  if (!rfq) {
    return (
      <div className="space-y-6">
        <PageHeader title="RFQ not found" />
      </div>
    );
  }

  const currency = rfq.currencyCode || "GBP";
  const canEdit =
    rfq.status === "draft" ||
    rfq.status === "sent" ||
    rfq.status === "received";

  return (
    <ContentReveal>
      <div className="space-y-6">
        <PageHeader
          title={rfq.rfqNumber}
          description={`Supplier: ${rfq.contact?.name || "Unknown"}`}
        >
          <Button variant="outline" size="sm" asChild>
            <Link href="/purchases/rfqs">
              <ArrowLeft className="mr-2 size-4" />
              Back
            </Link>
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={handleDownloadPdf}
            disabled={downloadingPdf}
          >
            <Download className="mr-2 size-4" />
            {downloadingPdf ? "Downloading..." : "Download PDF"}
          </Button>

          {rfq.responseToken && rfq.status !== "converted" && rfq.status !== "cancelled" && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const link = `${window.location.origin}/rfq/${rfq.responseToken}`;
                navigator.clipboard.writeText(link);
                toast.success("Supplier quote link copied to clipboard");
              }}
            >
              <Link2 className="mr-2 size-4" />
              Copy Supplier Link
            </Button>
          )}

          {canEdit && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setEditOpen(true)}
            >
              <Pencil className="mr-2 size-4" />
              Edit
            </Button>
          )}

          {rfq.status === "draft" && (
            <>
              <Button
                size="sm"
                onClick={() => setSendDialogOpen(true)}
                disabled={acting}
                className="bg-emerald-600 hover:bg-emerald-700"
              >
                <Send className="mr-2 size-4" />
                Send RFQ
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleDelete}
                disabled={acting}
                className="text-red-600 hover:text-red-700"
              >
                <Trash2 className="mr-2 size-4" />
                Delete
              </Button>
            </>
          )}

          {rfq.status === "sent" && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSendDialogOpen(true)}
                disabled={acting}
              >
                <Send className="mr-2 size-4" />
                Send again
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleMarkReceived}
                disabled={acting}
              >
                <CheckCircle2 className="mr-2 size-4" />
                Mark Quote Received
              </Button>
              <Button
                size="sm"
                onClick={handleConvert}
                disabled={acting}
                className="bg-emerald-600 hover:bg-emerald-700"
              >
                <FileText className="mr-2 size-4" />
                Convert to PO
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleCancel}
                disabled={acting}
                className="text-red-600 hover:text-red-700"
              >
                <XCircle className="mr-2 size-4" />
                Cancel
              </Button>
            </>
          )}

          {rfq.status === "received" && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={handleReopen}
                disabled={acting}
              >
                <RotateCcw className="mr-2 size-4" />
                Reopen for Revision
              </Button>
              <Button
                size="sm"
                onClick={handleConvert}
                disabled={acting}
                className="bg-emerald-600 hover:bg-emerald-700"
              >
                <FileText className="mr-2 size-4" />
                Convert to PO
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleCancel}
                disabled={acting}
                className="text-red-600 hover:text-red-700"
              >
                <XCircle className="mr-2 size-4" />
                Cancel
              </Button>
            </>
          )}

          {rfq.status === "converted" && rfq.convertedPoId && (
            <Button size="sm" asChild className="bg-emerald-600 hover:bg-emerald-700">
              <Link href={`/purchases/orders/${rfq.convertedPoId}`}>
                <FileText className="mr-2 size-4" />
                View {rfq.convertedPo?.poNumber || "Purchase Order"}
              </Link>
            </Button>
          )}
        </PageHeader>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <Badge variant="outline" className={statusColors[rfq.status] || ""}>
            {rfq.status === "converted" && rfq.convertedPo
              ? `converted to ${rfq.convertedPo.poNumber}`
              : statusLabels[rfq.status] || rfq.status}
          </Badge>
          {rfq.convertedPo && (
            <Link
              href={`/purchases/orders/${rfq.convertedPo.id}`}
              className="inline-flex items-center gap-1 rounded-md border border-purple-200 bg-purple-50/70 px-2 py-0.5 text-xs font-mono font-medium text-purple-700 hover:bg-purple-100 dark:border-purple-800 dark:bg-purple-950/60 dark:text-purple-300"
            >
              <FileText className="size-3" />
              {rfq.convertedPo.poNumber}
            </Link>
          )}
          <span className="text-xs sm:text-sm text-muted-foreground">
            Issued {formatDate(rfq.issueDate)}
            {rfq.responseDeadline
              ? ` · Response by ${formatDate(rfq.responseDeadline)}`
              : ""}
          </span>
        </div>

        <div className="rounded-lg border p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-muted-foreground">Quoted Total</p>
            <p className="text-xl font-bold font-mono">
              {rfq.total > 0 ? formatMoney(rfq.total, currency) : "Awaiting quote"}
            </p>
          </div>
          {rfq.contact?.email && (
            <div className="text-right">
              <p className="text-xs text-muted-foreground">Supplier Email</p>
              <p className="text-sm font-medium">{rfq.contact.email}</p>
            </div>
          )}
        </div>

        <div className="rounded-lg border overflow-hidden">
          <div className="overflow-x-auto">
            <div className="grid min-w-[540px] grid-cols-[1fr_80px_110px_100px_120px] gap-2 border-b bg-muted/50 px-4 py-2.5 text-xs font-medium text-muted-foreground">
              <span>Description</span>
              <span className="text-right">Qty</span>
              <span className="text-right">Unit Price</span>
              <span className="text-right">Tax</span>
              <span className="text-right">Amount</span>
            </div>
            {rfq.lines.map((line) => (
              <div
                key={line.id}
                className="grid min-w-[540px] grid-cols-[1fr_80px_110px_100px_120px] gap-2 border-b px-4 py-3 last:border-b-0 items-center"
              >
                <div>
                  <p className="text-sm font-medium">{line.description}</p>
                  {line.shortDescription && (
                    <p className="text-xs text-muted-foreground whitespace-pre-wrap mt-0.5">
                      {line.shortDescription}
                    </p>
                  )}
                  {line.account && (
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {line.account.code} · {line.account.name}
                    </p>
                  )}
                </div>
                <span className="text-right text-sm font-mono tabular-nums">
                  {line.quantity / 100}
                </span>
                <span className="text-right text-sm font-mono tabular-nums">
                  {line.unitPrice > 0
                    ? formatMoney(line.unitPrice, currency)
                    : "—"}
                </span>
                <span className="text-right text-xs text-muted-foreground">
                  {line.taxRate ? line.taxRate.name : "—"}
                </span>
                <span className="text-right text-sm font-mono font-medium tabular-nums">
                  {line.amount > 0 ? formatMoney(line.amount, currency) : "—"}
                </span>
              </div>
            ))}
          </div>

          <div className="border-t bg-muted/20 px-4 py-3">
            <div className="ml-auto max-w-xs space-y-1.5">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Subtotal</span>
                <span className="font-mono tabular-nums">
                  {formatMoney(rfq.subtotal, currency)}
                </span>
              </div>
              {(rfq.deliveryFee || 0) > 0 && (
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Delivery Fee</span>
                  <span className="font-mono tabular-nums">
                    {formatMoney(rfq.deliveryFee || 0, currency)}
                  </span>
                </div>
              )}
              {rfq.taxTotal > 0 && (
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Tax</span>
                  <span className="font-mono tabular-nums">
                    {formatMoney(rfq.taxTotal, currency)}
                  </span>
                </div>
              )}
              <div className="h-px bg-border my-1" />
              <div className="flex justify-between text-base font-semibold">
                <span>Total</span>
                <span className="font-mono tabular-nums">
                  {formatMoney(rfq.total, currency)}
                </span>
              </div>
            </div>
          </div>
        </div>

        {(rfq.leadTime ||
          rfq.supplierQuoteRef ||
          rfq.quoteValidUntil ||
          rfq.supplierNotes ||
          rfq.attachmentName ||
          (rfq.attachments && rfq.attachments.length > 0) ||
          (rfq.deliveryFee || 0) > 0) && (
          <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/30 dark:bg-emerald-950/15 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                Supplier Quotation Response
              </p>
              {rfq.receivedAt && (
                <span className="text-xs text-muted-foreground">
                  Submitted {formatDate(rfq.receivedAt)}
                </span>
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-4">
              {rfq.leadTime && (
                <div>
                  <p className="text-[11px] text-muted-foreground">Lead Time</p>
                  <p className="text-sm font-medium mt-0.5">{rfq.leadTime}</p>
                </div>
              )}
              {(rfq.deliveryFee || 0) > 0 && (
                <div>
                  <p className="text-[11px] text-muted-foreground">Delivery Fee</p>
                  <p className="text-sm font-mono font-medium mt-0.5">
                    {formatMoney(rfq.deliveryFee || 0, currency)}
                  </p>
                </div>
              )}
              {rfq.supplierQuoteRef && (
                <div>
                  <p className="text-[11px] text-muted-foreground">Supplier Quote Ref</p>
                  <p className="text-sm font-medium mt-0.5">{rfq.supplierQuoteRef}</p>
                </div>
              )}
              {rfq.quoteValidUntil && (
                <div>
                  <p className="text-[11px] text-muted-foreground">Quote Valid Until</p>
                  <p className="text-sm font-medium mt-0.5">
                    {formatDate(rfq.quoteValidUntil)}
                  </p>
                </div>
              )}
            </div>
            {rfq.supplierNotes && (
              <div>
                <p className="text-[11px] text-muted-foreground">Supplier Notes</p>
                <p className="text-sm mt-0.5 whitespace-pre-wrap">{rfq.supplierNotes}</p>
              </div>
            )}
            {((rfq.attachments && rfq.attachments.length > 0) || rfq.attachmentName) && (
              <div>
                <p className="text-[11px] text-muted-foreground mb-1.5">
                  {rfq.attachments && rfq.attachments.length > 1
                    ? `Attached Quotations & Spec Sheets (${rfq.attachments.length})`
                    : "Attached Quotation"}
                </p>
                <div className="flex flex-wrap gap-2">
                  {(rfq.attachments && rfq.attachments.length > 0
                    ? rfq.attachments
                    : [{ id: "legacy-0", name: rfq.attachmentName || "supplier-quote" }]
                  ).map((att) => (
                    <Button
                      key={att.id}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        if (!orgId) return;
                        const query =
                          att.id && att.id !== "legacy-0"
                            ? `?fileId=${encodeURIComponent(att.id)}`
                            : "";
                        const res = await fetch(
                          `/api/v1/rfqs/${id}/attachment${query}`,
                          {
                            headers: { "x-organization-id": orgId },
                          }
                        );
                        if (!res.ok) {
                          toast.error("Failed to download attachment");
                          return;
                        }
                        const blob = await res.blob();
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = att.name || "supplier-quote";
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                    >
                      <Paperclip className="mr-2 size-3.5" />
                      {att.name}
                    </Button>
                  ))}
                  {!rfq.specCheck && !verifyingSpec && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleVerifySpec}
                    >
                      Verify PDF Spec
                    </Button>
                  )}
                </div>
                {(rfq.specCheck || verifyingSpec) && (
                  <div className="mt-3">
                    <SpecCheckBanner
                      specCheck={rfq.specCheck}
                      checking={verifyingSpec}
                      onRecheck={handleVerifySpec}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {(rfq.reference || rfq.notes) && (
          <div className="rounded-lg border bg-card p-5 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Details
            </p>
            {rfq.reference && (
              <div>
                <p className="text-[11px] text-muted-foreground">Reference</p>
                <p className="text-sm font-medium mt-0.5">{rfq.reference}</p>
              </div>
            )}
            {rfq.notes && (
              <div>
                <p className="text-[11px] text-muted-foreground">Notes</p>
                <p className="text-sm mt-0.5 whitespace-pre-wrap">{rfq.notes}</p>
              </div>
            )}
          </div>
        )}

        <EmailHistory
          key={emailHistoryKey}
          documentType="rfq"
          documentId={id}
        />

        <SendDocumentDialog
          open={sendDialogOpen}
          onOpenChange={setSendDialogOpen}
          documentType="rfq"
          documentId={id}
          documentNumber={rfq.rfqNumber}
          contactEmail={rfq.contact?.email}
          contactName={rfq.contact?.name}
          organizationName={orgName}
          dueDate={rfq.responseDeadline}
          issueDate={rfq.issueDate}
          currencyCode={currency}
          sendApiUrl={`/api/v1/rfqs/${id}/send`}
          onSent={() => {
            fetchRfq();
            setEmailHistoryKey((k) => k + 1);
          }}
        />

        <EditRfqDrawer
          open={editOpen}
          onClose={() => setEditOpen(false)}
          rfq={rfq}
          onSaved={fetchRfq}
        />
        {confirmDialog}
      </div>
    </ContentReveal>
  );
}
