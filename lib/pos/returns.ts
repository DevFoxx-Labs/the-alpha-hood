import { randomBytes } from "node:crypto";
import { CLUB } from "@/lib/loyalty/config";
import { financialYear } from "@/lib/orders/lifecycle";
import type { PaymentGateway } from "@/lib/payments/gateway";
import { RETURN_RULES } from "@/lib/returns/rules";
import { approve, PosAuthError, type PosContext } from "./auth";
import { posCan } from "./permissions";
import { type ReturnBuild, ReturnBillError, type PosReturnStore } from "./return-store";
import { allocateRefund, CASH_REFUND_LIMIT, creditPrefix, exchangeOwner, parseReturnLines, planReturnLines, POS_RETURN_REASONS, type PosReturn, type PosReturnReason, type RefundPart, ReturnInputError } from "./return-types";
import { completeSale, quoteBag, type SaleDeps } from "./sale";
import { INTERNAL_KEY_PREFIX, isReservedKey, parseTenders, SaleInputError, settle } from "./sale-types";
import { attachedCustomer } from "./customers";
import type { PosSale } from "./sale-types";
import { istDate, shiftIsStale } from "./shift-types";

/**
 * POS-M3a returns at the counter with the bill (POS-RET-01/03/04/06) — the one service the register calls.
 *
 * - Same store only, within the return window (7 days; 30 for Alpha Club members — RETURN_RULES / CLUB), never the
 *   hygiene / final-sale categories, never more than is left on each line (the bill row is locked).
 * - Money back the way it was paid, in the same shares (cash → cash from the drawer; card / UPI on the machine →
 *   refunded on the machine by the cashier, who confirms it; UPI QR → refunded through the gateway by the server; coins /
 *   store credit / gift card → back to them). Or all to the attached customer's store credit.
 * - Cash back above ₹2,000 needs a store lead (their PIN, never the cashier's own).
 * - Every return is a GST credit note with its own gap-free series per store, referencing the bill.
 * - Sellable items go back into this store's stock; damaged ones don't (reported as damaged).
 */
export interface ReturnDeps extends SaleDeps {
  returns: PosReturnStore;
  gateway?: PaymentGateway;
}

const KEY_RE = /^[A-Za-z0-9-]{16,64}$/;
const BILL_RE = /^[A-Z][A-Z0-9]{1,3}\/\d{4}\/\d{6}$/;

/** POS-RET-01: a bill of THIS store by its number (receipt barcode) — with what can still come back. */
export async function findBill(deps: ReturnDeps, ctx: PosContext, raw: unknown, now = new Date()) {
  const number = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  const sale = BILL_RE.test(number) ? await deps.sales.byNumber(number) : null;
  if (!sale || sale.storeCode !== ctx.storeCode) throw new PosAuthError("invalid_input", "Bill not found at this store.", 404);
  return { sale, eligibility: await eligibility(deps, sale, now) };
}

async function windowDays(deps: ReturnDeps, sale: PosSale): Promise<number> {
  const member = sale.customer && deps.wallet ? await deps.wallet.loyalty.getMember(sale.customer.id) : null;
  return member ? CLUB.memberReturnWindowDays : RETURN_RULES.windowDays;
}

async function eligibility(deps: ReturnDeps, sale: PosSale, now: Date) {
  if (sale.status !== "completed") return { open: false, reason: "This bill was voided.", closesAt: null, lines: [] as { line: number; left: number; reason: string | null }[] };
  const days = await windowDays(deps, sale);
  const closes = Date.parse(sale.createdAt) + days * 86_400_000;
  const closesAt = new Date(closes).toISOString();
  if (now.getTime() > closes) return { open: false, reason: `The ${days}-day return window has closed.`, closesAt, lines: [] };
  const products = await Promise.all(sale.lines.map((l) => deps.commerce.getProductById(l.productId)));
  const lines = sale.lines.map((l, i) => {
    const left = l.qty - (sale.returned?.[String(i)] ?? 0);
    if (RETURN_RULES.nonReturnableCategories.includes(products[i]?.category ?? "")) return { line: i, left: 0, reason: "Not returnable for hygiene reasons." };
    return { line: i, left: Math.max(0, left), reason: left > 0 ? null : "Already returned." };
  });
  return { open: lines.some((l) => l.left > 0), reason: null, closesAt, lines };
}

type ReturnTo = "original" | "store_credit" | "exchange";

function build(sale: PosSale, ctx: PosContext, input: { id: string; key: string; shiftId: string; lines: ReturnType<typeof parseReturnLines>; reason: PosReturnReason; to: ReturnTo; approverId: string | null; exchangeAmount?: number }, now: Date): ReturnBuild {
  const lines = planReturnLines(sale, sale.returned ?? {}, input.lines);
  const value = lines.reduce((n, l) => n + l.value, 0);
  // Exchange: up to the new items' price is kept as exchange credit; anything above goes back the way it was paid.
  const keep = input.to === "exchange" ? Math.min(value, Math.max(0, input.exchangeAmount ?? value)) : 0;
  const alloc = allocateRefund(sale.tenders, sale.refundedTenders ?? [], value);
  const rest = input.to === "exchange" && value - keep > 0 ? allocateRefund(sale.tenders, sale.refundedTenders ?? [], value - keep) : null;
  const refunds: RefundPart[] =
    input.to === "store_credit" ? [{ type: "store_credit", amount: value }] : input.to === "exchange" ? [{ type: "exchange", amount: keep, returnId: input.id }, ...(rest?.parts ?? [])] : alloc.parts;
  const roundOff = input.to === "store_credit" ? 0 : input.to === "exchange" ? (rest?.roundOff ?? 0) : alloc.roundOff;
  const returned = { ...(sale.returned ?? {}) };
  for (const l of lines) returned[String(l.line)] = (returned[String(l.line)] ?? 0) + l.qty;
  const prev = sale.refundedTenders ?? [];
  const refundedTenders = sale.tenders.map((_, i) => (prev[i] ?? 0) + alloc.perTender[i]);
  const cashOut = refunds.reduce((n, p) => n + (p.type === "cash" ? p.amount : 0), 0);
  const sum = (f: (l: (typeof lines)[number]) => number) => lines.reduce((n, l) => n + f(l), 0);
  return {
    ret: {
      id: input.id,
      storeCode: sale.storeCode,
      deviceId: ctx.device.id,
      shiftId: input.shiftId,
      key: input.key,
      saleId: sale.id,
      saleNumber: sale.number,
      saleDate: sale.createdAt,
      customerId: sale.customer?.id ?? null,
      staffId: ctx.staff.id,
      staffName: ctx.staff.name,
      approverId: input.approverId,
      reason: input.reason,
      lines,
      totals: { items: sum((l) => l.qty), value, taxable: sum((l) => l.taxable), cgst: sum((l) => l.cgst), sgst: sum((l) => l.sgst), roundOff, refunded: value + roundOff },
      to: input.to,
      refunds,
      businessDate: istDate(now),
      createdAt: now.toISOString(),
    },
    returned,
    refundedTenders,
    cashOut,
  };
}

/** POS-RET-01/03/04/06: makes the return + credit note; then pays back the parts the server can (wallet, UPI QR). */
export async function createReturn(
  deps: ReturnDeps,
  ctx: PosContext,
  input: { saleId: unknown; key: unknown; lines: unknown; reason: unknown; to: unknown; approver?: unknown; machineRefunded?: unknown },
  now = new Date(),
  /** Server only (POS-RET-02): how much to keep as exchange credit (the new items' price). */
  exchangeAmount?: number,
): Promise<{ ret: PosReturn; replay: boolean }> {
  try {
    if (typeof input.key !== "string" || !KEY_RE.test(input.key)) throw new ReturnInputError("Missing return key. Reload the register.");
    const prior = await deps.returns.byKey(ctx.device.id, input.key);
    if (prior) return { ret: await settleReturn(deps, prior, now), replay: true };
    const sale = typeof input.saleId === "string" && /^sale_[a-f0-9]{20}$/.test(input.saleId) ? await deps.sales.get(input.saleId) : null;
    if (!sale || sale.storeCode !== ctx.storeCode) throw new PosAuthError("invalid_input", "Bill not found at this store.", 404);
    const reason = typeof input.reason === "string" && input.reason in POS_RETURN_REASONS ? (input.reason as PosReturnReason) : null;
    if (!reason) throw new ReturnInputError("Choose why it's coming back.");
    const to: ReturnTo | null = input.to === "store_credit" ? "store_credit" : input.to === "original" ? "original" : input.to === "exchange" && exchangeAmount !== undefined ? "exchange" : null;
    if (!to) throw new ReturnInputError("Money back: the way it was paid, or store credit.");
    if (to === "store_credit" && (!sale.customer || !deps.wallet)) throw new ReturnInputError("Store credit needs the customer who was on the bill.");
    const shift = await deps.shifts.openFor(ctx.device.id);
    if (!shift) throw new PosAuthError("conflict", "Open a shift first.", 409);
    if (shiftIsStale(shift, now)) throw new PosAuthError("conflict", `This shift is from ${shift.businessDate}. Close it and open a new one.`, 409);
    const lines = parseReturnLines(input.lines);
    const elig = await eligibility(deps, sale, now);
    if (!elig.open) throw new PosAuthError("conflict", elig.reason ?? "Nothing on this bill can come back.", 409);
    for (const r of lines) {
      const e = elig.lines.find((x) => x.line === r.line);
      if (!e || e.left < r.qty) throw new ReturnInputError(e?.reason ?? "That line can't come back.");
    }
    // Preview on the bill as read now (the transaction re-plans on the locked bill and must agree on the approvals).
    const id = `ret_${randomBytes(10).toString("hex")}`;
    if (to === "exchange" && !deps.wallet) throw new ReturnInputError("Exchange isn't available on this register.");
    const preview = build(sale, ctx, { id, key: input.key, shiftId: shift.id, lines, reason, to, approverId: null, exchangeAmount }, now);
    const machine = preview.ret.refunds.some((p) => p.type === "card" || p.type === "upi_edc");
    if (machine && input.machineRefunded !== true) throw new ReturnInputError("Refund the card / UPI part on the machine first, then confirm here.");
    let approverId: string | null = null;
    if (preview.cashOut > CASH_REFUND_LIMIT && !posCan(ctx.staff.assignments, ctx.storeCode, "pos.approve")) {
      if (!input.approver) throw new PosAuthError("needs_approval", `Cash back above ₹${CASH_REFUND_LIMIT / 100} needs a store lead's PIN.`, 409);
      const a = (typeof input.approver === "object" ? input.approver : {}) as Record<string, unknown>;
      approverId = (await approve(deps, ctx.device, ctx.staff.id, { approverId: a.staffId, pin: a.pin }, now)).id;
    }
    const { ret, replay } = await deps.returns.create({
      saleId: sale.id,
      deviceId: ctx.device.id,
      key: input.key,
      shiftId: shift.id,
      prefix: creditPrefix(ctx.storeCode),
      fy: financialYear(now),
      build: (locked) => {
        const b = build(locked, ctx, { id, key: input.key as string, shiftId: shift.id, lines, reason, to, approverId, exchangeAmount }, now);
        if (b.cashOut > CASH_REFUND_LIMIT && !approverId && !posCan(ctx.staff.assignments, ctx.storeCode, "pos.approve")) throw new PosAuthError("needs_approval", "The bill changed — approve again.", 409);
        return b;
      },
    });
    return { ret: await settleReturn(deps, ret, now), replay };
  } catch (e) {
    if (e instanceof ReturnInputError) throw new PosAuthError("invalid_input", e.message, 422);
    if (e instanceof ReturnBillError) throw new PosAuthError("conflict", e.message, 409);
    throw e;
  }
}

const ref = (r: Pick<PosReturn, "id">, what: string) => `pos-return:${r.id}:${what}`;

/**
 * Pays back the parts the server owns. Idempotent (every ledger entry / gateway refund has a fixed reference), so it
 * runs again on a retry and repairs a half-finished payback. Coins earned on the bill shrink with the returned value.
 */
export async function settleReturn(deps: ReturnDeps, ret: PosReturn, now = new Date()): Promise<PosReturn> {
  const w = deps.wallet;
  const customerId = ret.customerId;
  for (const p of ret.refunds) {
    if (p.type === "coins" && w && customerId) {
      await w.loyalty.addCoins({ customerId, coins: p.coins, kind: "refund", reference: ref(ret, "coins"), availableAt: now.toISOString(), expiresAt: new Date(now.getTime() + CLUB.coinExpiryDays * 86_400_000).toISOString() }, now);
    } else if (p.type === "store_credit" && w && customerId) {
      await w.credit.add({ customerId, amount: p.amount, reason: "tender_refund", reference: ref(ret, "credit") }, now);
    } else if (p.type === "gift_card" && w) {
      const card = await w.giftCards.get(p.hash);
      if (card && !card.disabled && Date.parse(card.expiresAt) > now.getTime()) await w.giftCards.add({ hash: p.hash, amount: p.amount, reference: ref(ret, "gift") }, now);
      else if (customerId) await w.credit.add({ customerId, amount: p.amount, reason: "tender_refund", reference: ref(ret, "gift") }, now);
    } else if (p.type === "exchange" && w && p.amount > 0) {
      // This return's own exchange credit, or the share of a bill that was paid with exchange credit going back to it.
      await w.credit.add({ customerId: exchangeOwner(p.returnId), amount: p.amount, reason: "tender_refund", reference: ref(ret, `xchg:${p.returnId}`) }, now);
    } else if (p.type === "upi_qr" && p.status === "refund_due" && deps.gateway) {
      try {
        await deps.gateway.refund(p.paymentId, p.amount, ref(ret, `upi:${p.paymentId}`));
        await deps.returns.setRefundStatus(ret.id, p.paymentId, "refunded");
      } catch {
        // Stays "refund_due": shown in Admin → Store today for someone to refund from the gateway dashboard.
      }
    }
  }
  // Coins earned on the bill: take back the share of the returned value (never more than was earned).
  if (w && customerId) {
    const sale = await deps.sales.get(ret.saleId);
    const earn = await w.loyalty.entry(`earn:${ret.saleId}`);
    if (sale && earn && earn.coins > 0) {
      const take = Math.min(earn.coins, Math.floor((earn.coins * ret.totals.value) / Math.max(1, sale.totals.total)));
      if (take > 0) await w.loyalty.addCoins({ customerId, coins: -take, kind: "earn_reversal", reference: `earn-reverse:${ret.saleId}:${ret.id}`, availableAt: earn.availableAt, expiresAt: null }, now).catch(() => undefined);
    }
  }
  return (await deps.returns.get(ret.id)) ?? ret;
}

/** A return of THIS store (credit note view / reprint). */
export async function returnForStore(deps: Pick<ReturnDeps, "returns">, ctx: PosContext, id: unknown): Promise<PosReturn> {
  const r = typeof id === "string" && /^ret_[a-f0-9]{20}$/.test(id) ? await deps.returns.get(id) : null;
  if (!r || r.storeCode !== ctx.storeCode) throw new PosAuthError("invalid_input", "Return not found.", 404);
  return r;
}

/**
 * POS-RET-07 (first step): no receipt — the customer proves their number at the counter (attach code, M2a) and we
 * list THEIR bills at this store that can still take a return. Without that the register refuses (owner to decide
 * on credit-without-bill, POS.md §9).
 */
export async function billsForCustomer(deps: ReturnDeps, ctx: PosContext, customerToken: unknown, now = new Date()) {
  const customer = await attachedCustomer(deps, ctx.device.id, customerToken, now);
  if (!customer) throw new PosAuthError("invalid_input", "Add the customer first (their code).", 422);
  const sales = (await deps.sales.list({ customerId: customer.id, limit: 100 })).filter((s) => s.storeCode === ctx.storeCode && s.status === "completed");
  const out = [];
  for (const sale of sales) {
    const e = await eligibility(deps, sale, now);
    if (e.open) out.push({ id: sale.id, number: sale.number, createdAt: sale.createdAt, total: sale.totals.payable, items: sale.lines.map((l) => `${l.title} · ${l.size}`).slice(0, 5) });
  }
  return { customer, bills: out };
}

/**
 * POS-RET-02 exchange: the returned items become a GST credit note whose value is kept as exchange credit (up to the
 * new items' price; anything above is paid back the way the bill was paid), then the new items are billed with that
 * credit plus any extra payment for the difference. Two tax documents (credit note + new bill), one request. The same
 * key repeats safely; if the new bill can't be made (e.g. stock), the credit note keeps its exchange credit for this
 * store and the register can try again with the same key.
 */
export async function exchange(
  deps: ReturnDeps,
  ctx: PosContext,
  input: { saleId: unknown; key: unknown; lines: unknown; reason: unknown; newLines: unknown; tenders?: unknown; customer?: unknown; approver?: unknown; machineRefunded?: unknown },
  now = new Date(),
): Promise<{ ret: PosReturn; sale: Awaited<ReturnType<typeof completeSale>>["sale"]; replay: boolean }> {
  if (typeof input.key !== "string" || !/^[A-Za-z0-9-]{16,59}$/.test(input.key) || isReservedKey(input.key)) throw new PosAuthError("invalid_input", "Missing exchange key. Reload the register.", 422);
  const rKey = `${INTERNAL_KEY_PREFIX}${input.key}-r`;
  const sKey = `${INTERNAL_KEY_PREFIX}${input.key}-s`;
  const quote = await quoteBag(deps, ctx, { lines: input.newLines, customer: input.customer }, now);
  const price = quote.totals.total;
  const extra = Array.isArray(input.tenders) ? input.tenders : [];
  // Check the money BEFORE any document is made: the returned value (as it stands now) + the extra payment must cover
  // the new items — so a missing payment never leaves a credit note behind.
  if (!(await deps.returns.byKey(ctx.device.id, rKey))) {
    try {
      const sale = typeof input.saleId === "string" ? await deps.sales.get(input.saleId) : null;
      if (sale && sale.storeCode === ctx.storeCode) {
        const value = planReturnLines(sale, sale.returned ?? {}, parseReturnLines(input.lines)).reduce((n, l) => n + l.value, 0);
        if (value < price) settle(price, [{ type: "exchange", returnId: `ret_${"0".repeat(20)}`, amount: value }, ...parseTenders(extra)]);
      }
    } catch (e) {
      if (e instanceof SaleInputError || e instanceof ReturnInputError) throw new PosAuthError("invalid_input", e.message.includes("add up") ? `The new items cost ${(price / 100).toFixed(2)}; add a payment for the difference.` : e.message, 422);
      throw e;
    }
  }
  const r = await createReturn(deps, ctx, { saleId: input.saleId, key: rKey, lines: input.lines, reason: input.reason, to: "exchange", approver: input.approver, machineRefunded: input.machineRefunded }, now, price);
  const kept = r.ret.refunds.reduce((n, p) => n + (p.type === "exchange" && p.returnId === r.ret.id ? p.amount : 0), 0);
  const tenders = [...(kept > 0 ? [{ type: "exchange", returnId: r.ret.id, amount: Math.min(kept, price) }] : []), ...extra];
  const { sale, replay } = await completeSale(deps, ctx, { key: sKey, lines: input.newLines, tenders, customer: input.customer }, now);
  return { ret: r.ret, sale, replay: r.replay && replay };
}
