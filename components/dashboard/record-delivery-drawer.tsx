"use client";

import { useState, useEffect, useMemo } from "react";
import { toast } from "sonner";
import { PackageCheck, Loader2, CheckSquare, Square, Package } from "lucide-react";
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
import { formatDate } from "@/lib/date";

interface UnreceivedPoLine {
  id: string;
  description: string;
  quantityOrdered: number;
  quantityBilled: number;
  quantityReceived: number;
  remainingToReceive: number;
  unitPrice: number;
}

interface UnreceivedPo {
  id: string;
  poNumber: string;
  reference: string | null;
  supplierReference?: string | null;
  issueDate: string;
  deliveryDate: string | null;
  status: string;
  currencyCode: string;
  lines: UnreceivedPoLine[];
}

export function RecordDeliveryDrawer({
  open,
  onOpenChange,
  initialContactId,
  initialPurchaseOrderId,
  onRecorded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialContactId?: string;
  initialPurchaseOrderId?: string;
  onRecorded?: () => void;
}) {
  const today = new Date().toISOString().split("T")[0];

  const [contactId, setContactId] = useState(initialContactId || "");
  const [date, setDate] = useState(today);
  const [deliveryRef, setDeliveryRef] = useState("");
  const [notes, setNotes] = useState("");

  const [openPos, setOpenPos] = useState<UnreceivedPo[]>([]);
  const [loadingPos, setLoadingPos] = useState(false);
  const [receivedQtys, setReceivedQtys] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setDate(new Date().toISOString().split("T")[0]);
      setDeliveryRef("");
      setNotes("");
      setReceivedQtys({});
      if (initialContactId) setContactId(initialContactId);
    }
  }, [open, initialContactId]);

  useEffect(() => {
    if (!open || (!contactId && !initialPurchaseOrderId)) {
      setOpenPos([]);
      setReceivedQtys({});
      return;
    }
    const orgId = localStorage.getItem("activeOrgId");
    if (!orgId) return;

    const params = new URLSearchParams();
    if (initialPurchaseOrderId) {
      params.set("purchaseOrderId", initialPurchaseOrderId);
    } else if (contactId) {
      params.set("contactId", contactId);
    }

    setLoadingPos(true);
    fetch(`/api/v1/goods-receipts/open-pos?${params.toString()}`, {
      headers: { "x-organization-id": orgId },
    })
      .then((r) => (r.ok ? r.json() : { purchaseOrders: [] }))
      .then((data) => {
        const list: UnreceivedPo[] = data.purchaseOrders || [];
        setOpenPos(list);
        // When opened for a single specific PO, pre-fill remaining quantities for convenience
        if (initialPurchaseOrderId && list.length === 1) {
          const initial: Record<string, string> = {};
          for (const l of list[0].lines) {
            initial[l.id] = String(l.remainingToReceive);
          }
          setReceivedQtys(initial);
        } else {
          setReceivedQtys({});
        }
      })
      .catch(() => {
        toast.error("Failed to load purchase orders awaiting delivery");
      })
      .finally(() => setLoadingPos(false));
  }, [open, contactId, initialPurchaseOrderId]);

  function setLineQty(lineId: string, rawVal: string, maxQty: number) {
    if (rawVal === "") {
      setReceivedQtys((prev) => ({ ...prev, [lineId]: "" }));
      return;
    }
    const num = parseFloat(rawVal);
    if (Number.isNaN(num) || num < 0) return;
    const clamped = Math.min(num, maxQty);
    setReceivedQtys((prev) => ({
      ...prev,
      [lineId]: clamped === num ? rawVal : String(clamped),
    }));
  }

  function toggleAllForPo(po: UnreceivedPo) {
    const allSelected = po.lines.every(
      (l) => (parseFloat(receivedQtys[l.id] || "0") || 0) >= l.remainingToReceive
    );
    setReceivedQtys((prev) => {
      const next = { ...prev };
      for (const l of po.lines) {
        next[l.id] = allSelected ? "" : String(l.remainingToReceive);
      }
      return next;
    });
  }

  const selectionSummary = useMemo(() => {
    let totalItemsQty = 0;
    const byPo = new Map<
      string,
      Array<{ purchaseOrderLineId: string; quantity: number }>
    >();

    for (const po of openPos) {
      for (const l of po.lines) {
        const qty = parseFloat(receivedQtys[l.id] || "0") || 0;
        if (qty > 0) {
          totalItemsQty += qty;
          const arr = byPo.get(po.id) ?? [];
          arr.push({ purchaseOrderLineId: l.id, quantity: qty });
          byPo.set(po.id, arr);
        }
      }
    }

    return {
      totalItemsQty: Number(totalItemsQty.toFixed(2)),
      touchedPoCount: byPo.size,
      byPo,
    };
  }, [openPos, receivedQtys]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const orgId = localStorage.getItem("activeOrgId");
    if (!orgId) return;

    if (selectionSummary.touchedPoCount === 0) {
      toast.error("Enter received quantity for at least one item");
      return;
    }

    const noteParts = [
      deliveryRef.trim() ? `Delivery Ref: ${deliveryRef.trim()}` : null,
      notes.trim() || null,
    ].filter(Boolean);
    const combinedNotes = noteParts.length > 0 ? noteParts.join("\n") : null;

    setSubmitting(true);
    try {
      let createdCount = 0;
      for (const [poId, lines] of selectionSummary.byPo.entries()) {
        const res = await fetch("/api/v1/goods-receipts", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-organization-id": orgId,
          },
          body: JSON.stringify({
            purchaseOrderId: poId,
            date,
            notes: combinedNotes,
            lines,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            typeof data.error === "string"
              ? data.error
              : "Failed to record goods receipt"
          );
        }
        createdCount++;
      }

      toast.success(
        createdCount === 1
          ? "Delivery recorded in Goods Received"
          : `Recorded ${createdCount} goods receipts across ${createdCount} POs`
      );
      onOpenChange(false);
      onRecorded?.();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to record delivery"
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
              <PackageCheck className="size-5" />
            </div>
            <div>
              <SheetTitle className="text-lg">
                {initialPurchaseOrderId
                  ? "Mark Items as Received"
                  : "Record Delivery"}
              </SheetTitle>
              <SheetDescription>
                Enter the quantities that physically arrived at your warehouse.
                Unreceived items remain open until delivered.
              </SheetDescription>
            </div>
          </div>
        </SheetHeader>

        <form
          onSubmit={handleSubmit}
          className="flex flex-col flex-1 overflow-hidden"
        >
          <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5 space-y-6">
            {/* Delivery Details */}
            <div className="space-y-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Delivery Details
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                {!initialPurchaseOrderId && (
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label>Supplier *</Label>
                    <ContactPicker
                      value={contactId}
                      onChange={setContactId}
                      type="supplier"
                    />
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label>Date Received</Label>
                  <DatePicker
                    value={date}
                    onChange={setDate}
                    placeholder="Date received"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Delivery / Lorry Ref (optional)</Label>
                  <Input
                    value={deliveryRef}
                    onChange={(e) => setDeliveryRef(e.target.value)}
                    placeholder="e.g. Lorry #12 / CMR-441"
                  />
                </div>
              </div>
            </div>

            <div className="h-px bg-border" />

            {/* POs Awaiting Delivery */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Items Awaiting Delivery
                </p>
                {openPos.length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {openPos.length} {openPos.length === 1 ? "order" : "orders"}
                  </span>
                )}
              </div>

              {!contactId && !initialPurchaseOrderId ? (
                <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                  Select a supplier above to load Purchase Orders awaiting delivery.
                </div>
              ) : loadingPos ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" />
                  Loading purchase orders...
                </div>
              ) : openPos.length === 0 ? (
                <div className="rounded-lg border border-dashed p-8 text-center space-y-1">
                  <Package className="size-7 text-muted-foreground/50 mx-auto" />
                  <p className="text-sm font-medium">
                    No unreceived items remaining
                  </p>
                  <p className="text-xs text-muted-foreground">
                    All ordered items have already been marked as received.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {openPos.map((po) => {
                    const allSelected = po.lines.every(
                      (l) =>
                        (parseFloat(receivedQtys[l.id] || "0") || 0) >=
                        l.remainingToReceive
                    );
                    const poSelectedQty = po.lines.reduce(
                      (sum, l) => sum + (parseFloat(receivedQtys[l.id] || "0") || 0),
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
                            {po.status === "closed" && (
                              <Badge
                                variant="outline"
                                className="border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-300 text-[11px]"
                              >
                                Billed / Paid in advance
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
                            const val = receivedQtys[line.id] ?? "";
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
                                    Awaiting delivery:{" "}
                                    <span className="font-mono font-medium text-foreground">
                                      {line.remainingToReceive}
                                    </span>{" "}
                                    of {line.quantityOrdered}
                                    {line.quantityBilled > 0 && (
                                      <> · Billed: {line.quantityBilled}</>
                                    )}
                                  </p>
                                </div>

                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="text-xs text-muted-foreground">
                                    Qty arrived
                                  </span>
                                  <div className="w-24">
                                    <Input
                                      type="number"
                                      min="0"
                                      max={line.remainingToReceive}
                                      step="any"
                                      value={val}
                                      onChange={(e) =>
                                        setLineQty(
                                          line.id,
                                          e.target.value,
                                          line.remainingToReceive
                                        )
                                      }
                                      placeholder="0"
                                      className="h-8 text-right font-mono tabular-nums"
                                    />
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

            {openPos.length > 0 && (
              <div className="space-y-1.5">
                <Label>Receiving Notes (optional)</Label>
                <Textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Condition on arrival, missing/damaged items, warehouse bay..."
                />
              </div>
            )}
          </div>

          {/* Sticky Footer */}
          <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t bg-background/95 px-4 py-3 sm:px-6 sm:py-4 backdrop-blur-sm">
            <div className="text-xs sm:text-sm text-muted-foreground">
              Receiving{" "}
              <span className="font-mono font-semibold text-foreground">
                {selectionSummary.totalItemsQty}
              </span>{" "}
              {selectionSummary.totalItemsQty === 1 ? "item" : "items"} across{" "}
              <span className="font-semibold text-foreground">
                {selectionSummary.touchedPoCount}
              </span>{" "}
              {selectionSummary.touchedPoCount === 1 ? "PO" : "POs"}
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
                disabled={submitting || selectionSummary.touchedPoCount === 0}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {submitting ? (
                  <>
                    <Loader2 className="mr-2 size-4 animate-spin" />
                    Recording...
                  </>
                ) : (
                  "Record Goods Received"
                )}
              </Button>
            </div>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
