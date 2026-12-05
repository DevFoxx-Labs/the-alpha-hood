import { OtpError, type OtpStore, sendOtp, verifyOtp } from "@/lib/auth/otp";
import type { CheckoutDeps } from "@/lib/checkout/service";
import { pickupDays } from "@/lib/collect/service";
import { ONLINE_INVOICE_SERIES } from "@/lib/orders/document-series";
import { cancelOrder, financialYear } from "@/lib/orders/lifecycle";
import type { Order } from "@/lib/orders/store";
import { onDelivered } from "@/lib/loyalty/service";
import { DEFAULT_WAREHOUSE_CODE } from "@/lib/locations/types";
import { resolveLoyalty } from "@/lib/loyalty/store";
import type { LocationStore } from "@/lib/locations/store";
import { notify } from "@/lib/notify/outbox";
import type { SmsAdapter } from "@/lib/notify/sms";
import { securityEvent } from "@/lib/security/log";
import { PosAuthError, type PosContext } from "./auth";
import { firstNameOf, maskMobile } from "./customers";

/**
 * POS-SALE-10 click & collect at the store counter (M7c).
 *
 * 1. **Queue:** the register lists this store's open collect orders (paid, not yet collected).
 * 2. **Ready:** staff pick the items from the shelf (they were taken off the store's stock at checkout) and tap
 *    "Ready" → the customer gets "ready to collect at <store> by <date>" (SMS + email). The pickup window starts.
 * 3. **Handover:** the customer comes in → the cashier opens the order → a code goes to the order's verified phone →
 *    the customer reads it out → "collected". The GST invoice is issued then (online series), the return window
 *    and Hood Coins start like a delivery. A code is bound to that ONE order (it's part of the code's hash).
 * 4. **Not collected** by the last day → cancelled by the system, refunded in full to the original payment, the
 *    units go back on the store's shelf.
 *
 * Only this store's register sees its queue; the counter sees a first name and a masked number, never the address
 * book or the full number.
 */
export interface CollectDeps {
  checkout: CheckoutDeps;
  otp?: OtpStore;
  sms?: SmsAdapter;
}

const ORDER_RE = /^AH[0-9A-Z]{8}$/;
const otpPurpose = (number: string) => `pos-collect:${number}`;
const DAY = 86_400_000;

export interface PickupView {
  number: string;
  state: "to_pick" | "ready";
  customer: { firstName: string | null; maskedPhone: string };
  lines: { title: string; colour: string; size: string; qty: number }[];
  paidAt: string | null;
  readyAt: string | null;
  collectBy: string | null;
  overdue: boolean;
}

const view = (o: Order, now: Date): PickupView => ({
  number: o.number,
  state: o.fulfilment === "packed" ? "ready" : "to_pick",
  customer: { firstName: firstNameOf(o.address.name), maskedPhone: maskMobile(o.address.phone) },
  lines: o.lines.map((l) => ({ title: l.title, colour: l.colour, size: l.size, qty: l.quantity })),
  paidAt: o.confirmedAt,
  readyAt: o.collect?.readyAt ?? null,
  collectBy: o.collect?.collectBy ?? null,
  overdue: !!o.collect?.collectBy && Date.parse(o.collect.collectBy) < now.getTime(),
});

export async function pickupQueue(deps: CollectDeps, ctx: PosContext, now = new Date()): Promise<PickupView[]> {
  return (await deps.checkout.orders.listPickups(ctx.storeCode)).map((o) => view(o, now));
}

/** An open collect order of THIS store (same 404 for unknown / another store's — no probing). */
async function mine(deps: CollectDeps, ctx: PosContext, number: unknown): Promise<Order> {
  const o = typeof number === "string" && ORDER_RE.test(number) ? await deps.checkout.orders.get(number) : null;
  if (!o || !o.collect || o.collect.storeCode !== ctx.storeCode || o.status !== "confirmed") throw new PosAuthError("invalid_input", "No collect order with that number at this store.", 404);
  return o;
}

/** Show the order at the counter (by number: from the customer's email / SMS). */
export async function findPickup(deps: CollectDeps, ctx: PosContext, number: unknown, now = new Date()): Promise<PickupView & { collected: boolean }> {
  const o = await mine(deps, ctx, typeof number === "string" ? number.trim().toUpperCase() : number);
  return { ...view(o, now), collected: o.fulfilment === "delivered" };
}

const istDate = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const safeRef = (s: string) => s.replace(/[^A-Za-z0-9 .-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 30) || "our store";

/** Items picked → "ready"; the pickup window (CLICK_COLLECT_PICKUP_DAYS) starts; the customer is told. */
export async function markReady(deps: CollectDeps, ctx: PosContext, number: unknown, now = new Date()): Promise<PickupView> {
  const first = await mine(deps, ctx, number);
  const updated = await deps.checkout.locks.run(`order:${first.number}`, async () => {
    const o = await mine(deps, ctx, first.number);
    if (o.fulfilment !== "confirmed") throw new PosAuthError("conflict", o.fulfilment === "packed" ? "Already marked ready." : "This order can't be made ready.", 409);
    if (o.hold) throw new PosAuthError("conflict", `On hold: ${o.hold.reason}`, 409);
    const at = now.toISOString();
    const by = new Date(now.getTime() + pickupDays(deps.checkout.env ?? process.env) * DAY).toISOString();
    return (await deps.checkout.orders.update(o.number, (x) => {
      if (x.fulfilment !== "confirmed" || !x.collect) return;
      x.fulfilment = "packed";
      x.collect = { ...x.collect, readyAt: at, collectBy: by };
      x.timeline.push({ status: "packed", at, note: `Ready to collect at ${x.collect.storeName} by ${istDate(by)}` });
    }))!;
  });
  if (updated.fulfilment !== "packed") throw new PosAuthError("conflict", "Try again.", 409);
  await notify(updated.customerId, "order_ready_for_pickup", { orderNumber: updated.number, store: safeRef(updated.collect!.storeName), by: istDate(updated.collect!.collectBy!) });
  return view(updated, now);
}

const otpError = (e: unknown): never => {
  if (e instanceof OtpError) throw new PosAuthError(e.code === "locked" || e.code === "limited" ? "locked" : e.code === "cooldown" ? "conflict" : "invalid_code", e.message, e.code === "cooldown" || e.code === "limited" ? 429 : e.code === "locked" ? 423 : 422);
  throw e;
};

/** Handover step 1: a code to the order's own verified phone (never a number typed at the counter). */
export async function startHandover(deps: CollectDeps, ctx: PosContext, number: unknown, now = Date.now()) {
  const o = await mine(deps, ctx, number);
  if (o.fulfilment !== "packed") throw new PosAuthError("conflict", o.fulfilment === "delivered" ? "Already collected." : "Mark it ready first (pick the items).", 409);
  const customer = await deps.checkout.customers.get(o.customerId);
  if (!customer?.phone || customer.phone.startsWith("erased:")) throw new PosAuthError("conflict", "This order's customer has no verified mobile. Ask head office.", 409);
  try {
    const sent = await sendOtp(customer.phone, { store: deps.otp, sms: deps.sms, now, purpose: otpPurpose(o.number) });
    return { challengeId: sent.challengeId, maskedPhone: maskMobile(customer.phone), expiresInSeconds: sent.expiresInSeconds, ...(sent.demoCode ? { demoCode: sent.demoCode } : {}) };
  } catch (e) {
    return otpError(e);
  }
}

/**
 * Handover step 2: the customer reads out the code → collected. Exactly once (conditional on still "ready" under
 * the order lock); the invoice number is taken only on that one successful change.
 */
export async function completeHandover(deps: CollectDeps, ctx: PosContext, input: { number: unknown; challengeId: unknown; code: unknown }, now = new Date()) {
  const o = await mine(deps, ctx, input.number);
  if (typeof input.challengeId !== "string" || input.challengeId.length > 64 || typeof input.code !== "string") throw new PosAuthError("invalid_code", "That code is incorrect or has expired.", 422);
  let phone: string;
  try {
    phone = await verifyOtp(input.challengeId, input.code, { store: deps.otp, now: now.getTime(), purpose: otpPurpose(o.number) });
  } catch (e) {
    return otpError(e);
  }
  const customer = await deps.checkout.customers.get(o.customerId);
  if (!customer || customer.phone !== phone) {
    securityEvent("collect_code_mismatch", { order: o.number, store: ctx.storeCode });
    throw new PosAuthError("invalid_code", "That code is incorrect or has expired.", 422);
  }
  const done = await deps.checkout.locks.run(`order:${o.number}`, async () => {
    const cur = await mine(deps, ctx, o.number);
    if (cur.fulfilment !== "packed") throw new PosAuthError("conflict", cur.fulfilment === "delivered" ? "Already collected." : "This order isn't ready.", 409);
    const at = now.toISOString();
    const invoice = cur.invoice ?? { number: await deps.checkout.orders.nextDocumentNumber(ONLINE_INVOICE_SERIES, financialYear(now)), issuedAt: at };
    let changed = false;
    const saved = await deps.checkout.orders.update(cur.number, (x) => {
      if (x.fulfilment !== "packed" || !x.collect) return;
      changed = true;
      x.fulfilment = "delivered";
      x.deliveredAt = at;
      x.invoice = x.invoice ?? invoice;
      x.collect = { ...x.collect, collectedAt: at, handedOverBy: ctx.staff.id };
      x.timeline.push({ status: "delivered", at, note: `Collected at ${x.collect.storeName}` });
    });
    if (!changed || !saved) throw new PosAuthError("conflict", "Already collected.", 409);
    return saved;
  });
  await notify(done.customerId, "order_collected", { orderNumber: done.number });
  // LOY-01: coins are earned like a delivery (spendable after the return window).
  await onDelivered(done, deps.checkout.loyalty ?? resolveLoyalty());
  return { number: done.number, invoice: done.invoice!.number, collectedAt: done.collect!.collectedAt };
}

/**
 * Cron: ready orders not collected by their last day → cancelled by the system, refunded in full, units back on the
 * store's shelf (the one cancel service). Returns how many were cancelled.
 */
export async function expireUncollected(deps: CollectDeps & { locations: Pick<LocationStore, "list"> }, now = new Date()): Promise<number> {
  let n = 0;
  // Every store — also one that has since stopped click & collect (its open orders still need clearing).
  const stores = (await deps.locations.list()).filter((l) => l.code !== DEFAULT_WAREHOUSE_CODE);
  for (const s of stores) {
    for (const o of await deps.checkout.orders.listPickups(s.code)) {
      if (o.fulfilment !== "packed" || !o.collect?.collectBy || Date.parse(o.collect.collectBy) >= now.getTime()) continue;
      try {
        await cancelOrder(deps.checkout, null, o.number, now, { staff: "system", reason: "not collected from the store in time" });
        n++;
      } catch {
        // Collected or cancelled in the meantime — nothing to do.
      }
    }
  }
  return n;
}
