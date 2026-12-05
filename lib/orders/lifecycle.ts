import { onDelivered } from "@/lib/loyalty/service";
import { ONLINE_INVOICE_SERIES } from "./document-series";
import { resolveLoyalty } from "@/lib/loyalty/store";
import { queueRefund } from "@/lib/analytics/server";
import { randomBytes } from "node:crypto";
import { type CheckoutDeps, stockDeps, tenderDeps } from "@/lib/checkout/service";
import { restockOrder } from "./stock-source";
import { releaseTenders } from "@/lib/wallet/tenders";
import { notify, type Template } from "@/lib/notify/outbox";
import type { FulfilmentStatus, Order, Refund } from "./store";

/**
 * ORD-01 fulfilment state machine + ORD-04 customer cancellation. Transitions are checked against an
 * allow-list (never `cancelled → shipped`) and applied under the order lock. Courier webhooks / admin (M7)
 * call `advanceFulfilment`; customers call `cancelOrder`.
 */
export const TRANSITIONS: Record<FulfilmentStatus, FulfilmentStatus[]> = {
  placed: ["confirmed", "cancelled"],
  confirmed: ["packed", "cancelled"],
  packed: ["shipped"],
  shipped: ["out_for_delivery", "delivered", "rto"],
  out_for_delivery: ["delivered", "rto"],
  delivered: ["returned"],
  cancelled: [],
  rto: [],
  returned: [],
};

/** ORD-04: customers can cancel until the order is packed. */
export function canCustomerCancel(o: Pick<Order, "status" | "fulfilment">): boolean {
  return o.status === "confirmed" && o.fulfilment === "confirmed";
}

export class OrderActionError extends Error {
  constructor(
    public readonly code: "order_not_found" | "invalid_transition" | "not_cancellable",
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "OrderActionError";
  }
}

const NOTIFY: Partial<Record<FulfilmentStatus, Template>> = {
  packed: "order_packed",
  shipped: "order_shipped",
  out_for_delivery: "order_out_for_delivery",
  delivered: "order_delivered",
  cancelled: "order_cancelled",
};

/** Indian financial year label for a date, e.g. 2026-27 (April–March). */
export function financialYear(d: Date): string {
  const ist = new Date(d.getTime() + 330 * 60_000);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** Sum paid by the customer through the gateway (succeeded attempts). */
export function capturedAmount(o: Order): number {
  return o.attempts.filter((a) => a.status === "succeeded").reduce((n, a) => n + a.amount, 0);
}

export function refundedAmount(o: Order): number {
  // Cash back to the customer (gateway source or UPI payout) — wallet refunds are tracked separately.
  return o.refunds.filter((r) => r.to === "source" || r.to === "upi" || r.to === "store_cash").reduce((n, r) => n + r.amount, 0);
}

export async function advanceFulfilment(deps: CheckoutDeps, orderNumber: string, to: FulfilmentStatus, now = new Date()): Promise<Order> {
  return deps.locks.run(`order:${orderNumber}`, async () => {
    const order = await deps.orders.get(orderNumber);
    if (!order || order.status !== "confirmed") throw new OrderActionError("order_not_found", "Order not found.", 404);
    if (!TRANSITIONS[order.fulfilment].includes(to)) {
      throw new OrderActionError("invalid_transition", `Can't move an order from ${order.fulfilment} to ${to}.`, 409);
    }
    if (to === "cancelled") throw new OrderActionError("invalid_transition", "Use cancelOrder for cancellations.", 409);
    if (to === "packed" && order.hold) throw new OrderActionError("invalid_transition", `Order is on hold: ${order.hold.reason}`, 409);
    // M7c: a click & collect order is made ready and handed over at its store's counter (OTP), never shipped.
    if (order.collect) throw new OrderActionError("invalid_transition", `Collect order — the store ${order.collect.storeCode} marks it ready and hands it over at the counter.`, 409);

    const at = now.toISOString();
    let tracking = order.tracking;
    let invoice = order.invoice;
    if (to === "shipped") {
      tracking = await deps.shipping.createShipment(order.number);
      // GST invoice is issued at dispatch with a consecutive number in the financial year (CHK-10).
      invoice ??= { number: await deps.orders.nextDocumentNumber(ONLINE_INVOICE_SERIES, financialYear(now)), issuedAt: at };
    }
    if (to === "rto") {
      await deps.customers.recordRto(order.customerId);
      await deps.commerce.inventory.restock(`rto:${order.number}`, order.lines.map((l) => ({ productId: l.productId, size: l.size, quantity: l.quantity })));
    }
    const updated = await deps.orders.update(order.number, (o) => {
      o.fulfilment = to;
      o.timeline.push({ status: to, at });
      o.tracking = tracking;
      o.invoice = invoice;
      if (to === "delivered") o.deliveredAt = at;
    });
    const template = NOTIFY[to];
    if (template) await notify(order.customerId, template, { orderNumber: order.number });
    // LOY-01/02: coins and the referral reward are earned on delivery, spendable after the return window.
    if (to === "delivered") await onDelivered(updated!, deps.loyalty ?? resolveLoyalty());
    return updated!;
  });
}

/**
 * ORD-04 cancellation by the customer (before packing). Stock goes back; prepaid orders are refunded in full
 * to the original method (idempotent reference `cancel:<order>`); COD orders have nothing to refund.
 */
export async function cancelOrder(
  deps: CheckoutDeps,
  customerId: string | null,
  orderNumber: string,
  now = new Date(),
  by: { staff: string; reason: string } | null = null,
): Promise<Order> {
  return deps.locks.run(`order:${orderNumber}`, async () => {
    const order = await deps.orders.get(orderNumber);
    // Customers: their own order, before packing. Staff (ADM-03): any confirmed order not yet shipped.
    if (!order || (by === null && order.customerId !== customerId)) throw new OrderActionError("order_not_found", "Order not found.", 404);
    const allowed = by ? order.status === "confirmed" && (order.fulfilment === "confirmed" || order.fulfilment === "packed") : canCustomerCancel(order);
    if (!allowed) {
      throw new OrderActionError("not_cancellable", "This order can no longer be cancelled. You can return it after delivery.", 409);
    }

    await restockOrder(stockDeps(deps), `cancel:${order.number}`, order, now);

    const refunds: Refund[] = [];
    const paid = capturedAmount(order) - refundedAmount(order);
    if (order.paymentMethod !== "cod" && paid > 0) {
      const attempt = order.attempts.find((a) => a.status === "succeeded")!;
      const reference = `cancel:${order.number}`;
      const { refundId } = await deps.gateway.refund(attempt.paymentId, paid, reference);
      refunds.push({ id: refundId, reference, amount: paid, to: "source", status: "processing", createdAt: now.toISOString() });
    }
    // CHK-05: coins / gift card / store credit used on this order go straight back (idempotent per hold).
    const tenderRows: Refund[] = [];
    if (order.tenders && order.tenderHold?.held) {
      await releaseTenders(tenderDeps(deps), order, now);
      const t = order.tenders;
      const row = (to: Refund["to"], amount: number, k: string): Refund => ({ id: newId("RF"), reference: `cancel:${order.number}:tender:${k}`, amount, to, status: "completed", createdAt: now.toISOString() });
      if (t.coins > 0) tenderRows.push(row("coins", t.coins * 100, "coins"));
      if (t.giftCard) tenderRows.push(row("gift_card", t.giftCard.amount, "gift"));
      if (t.storeCredit > 0) tenderRows.push(row("store_credit", t.storeCredit, "credit"));
    }

    const updated = await deps.orders.update(order.number, (o) => {
      o.fulfilment = "cancelled";
      o.timeline.push({ status: "cancelled", at: now.toISOString(), note: by ? `Cancelled by The Alpha Hood: ${by.reason}` : "Cancelled by you" });
      o.hold = null;
      if (tenderRows.length) {
        o.tenderHold = { seq: o.tenderHold!.seq, held: false };
        for (const r of tenderRows) if (!o.refunds.some((x) => x.reference === r.reference)) o.refunds.push(r);
        o.timeline.push({ status: "refund", at: now.toISOString(), note: "Coins, gift card and store credit returned to your account" });
      }
      for (const r of refunds) {
        if (!o.refunds.some((x) => x.reference === r.reference)) {
          o.refunds.push(r);
          o.timeline.push({ status: "refund", at: now.toISOString(), note: "Full refund to your original payment method" });
        }
      }
    });
    for (const r of refunds) queueRefund(order, r.amount, r.reference);
    await notify(order.customerId, "order_cancelled", { orderNumber: order.number });
    if (refunds.length) await notify(order.customerId, "refund_initiated", { orderNumber: order.number });
    return updated!;
  });
}

export function newId(prefix: string): string {
  return `${prefix}${randomBytes(5).toString("hex").toUpperCase()}`;
}
