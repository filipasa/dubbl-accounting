import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  purchaseOrder,
  purchaseOrderLine,
  bill,
  billLine,
  billPurchaseOrder,
  organization,
} from "@/lib/db/schema";
import { eq, and, inArray, desc } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { requireRole } from "@/lib/api/require-role";
import { handleError, validationError } from "@/lib/api/response";
import { notDeleted } from "@/lib/db/soft-delete";
import { logAudit } from "@/lib/api/audit";
import { getNextNumber } from "@/lib/api/numbering";
import { decimalToMinorUnits } from "@/lib/money";
import {
  derivePurchaseOrderStatusAfterBilling,
  resolveConvertLineAllocations,
} from "@/lib/api/procurement";
import { z } from "zod";

const shipmentItemSchema = z.object({
  purchaseOrderId: z.string().uuid(),
  purchaseOrderLineId: z.string().uuid(),
  quantity: z.number().positive(),
  unitPrice: z.number().min(0).optional(),
});

const createShipmentBillSchema = z.object({
  contactId: z.string().uuid(),
  issueDate: z.string().min(1),
  dueDate: z.string().min(1),
  reference: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  freightDescription: z.string().nullable().optional(),
  freightAmount: z.number().min(0).optional(),
  items: z.array(shipmentItemSchema).min(1),
});

export async function GET(request: Request) {
  try {
    const ctx = await getAuthContext(request);
    const url = new URL(request.url);
    const contactId = url.searchParams.get("contactId");

    if (!contactId) {
      return NextResponse.json(
        { error: "contactId query parameter is required" },
        { status: 400 }
      );
    }

    const openPos = await db.query.purchaseOrder.findMany({
      where: and(
        eq(purchaseOrder.organizationId, ctx.organizationId),
        eq(purchaseOrder.contactId, contactId),
        inArray(purchaseOrder.status, ["sent", "partial", "received"]),
        notDeleted(purchaseOrder.deletedAt)
      ),
      with: {
        lines: {
          orderBy: (l, { asc }) => [asc(l.sortOrder)],
        },
      },
      orderBy: [desc(purchaseOrder.issueDate), desc(purchaseOrder.createdAt)],
    });

    const result = openPos
      .map((po) => {
        const unbilledLines = po.lines
          .filter((l) => l.quantity - l.quantityBilled > 0)
          .map((l) => ({
            id: l.id,
            description: l.description,
            quantityOrdered: l.quantity / 100,
            quantityBilled: l.quantityBilled / 100,
            quantityReceived: l.quantityReceived / 100,
            remainingQuantity: (l.quantity - l.quantityBilled) / 100,
            unitPrice: l.unitPrice,
            taxAmount: l.taxAmount,
            amount: l.amount,
          }));
        return {
          id: po.id,
          poNumber: po.poNumber,
          reference: po.reference,
          supplierReference: po.supplierReference,
          issueDate: po.issueDate,
          deliveryDate: po.deliveryDate,
          status: po.status,
          currencyCode: po.currencyCode,
          lines: unbilledLines,
        };
      })
      .filter((po) => po.lines.length > 0);

    return NextResponse.json({ purchaseOrders: result });
  } catch (err) {
    return handleError(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:bills");

    const body = await request.json();
    const parsed = createShipmentBillSchema.parse(body);

    const poIds = Array.from(new Set(parsed.items.map((i) => i.purchaseOrderId)));

    const pos = await db.query.purchaseOrder.findMany({
      where: and(
        eq(purchaseOrder.organizationId, ctx.organizationId),
        eq(purchaseOrder.contactId, parsed.contactId),
        inArray(purchaseOrder.id, poIds),
        notDeleted(purchaseOrder.deletedAt)
      ),
      with: {
        lines: {
          orderBy: (l, { asc }) => [asc(l.sortOrder)],
        },
      },
    });

    if (pos.length !== poIds.length) {
      return validationError(
        "One or more selected purchase orders were not found for this supplier."
      );
    }

    const poById = new Map(pos.map((p) => [p.id, p]));
    const lineById = new Map<
      string,
      { po: (typeof pos)[number]; line: (typeof pos)[number]["lines"][number] }
    >();

    for (const po of pos) {
      if (po.status === "draft" || po.status === "void" || po.status === "closed") {
        return validationError(
          `${po.poNumber} cannot be billed in its current status (${po.status}).`
        );
      }
      for (const l of po.lines) {
        lineById.set(l.id, { po, line: l });
      }
    }

    const org = await db.query.organization.findFirst({
      where: eq(organization.id, ctx.organizationId),
      columns: { defaultCurrency: true },
    });
    const currencyCode = pos[0]?.currencyCode || org?.defaultCurrency || "GBP";

    type ResolvedItem = {
      po: (typeof pos)[number];
      poLine: (typeof pos)[number]["lines"][number];
      qtyScaled: number;
      unitPriceMinor: number;
    };

    const resolvedItems: ResolvedItem[] = [];
    const seenLineIds = new Set<string>();

    for (const item of parsed.items) {
      if (seenLineIds.has(item.purchaseOrderLineId)) {
        return validationError("Duplicate purchase order line submitted.");
      }
      seenLineIds.add(item.purchaseOrderLineId);

      const entry = lineById.get(item.purchaseOrderLineId);
      if (!entry || entry.po.id !== item.purchaseOrderId) {
        return validationError(
          `PO line ${item.purchaseOrderLineId} does not belong to the specified purchase order.`
        );
      }

      const qtyScaled = Math.round(item.quantity * 100);
      if (qtyScaled <= 0) continue;

      const remaining = entry.line.quantity - entry.line.quantityBilled;
      if (qtyScaled > remaining) {
        return validationError(
          `Shipped qty (${item.quantity}) exceeds remaining qty (${remaining / 100}) on ${entry.po.poNumber} — "${entry.line.description}".`
        );
      }

      const unitPriceMinor =
        item.unitPrice !== undefined
          ? decimalToMinorUnits(item.unitPrice, currencyCode)
          : entry.line.unitPrice;

      resolvedItems.push({
        po: entry.po,
        poLine: entry.line,
        qtyScaled,
        unitPriceMinor,
      });
    }

    if (resolvedItems.length === 0) {
      return validationError("Select at least one shipped item with quantity > 0.");
    }

    const allocations = await resolveConvertLineAllocations(
      ctx.organizationId,
      resolvedItems.map((it) => ({
        purchaseOrderLineId: it.poLine.id,
        quantity: it.poLine.quantity,
        quantityReceived: it.poLine.quantityReceived,
        quantityBilled: it.poLine.quantityBilled,
        quantityToBill: it.qtyScaled,
      }))
    );

    const billNumber = await getNextNumber(
      ctx.organizationId,
      "bill",
      "bill_number",
      "BILL"
    );

    const result = await db.transaction(async (tx) => {
      const billLinesToInsert: Array<{
        description: string;
        quantity: number;
        unitPrice: number;
        accountId: string | null;
        taxRateId: string | null;
        taxAmount: number;
        amount: number;
        inventoryItemId: string | null;
        warehouseId: string | null;
        goodsReceiptLineId: string | null;
        sortOrder: number;
      }> = [];

      let sortOrder = 0;

      for (const it of resolvedItems) {
        const poTag =
          it.po.reference && it.po.reference !== it.po.poNumber
            ? `[${it.po.poNumber} · ${it.po.reference}]`
            : `[${it.po.poNumber}]`;
        const lineDesc = `${poTag} ${it.poLine.description}`;

        const lineQtyRatio =
          it.poLine.quantity > 0 ? it.qtyScaled / it.poLine.quantity : 1;
        const lineAmount = Math.round(it.unitPriceMinor * (it.qtyScaled / 100));
        const lineTax = Math.round(it.poLine.taxAmount * lineQtyRatio);

        const slices = allocations.get(it.poLine.id) ?? [
          { goodsReceiptLineId: null, quantityX100: it.qtyScaled },
        ];

        let amountAllocated = 0;
        let taxAllocated = 0;

        slices.forEach((slice, si) => {
          const isLast = si === slices.length - 1;
          const amount = isLast
            ? lineAmount - amountAllocated
            : Math.round(it.unitPriceMinor * (slice.quantityX100 / 100));
          const taxAmount = isLast
            ? lineTax - taxAllocated
            : Math.round((lineTax * slice.quantityX100) / it.qtyScaled);
          amountAllocated += amount;
          taxAllocated += taxAmount;

          billLinesToInsert.push({
            description: lineDesc,
            quantity: slice.quantityX100,
            unitPrice: it.unitPriceMinor,
            accountId: it.poLine.accountId,
            taxRateId: it.poLine.taxRateId,
            taxAmount,
            amount,
            inventoryItemId: it.poLine.inventoryItemId,
            warehouseId: it.poLine.warehouseId,
            goodsReceiptLineId: slice.goodsReceiptLineId,
            sortOrder: sortOrder++,
          });
        });
      }

      if (parsed.freightAmount && parsed.freightAmount > 0) {
        const freightMinor = decimalToMinorUnits(parsed.freightAmount, currencyCode);
        billLinesToInsert.push({
          description: parsed.freightDescription?.trim() || "Delivery / Freight",
          quantity: 100,
          unitPrice: freightMinor,
          accountId: resolvedItems[0]?.poLine.accountId ?? null,
          taxRateId: null,
          taxAmount: 0,
          amount: freightMinor,
          inventoryItemId: null,
          warehouseId: null,
          goodsReceiptLineId: null,
          sortOrder: sortOrder++,
        });
      }

      const subtotal = billLinesToInsert.reduce((s, l) => s + l.amount, 0);
      const taxTotal = billLinesToInsert.reduce((s, l) => s + l.taxAmount, 0);
      const total = subtotal + taxTotal;

      const touchedPoNumbers = Array.from(
        new Set(resolvedItems.map((it) => it.po.poNumber))
      );
      const defaultNotes = `Combined shipment bill from ${touchedPoNumbers.join(", ")}`;
      const combinedNotes = parsed.notes?.trim()
        ? `${parsed.notes.trim()}\n${defaultNotes}`
        : defaultNotes;

      const [createdBill] = await tx
        .insert(bill)
        .values({
          organizationId: ctx.organizationId,
          contactId: parsed.contactId,
          billNumber,
          issueDate: parsed.issueDate,
          dueDate: parsed.dueDate,
          reference: parsed.reference?.trim() || touchedPoNumbers.join(", "),
          notes: combinedNotes,
          subtotal,
          taxTotal,
          total,
          amountPaid: 0,
          amountDue: total,
          currencyCode,
          createdBy: ctx.userId,
        })
        .returning();

      await tx.insert(billLine).values(
        billLinesToInsert.map((l) => ({
          billId: createdBill.id,
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          accountId: l.accountId,
          taxRateId: l.taxRateId,
          taxAmount: l.taxAmount,
          amount: l.amount,
          inventoryItemId: l.inventoryItemId,
          warehouseId: l.warehouseId,
          goodsReceiptLineId: l.goodsReceiptLineId,
          sortOrder: l.sortOrder,
        }))
      );

      // Update each PO line's quantityBilled only (physical receipt is tracked
      // separately in Goods Received when the delivery arrives).
      for (const it of resolvedItems) {
        const newBilled = it.poLine.quantityBilled + it.qtyScaled;
        await tx
          .update(purchaseOrderLine)
          .set({
            quantityBilled: newBilled,
          })
          .where(eq(purchaseOrderLine.id, it.poLine.id));
      }

      // Link each touched PO in bill_purchase_order and recompute PO status
      const updatedPurchaseOrders: Array<{
        id: string;
        poNumber: string;
        status: string;
      }> = [];

      for (const poId of poIds) {
        const po = poById.get(poId)!;
        await tx
          .insert(billPurchaseOrder)
          .values({ billId: createdBill.id, purchaseOrderId: po.id })
          .onConflictDoNothing();

        const updatedLines = po.lines.map((l) => {
          const it = resolvedItems.find((x) => x.poLine.id === l.id);
          return {
            quantity: l.quantity,
            quantityBilled: l.quantityBilled + (it?.qtyScaled ?? 0),
          };
        });
        const newStatus = derivePurchaseOrderStatusAfterBilling(updatedLines);

        const [updatedPo] = await tx
          .update(purchaseOrder)
          .set({
            status: newStatus,
            convertedBillId: po.convertedBillId ?? createdBill.id,
            updatedAt: new Date(),
          })
          .where(eq(purchaseOrder.id, po.id))
          .returning();

        updatedPurchaseOrders.push({
          id: updatedPo.id,
          poNumber: updatedPo.poNumber,
          status: updatedPo.status,
        });
      }

      return { bill: createdBill, updatedPurchaseOrders };
    });

    logAudit({
      ctx,
      action: "create_shipment_bill",
      entityType: "bill",
      entityId: result.bill.id,
      changes: {
        billNumber: result.bill.billNumber,
        purchaseOrders: result.updatedPurchaseOrders.map((p) => p.poNumber),
      },
      request,
    });

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleError(err);
  }
}
