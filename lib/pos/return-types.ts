import { inclusiveTax, splitTax } from "@/lib/pricing/gst";
import type { PosSale, Tender } from "./sale-types";

/**
 * POS-M3a returns at the counter (POS-RET-01/03/04/06) — pure rules shared by the server and the register.
 *
 * - A return names bill lines + quantities + the item's condition. The value of each unit is its share of what the
 *   customer paid for the line (every discount included), so a return never pays back more than was paid.
 * - The money goes back the way it came, in proportion to how the bill was paid (cash → cash, card / UPI → the same
 *   card / UPI, coins / credit / gift card → back to them). Or, if the customer is attached, all to store credit.
 * - The GST credit note reverses the tax of exactly those units (CA to confirm the format). Not legal advice.
 */
export const RETURN_CONDITIONS = { sellable: "Fine — back on the shelf", damaged: "Damaged / used — not for sale" } as const;
export type ReturnCondition = keyof typeof RETURN_CONDITIONS;

export const POS_RETURN_REASONS = {
  size: "Size doesn't fit",
  changed_mind: "Changed mind",
  defect: "Defect / damage",
  not_as_expected: "Not as expected",
  gift: "Gift — wants something else",
} as const;
export type PosReturnReason = keyof typeof POS_RETURN_REASONS;

/** Cash handed back above this (paise) needs a store lead's PIN. Owner to confirm (POS.md RET-03). */
export const CASH_REFUND_LIMIT = 2_000_00;

export interface ReturnLineInput {
  /** Index of the line on the bill. */
  line: number;
  qty: number;
  condition: ReturnCondition;
}

export interface ReturnLine {
  line: number;
  productId: string;
  size: string;
  title: string;
  hsn: string;
  qty: number;
  condition: ReturnCondition;
  /** What is paid back for these units (tax inclusive). */
  value: number;
  gstRate: number;
  taxable: number;
  cgst: number;
  sgst: number;
}

export type RefundPart =
  | { type: "cash"; amount: number }
  | { type: "card"; amount: number; last4: string; rrn: string }
  | { type: "upi_edc"; amount: number; rrn: string }
  | { type: "upi_qr"; amount: number; paymentId: string; status: "refunded" | "refund_due" }
  | { type: "coins"; amount: number; coins: number }
  | { type: "store_credit"; amount: number }
  | { type: "gift_card"; amount: number; last4: string; hash: string }
  /** POS-RET-02: kept as exchange credit (credit note `returnId`'s balance) — for this return, or back to the one a bill was paid with. */
  | { type: "exchange"; amount: number; returnId: string };

export interface PosReturn {
  id: string;
  /** GST credit note number, e.g. "CPU1/2627/000001" (≤ 16 characters). */
  number: string;
  storeCode: string;
  deviceId: string;
  shiftId: string;
  key: string;
  saleId: string;
  saleNumber: string;
  saleDate: string;
  customerId: string | null;
  staffId: string;
  staffName: string;
  approverId: string | null;
  reason: PosReturnReason;
  lines: ReturnLine[];
  totals: { items: number; value: number; taxable: number; cgst: number; sgst: number; roundOff: number; refunded: number };
  /** "original" = the way the bill was paid; "store_credit" = all to the customer's store credit; "exchange" = part
   * kept as exchange credit for the new item(s), the rest the way the bill was paid. */
  to: "original" | "store_credit" | "exchange";
  refunds: RefundPart[];
  businessDate: string;
  createdAt: string;
}

export class ReturnInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReturnInputError";
  }
}

export function parseReturnLines(raw: unknown): ReturnLineInput[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) throw new ReturnInputError("Choose what comes back.");
  const seen = new Set<number>();
  return raw.map((r) => {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const line = o.line;
    const qty = o.qty;
    if (typeof line !== "number" || !Number.isInteger(line) || line < 0 || line > 49 || seen.has(line)) throw new ReturnInputError("Choose each bill line once.");
    seen.add(line);
    if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > 20) throw new ReturnInputError("Quantity: at least 1.");
    if (o.condition !== "sellable" && o.condition !== "damaged") throw new ReturnInputError("Is the item fine or damaged?");
    return { line, qty, condition: o.condition };
  });
}

/** Value of `qty` units of a bill line: its share of what was paid; the last unit takes the remainder. */
export function unitShare(lineNet: number, lineQty: number, qty: number, alreadyReturned: number): number {
  const per = Math.floor(lineNet / lineQty);
  return per * qty + (alreadyReturned + qty === lineQty ? lineNet - per * lineQty : 0);
}

/** The return lines with value and tax; refuses more than is left on each line. */
export function planReturnLines(sale: Pick<PosSale, "lines">, returned: Record<string, number>, input: ReturnLineInput[]): ReturnLine[] {
  return input.map((r) => {
    const l = sale.lines[r.line];
    if (!l) throw new ReturnInputError("That line isn't on the bill.");
    const done = returned[String(r.line)] ?? 0;
    if (r.qty > l.qty - done) throw new ReturnInputError(`${l.title} (${l.size}): only ${Math.max(0, l.qty - done)} left to return.`);
    const value = unitShare(l.net, l.qty, r.qty, done);
    const tax = splitTax(inclusiveTax(value, l.gstRate), true);
    return { line: r.line, productId: l.productId, size: l.size, title: l.title, hsn: l.hsn, qty: r.qty, condition: r.condition, value, gstRate: l.gstRate, taxable: value - tax.cgst - tax.sgst, cgst: tax.cgst, sgst: tax.sgst };
  });
}

/**
 * POS-RET-03: shares `amount` over the bill's tenders in proportion to what each can still give back (amount paid on
 * it − already refunded). Cash is rounded to the rupee (the difference is the credit note's round-off).
 */
export function allocateRefund(tenders: Tender[], refunded: number[], amount: number): { parts: RefundPart[]; perTender: number[]; roundOff: number } {
  const left = tenders.map((t, i) => Math.max(0, t.amount - (refunded[i] ?? 0)));
  const pool = left.reduce((n, v) => n + v, 0);
  if (amount > pool) throw new ReturnInputError("That's more than is left to refund on this bill.");
  const per = left.map(() => 0);
  let given = 0;
  const idx = left.map((v, i) => i).filter((i) => left[i] > 0);
  idx.forEach((i, k) => {
    const share = k === idx.length - 1 ? amount - given : Math.floor((amount * left[i]) / pool);
    per[i] = Math.min(share, left[i]);
    given += per[i];
  });
  let roundOff = 0;
  const parts: RefundPart[] = [];
  tenders.forEach((t, i) => {
    let a = per[i];
    if (a <= 0) return;
    if (t.type === "cash") {
      const r = Math.min(Math.round(a / 100) * 100, left[i]);
      roundOff += r - a;
      a = r;
      per[i] = a;
      if (a > 0) parts.push({ type: "cash", amount: a });
    } else if (t.type === "card") parts.push({ type: "card", amount: a, last4: t.last4, rrn: t.rrn });
    else if (t.type === "upi_edc") parts.push({ type: "upi_edc", amount: a, rrn: t.rrn });
    else if (t.type === "upi_qr") parts.push({ type: "upi_qr", amount: a, paymentId: t.paymentId, status: "refund_due" });
    else if (t.type === "coins") {
      // Coins come back whole; part coins go to the round-off.
      const coins = Math.floor(a / 100);
      roundOff += coins * 100 - a;
      per[i] = coins * 100;
      if (coins > 0) parts.push({ type: "coins", amount: coins * 100, coins });
    } else if (t.type === "store_credit") parts.push({ type: "store_credit", amount: a });
    else if (t.type === "gift_card") parts.push({ type: "gift_card", amount: a, last4: t.last4, hash: t.hash });
    else if (t.type === "exchange") parts.push({ type: "exchange", amount: a, returnId: t.returnId });
  });
  return { parts, perTender: per, roundOff };
}

/** The exchange-credit balance of a credit note lives on the store-credit ledger under this owner id (never a customer). */
export const exchangeOwner = (returnId: string) => `xchg:${returnId}`;

/** Credit note series of a store: "C" + 2 letters + the last digit of its code ("PUN-01" → "CPU1"). */
export function creditPrefix(locationCode: string): string {
  const m = /^([A-Z]{2,4})-(\d{2})$/.exec(locationCode);
  if (!m) throw new ReturnInputError(`Not a store code: ${locationCode}`);
  return `C${m[1].slice(0, 2)}${m[2][1]}`;
}
