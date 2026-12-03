import { randomBytes } from "node:crypto";
import type { PaymentGateway } from "@/lib/payments/gateway";
import { PosAuthError, type PosContext } from "./auth";
import { type PaymentStore, type PosPayment } from "./records-store";
import { authoriseCounterDiscount, completeSale, counterParties, quoteBag, type SaleDeps } from "./sale";
import { parseBag, parseTenders, SALE_KEY_RE, SaleInputError, settle } from "./sale-types";
import { shiftIsStale } from "./shift-types";

/**
 * POS-PAY-02 UPI dynamic QR at the counter. The register asks for a QR for what's left after any card / UPI-on-machine
 * tenders; the customer scans it; the bill is made ONLY when the gateway says the payment succeeded for that exact
 * amount. If the bill then can't be made (stock gone, price changed, shift closed), the payment is refunded at once.
 * The cashier can never mark UPI as paid. Polling is the confirmation path here (webhook: known gap).
 */
export interface UpiDeps extends SaleDeps {
  payments: PaymentStore;
  gateway: PaymentGateway;
}

export const UPI_QR_TTL_MS = 10 * 60_000;
export const PAYMENT_ID_RE = /^upi_[a-f0-9]{20}$/;

/** What the register sees: never the gateway's internal details beyond the QR and the state. */
export const paymentView = (p: PosPayment) => ({ id: p.id, amount: p.amount, total: p.total, qr: p.status === "pending" ? p.qr : null, status: p.status, saleId: p.saleId, note: p.note, expiresAt: p.expiresAt });

async function mine(deps: UpiDeps, ctx: PosContext, id: unknown): Promise<PosPayment> {
  const p = typeof id === "string" && PAYMENT_ID_RE.test(id) ? await deps.payments.get(id) : null;
  if (!p || p.deviceId !== ctx.device.id) throw new PosAuthError("invalid_input", "Payment not found.", 404);
  return p;
}

async function save(deps: UpiDeps, p: PosPayment, patch: Partial<PosPayment>): Promise<PosPayment> {
  const next = { ...p, ...patch, version: p.version + 1 };
  const saved = await deps.payments.update(p.id, p.version, next);
  return saved ?? (await deps.payments.get(p.id)) ?? p; // someone else moved it on: return the latest
}

export async function startUpiQr(deps: UpiDeps, ctx: PosContext, input: { key: unknown; lines: unknown; tenders: unknown; customer?: unknown; buyer?: unknown; coupon?: unknown; adjustments?: unknown; approver?: unknown }, now = new Date()): Promise<PosPayment> {
  if (!deps.gateway.createQrPayment) throw new PosAuthError("not_ready", "UPI QR isn't set up for this payment gateway yet. Use the card / UPI machine.", 409);
  try {
    if (typeof input.key !== "string" || !SALE_KEY_RE.test(input.key)) throw new SaleInputError("Missing sale key. Reload the register.");
    if (await deps.sales.byKey(ctx.device.id, input.key)) throw new PosAuthError("conflict", "This bag is already billed.", 409);
    const open = await deps.payments.byKey(ctx.device.id, input.key);
    if (open && open.status === "pending" && Date.parse(open.expiresAt) > now.getTime()) return open; // same QR again
    const shift = await deps.shifts.openFor(ctx.device.id);
    if (!shift) throw new PosAuthError("conflict", "Open a shift before selling.", 409);
    if (shiftIsStale(shift, now)) throw new PosAuthError("conflict", `This shift is from ${shift.businessDate}. Close it and open a new one.`, 409);
    const lines = parseBag(input.lines);
    const raw = Array.isArray(input.tenders) ? input.tenders : [];
    const tenders = raw.length ? parseTenders(raw) : [];
    if (tenders.some((t) => t.type === "cash")) throw new SaleInputError("UPI QR can't be combined with cash on one bill.");
    // Hood Coins / store credit / gift card are taken when the bill is made; with UPI QR that happens later, so the
    // register uses them only with cash / card / UPI on the machine (no "paid by QR but the coins are gone" case).
    if (tenders.some((t) => t.type === "coins" || t.type === "store_credit" || t.type === "gift_card" || t.type === "exchange")) throw new SaleInputError("Hood Coins, store credit and gift cards can't be combined with UPI QR — use the UPI machine or cash for the rest.");
    const parties = await counterParties(deps, ctx, input, now);
    const q = await quoteBag(deps, ctx, { lines, coupon: input.coupon, adjustments: input.adjustments, customer: input.customer }, now);
    const { totals } = q;
    if (q.coupon && !q.coupon.ok) throw new SaleInputError(q.coupon.reason ?? "That coupon can't be used on this bill.");
    const approverId = q.manual ? (await authoriseCounterDiscount(deps, ctx, q.manual, input.approver, now)) : null;
    const others = tenders.reduce((n, t) => n + (t.type === "card" || t.type === "upi_edc" ? t.amount : 0), 0);
    const amount = totals.total - others;
    if (amount <= 0) throw new SaleInputError("Card / UPI on the machine already cover the bill.");
    settle(totals.total, [...tenders, { type: "upi_qr", amount, paymentId: "check" }]); // the same limits as the final bill
    const id = `upi_${randomBytes(10).toString("hex")}`;
    const expiresAt = new Date(now.getTime() + UPI_QR_TTL_MS);
    const qr = await deps.gateway.createQrPayment({ reference: id, amount, expiresAt });
    return await deps.payments.create({
      id,
      deviceId: ctx.device.id,
      storeCode: ctx.storeCode,
      shiftId: shift.id,
      staffId: ctx.staff.id,
      key: input.key,
      lines,
      tenders: tenders as PosPayment["tenders"],
      amount,
      total: totals.total,
      customer: parties.customer,
      buyer: parties.buyer,
      coupon: typeof input.coupon === "string" && input.coupon ? input.coupon : null,
      adjustments: input.adjustments ?? null,
      approverId,
      paymentId: qr.paymentId,
      qr: qr.qr,
      status: "pending",
      saleId: null,
      note: "",
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      version: 1,
    });
  } catch (e) {
    if (e instanceof SaleInputError) throw new PosAuthError("invalid_input", e.message, 422);
    throw e;
  }
}

/**
 * Asks the gateway about the QR. Paid → the bill is made (same sale key: a second check returns the same bill).
 * Paid but the bill can't be made → refunded to the customer's UPI at once (or flagged `refund_due` for the owner).
 */
export async function checkUpiQr(deps: UpiDeps, ctx: PosContext, id: unknown, now = new Date()): Promise<PosPayment> {
  let p = await mine(deps, ctx, id);
  if (p.status !== "pending") return p;
  const status = await deps.gateway.fetchStatus(p.paymentId);
  if (!status || status.status === "pending") return Date.parse(p.expiresAt) <= now.getTime() ? save(deps, p, { status: "expired", note: "The QR expired before it was paid." }) : p;
  if (status.status === "failed") return save(deps, p, { status: "failed", note: "The customer's UPI payment failed." });
  let problem: string;
  if (status.amount === p.amount) {
    try {
      const { sale } = await completeSale(deps, ctx, { key: p.key, lines: p.lines, tenders: p.tenders, coupon: p.coupon ?? undefined, adjustments: p.adjustments ?? undefined }, now, { upiQr: { paymentId: p.paymentId, amount: p.amount }, customer: p.customer ?? null, buyer: p.buyer ?? null, approverId: p.approverId ?? null });
      return save(deps, p, { status: "completed", saleId: sale.id, note: "" });
    } catch (e) {
      if (!(e instanceof PosAuthError)) throw e;
      problem = e.message;
    }
  } else problem = "The amount paid doesn't match the QR.";
  // Paid but no bill: give the money back (idempotent per payment).
  p = await deps.payments.get(p.id) ?? p;
  if (p.status !== "pending") return p;
  try {
    await deps.gateway.refund(p.paymentId, status.amount, `pos-upi-refund:${p.id}`);
    return save(deps, p, { status: "refunded", note: `Refunded to the customer: ${problem}` });
  } catch {
    return save(deps, p, { status: "refund_due", note: `Paid but not billed — refund it to the customer from the gateway dashboard. ${problem}` });
  }
}

/** The cashier gives up on the QR (customer changed their mind). A payment that already went through is still billed. */
export async function cancelUpiQr(deps: UpiDeps, ctx: PosContext, id: unknown, now = new Date()): Promise<PosPayment> {
  const p = await checkUpiQr(deps, ctx, id, now);
  return p.status === "pending" ? save(deps, p, { status: "cancelled", note: "Cancelled at the register." }) : p;
}
