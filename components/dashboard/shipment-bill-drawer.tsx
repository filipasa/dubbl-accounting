"use client";

import { useState, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Truck, Loader2, CheckSquare, Square, Package } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { DatePicker } from "@/components/ui/date-picker";
import { ContactPicker } from "@/components/dashboard/contact-picker";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/date";

interface OpenPoLine {
  id: string;
  description: string;
  quantityOrdered: number;
  quantityBilled: number;
  quantityReceived: number;
  remainingQuantity: number;
  unitPrice: number;
  taxAmount: number;
  amount: number;
}

interface OpenPo {
  id: string;
  poNumber: string;
  reference: string | null;
  supplierReference?: string | null;
  issueDate: string;
  deliveryDate: string | null;
  status: string;
  currencyCode: string;
  lines: OpenPoLine[];
}

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().split("T")[0];
}

export function ShipmentBillDrawer({
  open,
  onOpenChange,
  initialContactId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialContactId?: string;
  onCreated?: () => void;
}) {
  const router = useRouter();
  const today = new Date().toISOString().split("T")[0];

  const [contactId, setContactId] = useState(initialContactId || "");
  const [issueDate, setIssueDate] = useState(today);
  const [dueDate, setDueDate] = useState(addDaysIso(today, 30));
  const [reference, setReference] = useState("");
  const [freightDescription, setFreightDescription] = useState("Delivery / Freight");
  const [freightAmount, setFreightAmount] = useState("");
  const [notes, setNotes] = useState("");

  const [openPos, setOpenPos] = useState<OpenPo[]>([]);
  const [loadingPos, setLoadingPos] = useState(false);
  const [shippedQtys, setShippedQtys] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      const nowIso = new Date().toISOString().split("T")[0];
      setIssueDate(nowIso);
      setDueDate(addDaysIso(nowIso, 30));
      setReference("");
      setFreightDescription("Delivery / Freight");
      setFreightAmount("");
      setNotes("");
      setShippedQtys({});
      if (initialContactId) setContactId(initialContactId);
    }
  }, [open, initialContactId]);

  useEffect(() => {
    if (!open || !contactId) {
      setOpenPos([]);
      setShippedQtys({});
      return;
    }
    const orgId = localStorage.getItem("activeOrgId");
    if (!orgId) return;

    setLoadingPos(true);
    fetch(
      `/api/v1/purchase-orders/shipment-bill?contactId=${encodeURIComponent(contactId)}`,
      { headers: { "x-organization-id": orgId } }
    )
      .then((r) => (r.ok ? r.json() : { purchaseOrders: [] }))
      .then((data) => {
        setOpenPos(data.purchaseOrders || []);
        setShippedQtys({});
      })
      .catch(() => {
        toast.error("Failed to load open purchase orders");
      })
      .finally(() => setLoadingPos(false));
  }, [open, contactId]);

  const currency = openPos[0]?.currencyCode || "GBP";

  function setLineQty(lineId: string, rawVal: string, maxQty: number) {
    if (rawVal === "") {
      setShippedQtys((prev) => ({ ...prev, [lineId]: "" }));
      return;
    }
    const num = parseFloat(rawVal);
    if (Number.isNaN(num) || num < 0) return;
    const clamped = Math.min(num, maxQty);
    setShippedQtys((prev) => ({
      ...prev,
      [lineId]: clamped === num ? rawVal : String(clamped),
    }));
  }

  function toggleAllForPo(po: OpenPo) {
    const allSelected = po.lines.every(
      (l) => (parseFloat(shippedQtys[l.id] || "0") || 0) >= l.remainingQuantity
    );
    setShippedQtys((prev) => {
      const next = { ...prev };
      for (const l of po.lines) {
        next[l.id] = allSelected ? "" : String(l.remainingQuantity);
      }
      return next;
    });
  }

  const selectionSummary = useMemo(() => {
    let totalItemsQty = 0;
    let itemsSubtotalMinor = 0;
    const touchedPoIds = new Set<string>();
    const selectedItems: Array<{
      purchaseOrderId: string;
      purchaseOrderLineId: string;
      quantity: number;
    }> = [];

    for (const po of openPos) {
      for (const l of po.lines) {
        const qty = parseFloat(shippedQtys[l.id] || "0") || 0;
        if (qty > 0) {
          totalItemsQty += qty;
          itemsSubtotalMinor += Math.round(l.unitPrice * qty);
          touchedPoIds.add(po.id);
          selectedItems.push({
            purchaseOrderId: po.id,
            purchaseOrderLineId: l.id,
            quantity: qty,
          });
        }
      }
    }

    const freightMajor = Math.max(0, parseFloat(freightAmount || "0") || 0);
    const freightMinor = Math.round(freightMajor * 100);
    return {
      totalItemsQty: Number(totalItemsQty.toFixed(2)),
      touchedPoCount: touchedPoIds.size,
      itemsSubtotalMinor,
      freightMinor,
      totalMinor: itemsSubtotalMinor + freightMinor,
      selectedItems,
    };
  }, [openPos, shippedQtys, freightAmount]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const orgId = localStorage.getItem("activeOrgId");
    if (!orgId) return;

    if (!contactId) {
      toast.error("Please select a supplier");
      return;
    }
    if (selectionSummary.selectedItems.length === 0) {
      toast.error("Enter shipped quantity for at least one PO item");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/purchase-orders/shipment-bill", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-organization-id": orgId,
        },
        body: JSON.stringify({
          contactId,
          issueDate,
          dueDate,
          reference: reference.trim() || null,
          notes: notes.trim() || null,
          freightDescription: freightDescription.trim() || "Delivery / Freight",
          freightAmount: parseFloat(freightAmount || "0") || 0,
          items: selectionSummary.selectedItems,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to create shipment bill");
      }

      toast.success(
        `Created ${data.bill?.billNumber || "Bill"} from ${selectionSummary.touchedPoCount} ${
          selectionSummary.touchedPoCount === 1 ? "PO" : "POs"
        }`
      );
      onOpenChange(false);
      onCreated?.();
      if (data.bill?.id) {
        router.push(`/purchases/${data.bill.id}`);
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to create shipment bill"
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-3xl w-full p-0 flex flex-col">
        <SheetHeader className="px-4 pt-4 pb-3 sm:px-6 sm:pt-6 sm:pb-4 border-b space-y-2">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400">
              <Truck className="size-5" />
            </div>
            <div>
              <SheetTitle className="text-lg">Create Bill from Shipment</SheetTitle>
              <SheetDescription>
                Pick shipped items and quantities across one or more open Purchase
                Orders. Unshipped items stay open at the supplier&apos;s depot.
              </SheetDescription>
            </div>
          </div>
        </SheetHeader>

        <form
          onSubmit={handleSubmit}
          className="flex flex-col flex-1 overflow-hidden"
        >
          <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5 space-y-6">
            {/* Supplier & Bill Details */}
            <div className="space-y-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Shipment Invoice Details
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Supplier *</Label>
                  <ContactPicker
                    value={contactId}
                    onChange={setContactId}
                    type="supplier"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Supplier Invoice # / Reference</Label>
                  <Input
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    placeholder="e.g. INV-2026-089"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Invoice Date</Label>
                  <DatePicker
                    value={issueDate}
                    onChange={setIssueDate}
                    placeholder="Invoice date"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Due Date</Label>
                  <DatePicker
                    value={dueDate}
                    onChange={setDueDate}
                    placeholder="Due date"
                  />
                </div>
              </div>
            </div>

            <div className="h-px bg-border" />

            {/* Open POs */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Open Purchase Orders &amp; Depot Items
                </p>
                {openPos.length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {openPos.length} open{" "}
                    {openPos.length === 1 ? "order" : "orders"}
                  </span>
                )}
              </div>

              {!contactId ? (
                <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                  Select a supplier above to load their open Purchase Orders.
                </div>
              ) : loadingPos ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" />
                  Loading open Purchase Orders...
                </div>
              ) : openPos.length === 0 ? (
                <div className="rounded-lg border border-dashed p-8 text-center space-y-1">
                  <Package className="size-7 text-muted-foreground/50 mx-auto" />
                  <p className="text-sm font-medium">
                    No open Purchase Orders with remaining items
                  </p>
                  <p className="text-xs text-muted-foreground">
                    All ordered items for this supplier have already been billed.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {openPos.map((po) => {
                    const allSelected = po.lines.every(
                      (l) =>
                        (parseFloat(shippedQtys[l.id] || "0") || 0) >=
                        l.remainingQuantity
                    );
                    const poSelectedQty = po.lines.reduce(
                      (sum, l) => sum + (parseFloat(shippedQtys[l.id] || "0") || 0),
                      0
                    );

                    return (
                      <div
                        key={po.id}
                        className={`rounded-lg border overflow-hidden transition-colors ${
                          poSelectedQty > 0
                            ? "border-emerald-300 dark:border-emerald-800"
                            : ""
                        }`}
                      >
                        <div className="bg-muted/40 px-3.5 py-2.5 border-b flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-semibold text-sm">
                              {po.poNumber}
                            </span>
                            {po.reference && (
                              <Badge variant="outline" className="font-mono text-[11px]">
                                Ref: {po.reference}
                              </Badge>
                            )}
                            {po.supplierReference && (
                              <Badge
                                variant="outline"
                                className="font-mono text-[11px] border-emerald-200 bg-emerald-50/70 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                              >
                                Supplier Ref: {po.supplierReference}
                              </Badge>
                            )}
                            {po.deliveryDate && (
                              <span className="text-xs text-muted-foreground">
                                Expected Ready {formatDate(po.deliveryDate)}
                              </span>
                            )}
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs gap-1.5"
                            onClick={() => toggleAllForPo(po)}
                          >
                            {allSelected ? (
                              <>
                                <CheckSquare className="size-3.5 text-emerald-600" />
                                Clear PO
                              </>
                            ) : (
                              <>
                                <Square className="size-3.5" />
                                All remaining
                              </>
                            )}
                          </Button>
                        </div>

                        <div className="divide-y">
                          {po.lines.map((line) => {
                            const val = shippedQtys[line.id] ?? "";
                            const qtyNum = parseFloat(val || "0") || 0;
                            const lineTotalMinor = Math.round(
                              line.unitPrice * qtyNum
                            );

                            return (
                              <div
                                key={line.id}
                                className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-sm"
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="font-medium leading-snug">
                                    {line.description}
                                  </p>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    Remaining:{" "}
                                    <span className="font-mono font-medium text-foreground">
                                      {line.remainingQuantity}
                                    </span>{" "}
                                    of {line.quantityOrdered} · Unit{" "}
                                    <span className="font-mono">
                                      {formatMoney(line.unitPrice, po.currencyCode)}
                                    </span>
                                  </p>
                                </div>

                                <div className="flex items-center gap-3 shrink-0">
                                  <div className="w-24">
                                    <Input
                                      type="number"
                                      min="0"
                                      max={line.remainingQuantity}
                                      step="any"
                                      value={val}
                                      onChange={(e) =>
                                        setLineQty(
                                          line.id,
                                          e.target.value,
                                          line.remainingQuantity
                                        )
                                      }
                                      placeholder="0"
                                      className="h-8 text-right font-mono tabular-nums"
                                    />
                                  </div>
                                  <div className="w-24 text-right font-mono text-sm tabular-nums">
                                    {qtyNum > 0
                                      ? formatMoney(lineTotalMinor, po.currencyCode)
                                      : "—"}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Optional Freight & Notes */}
            {openPos.length > 0 && (
              <>
                <div className="h-px bg-border" />
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label>Freight / Delivery Charge (optional)</Label>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      value={freightAmount}
                      onChange={(e) => setFreightAmount(e.target.value)}
                      placeholder="0.00"
                      className="font-mono tabular-nums"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Freight Label</Label>
                    <Input
                      value={freightDescription}
                      onChange={(e) => setFreightDescription(e.target.value)}
                      placeholder="Delivery / Freight"
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label>Shipment Notes (optional)</Label>
                  <Textarea
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Lorry ref, customs note, or partial shipment remarks..."
                  />
                </div>
              </>
            )}
          </div>

          {/* Sticky Footer */}
          <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t bg-background/95 px-4 py-3 sm:px-6 sm:py-4 backdrop-blur-sm">
            <div className="text-xs sm:text-sm">
              <span className="text-muted-foreground">
                {selectionSummary.totalItemsQty}{" "}
                {selectionSummary.totalItemsQty === 1 ? "item" : "items"} across{" "}
                {selectionSummary.touchedPoCount}{" "}
                {selectionSummary.touchedPoCount === 1 ? "PO" : "POs"}
              </span>
              <span className="mx-2 text-muted-foreground">·</span>
              <span className="font-mono font-semibold text-base">
                {formatMoney(selectionSummary.totalMinor, currency)}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={submitting || selectionSummary.selectedItems.length === 0}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {submitting ? (
                  <>
                    <Loader2 className="mr-2 size-4 animate-spin" />
                    Creating Bill...
                  </>
                ) : (
                  "Create Shipment Bill"
                )}
              </Button>
            </div>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
