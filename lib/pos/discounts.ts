/**
 * POS-SALE-05 manual discounts and price overrides — pure rules, shared by the server and the register screen.
 *
 * - A **line** adjustment (% or ₹ off, or a lower unit price = "price override") and at most one **bag** adjustment
 *   (% or ₹), each with a reason from a fixed list (exceptions report, POS-RPT-04).
 * - Everything is computed on what the line costs after the automatic offers, combos and coupon — and it is printed
 *   as a discount, never as a lower MRP. A price can never go up and never above MRP.
 * - The share of the bag the manual discounts take decides who must approve it (POS.md: cashier 0%, store lead 10%;
 *   above that the owner, who isn't at the counter yet → refused).
 */
export const DISCOUNT_REASONS = {
  damaged: "Damaged / soiled piece",
  display: "Display / last piece",
  price_match: "Price match",
  regular: "Regular customer",
  mistake: "Our mistake (wrong tag, wait)",
  bulk: "Bulk / uniform order",
  /** POS-SALE-12: set by the server for a staff purchase only — refused when typed at the register. */
  staff: "Staff purchase",
} as const;
export type DiscountReason = keyof typeof DISCOUNT_REASONS;

export type Adjustment =
  | { scope: "line"; productId: string; size: string; kind: "percent" | "amount"; value: number; reason: DiscountReason }
  | { scope: "line"; productId: string; size: string; kind: "price"; value: number; reason: DiscountReason }
  | { scope: "bag"; kind: "percent" | "amount"; value: number; reason: DiscountReason };

/** What the bill keeps about each adjustment (who / why / how much). */
export interface AppliedAdjustment {
  scope: "line" | "bag";
  productId: string | null;
  size: string | null;
  kind: "percent" | "amount" | "price";
  value: number;
  reason: DiscountReason;
  amount: number;
}

export class DiscountInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiscountInputError";
  }
}

const PRODUCT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SIZE_RE = /^[A-Za-z0-9 ./-]{1,16}$/;

/** Percent: whole basis points 1–9000 (0.01%–90%). Amount / price: whole rupees in paise. */
export function parseAdjustments(raw: unknown): Adjustment[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 51) throw new DiscountInputError("Too many discounts.");
  const out: Adjustment[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const reason = typeof o.reason === "string" && o.reason in DISCOUNT_REASONS && o.reason !== "staff" ? (o.reason as DiscountReason) : null;
    if (!reason) throw new DiscountInputError("Choose a reason for the discount.");
    const value = o.value;
    const kind = o.kind;
    if (kind === "percent") {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 9_000) throw new DiscountInputError("Discount: 0.01%–90%.");
    } else if (kind === "amount" || kind === "price") {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value % 100 !== 0 || value > 10_00_000_00 || (kind === "amount" && value === 0)) throw new DiscountInputError("Amount: whole rupees.");
    } else throw new DiscountInputError("Discount: % off, ₹ off or a new price.");
    if (o.scope === "bag") {
      if (kind === "price") throw new DiscountInputError("A new price is set per item, not for the whole bag.");
      if (seen.has("bag")) throw new DiscountInputError("One discount on the whole bag.");
      seen.add("bag");
      out.push({ scope: "bag", kind, value: value as number, reason });
    } else if (o.scope === "line") {
      const productId = typeof o.productId === "string" ? o.productId : "";
      const size = typeof o.size === "string" ? o.size : "";
      if (!PRODUCT_ID_RE.test(productId) || !SIZE_RE.test(size)) throw new DiscountInputError("A discount names a product + size in the bag.");
      const k = `${productId}::${size}`;
      if (seen.has(k)) throw new DiscountInputError("One discount per item.");
      seen.add(k);
      out.push({ scope: "line", productId, size, kind, value: value as number, reason } as Adjustment);
    } else throw new DiscountInputError("Discount: on an item or on the whole bag.");
  }
  return out;
}

export interface ManualResult {
  /** lineId → paise for `priceCart({ manualDiscounts })`. */
  perLine: Record<string, number>;
  total: number;
  /** The bag value the share is measured against (after offers, before manual). */
  base: number;
  /** Basis points of `base` the manual discounts take. */
  shareBp: number;
  override: boolean;
  applied: AppliedAdjustment[];
}

/**
 * Turns adjustments into paise per line. `lines` = the bag after offers: lineId, product, size, qty, unit selling
 * price and `value` (what the line costs before manual discounts). Bag discounts are shared out by value.
 */
export function computeManual(lines: { lineId: string; productId: string; size: string; qty: number; unitPrice: number; value: number }[], adjustments: Adjustment[]): ManualResult {
  const perLine: Record<string, number> = {};
  const applied: AppliedAdjustment[] = [];
  let override = false;
  for (const a of adjustments) {
    if (a.scope !== "line") continue;
    const l = lines.find((x) => x.productId === a.productId && x.size === a.size);
    if (!l) throw new DiscountInputError("A discount names an item that isn't in the bag.");
    let amount: number;
    if (a.kind === "percent") amount = Math.floor((l.value * a.value) / 10_000);
    else if (a.kind === "amount") amount = a.value;
    else {
      override = true;
      if (a.value > l.unitPrice) throw new DiscountInputError("A new price can only be lower than the tag price (and never above MRP).");
      amount = l.value - a.value * l.qty;
    }
    if (amount < 0 || amount > l.value) throw new DiscountInputError("The discount is more than the item costs.");
    perLine[l.lineId] = amount;
    applied.push({ scope: "line", productId: l.productId, size: l.size, kind: a.kind, value: a.value, reason: a.reason, amount });
  }
  const bag = adjustments.find((a) => a.scope === "bag");
  if (bag) {
    const left = lines.map((l) => ({ ...l, rest: l.value - (perLine[l.lineId] ?? 0) }));
    const pool = left.reduce((n, l) => n + l.rest, 0);
    const amount = bag.kind === "percent" ? Math.floor((pool * bag.value) / 10_000) : bag.value;
    if (amount > pool) throw new DiscountInputError("The discount is more than the bag costs.");
    let given = 0;
    const withValue = left.filter((l) => l.rest > 0);
    withValue.forEach((l, i) => {
      const share = i === withValue.length - 1 ? amount - given : Math.floor((amount * l.rest) / pool);
      given += share;
      perLine[l.lineId] = (perLine[l.lineId] ?? 0) + share;
    });
    applied.push({ scope: "bag", productId: null, size: null, kind: bag.kind, value: bag.value, reason: bag.reason, amount });
  }
  const base = lines.reduce((n, l) => n + l.value, 0);
  const total = Object.values(perLine).reduce((n, v) => n + v, 0);
  return { perLine, total, base, shareBp: base > 0 ? Math.ceil((total * 10_000) / base) : 0, override, applied };
}
