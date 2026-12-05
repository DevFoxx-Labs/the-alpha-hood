import { STORE_CONFIG } from "@/lib/config/store";
import type { AppliedAdjustment } from "./discounts";

/**
 * POS-M1c selling (POS.md POS-SALE-01…03/08, POS-PAY-01/03/04/06/07, POS-BILL-01…03/07). Pure — shared by the server
 * and the register screen. Money is integer paise; every amount the bill uses is computed on the server.
 *
 * ⚠ Bill layout, cash rounding and the cash / PAN limits follow POS.md and must be confirmed by the CA before the first
 * real bill (docs/owner-todo.md). Not legal or tax advice.
 */

/** A bag line the register sends: WHAT is sold. The price always comes from the catalogue on the server. */
export interface BagLineInput {
  productId: string;
  size: string;
  qty: number;
  /** POS-SALE-07: who sold it (commission). Absent = the signed-in person. Checked on the server. */
  salespersonId?: string;
}

/** A priced line on a bill (snapshot: the bill never changes when the catalogue does). */
export interface SaleLine {
  productId: string;
  size: string;
  sku: string;
  title: string;
  colour: string;
  hsn: string;
  qty: number;
  unitMrp: number;
  unitPrice: number;
  /** Every discount on the line (sale price below MRP is shown separately as "MRP savings"). */
  discount: number;
  /** POS-SALE-05: the part of `discount` given by hand at the counter (manual discount / price override). */
  manualDiscount?: number;
  /** POS-SALE-07 */
  salespersonId?: string;
  salespersonName?: string;
  /** What the customer pays for the line, tax inclusive. */
  net: number;
  gstRate: number;
  taxable: number;
  cgst: number;
  sgst: number;
}

export interface SaleTotals {
  items: number;
  mrp: number;
  /** MRP − what the customer pays for goods ("You saved"). */
  savings: number;
  taxable: number;
  cgst: number;
  sgst: number;
  /** Goods total before rounding. */
  total: number;
  /** Cash bills round to the rupee (shown as a line). 0 for non-cash bills. */
  roundOff: number;
  /** What the customer pays. */
  payable: number;
}

export type TenderType = "cash" | "card" | "upi_edc" | "upi_qr" | "coins" | "store_credit" | "gift_card" | "exchange";
export const TENDER_LABEL: Record<TenderType, string> = { cash: "Cash", card: "Card (machine)", upi_edc: "UPI (machine)", upi_qr: "UPI QR", coins: "Hood Coins", store_credit: "Store credit", gift_card: "Gift card", exchange: "Exchange credit" };
/** POS-PAY-05 wallet tenders: paid from our own ledgers (payment instruments, not discounts — GST stays on the full bill). */
export const WALLET_TENDERS = ["coins", "store_credit", "gift_card"] as const;

/** Stored tenders. Card: only the last 4 digits and the terminal's references — never the full card number. */
export type Tender =
  | { type: "cash"; amount: number; tendered: number; change: number }
  | { type: "card"; amount: number; rrn: string; approval: string; last4: string }
  | { type: "upi_edc"; amount: number; rrn: string }
  /** POS-PAY-02: confirmed by the payment gateway (never by the cashier). */
  | { type: "upi_qr"; amount: number; paymentId: string }
  /** POS-PAY-05: 1 coin = ₹1 (amount = coins × 100). */
  | { type: "coins"; amount: number; coins: number }
  | { type: "store_credit"; amount: number }
  /** The card's one-way hash (never the code) + its last 4 for the bill. */
  | { type: "gift_card"; amount: number; hash: string; last4: string }
  /** POS-RET-02: value of items returned for an exchange (credit note `returnNumber`), spent on the new bill. */
  | { type: "exchange"; amount: number; returnId: string; returnNumber: string };

/** POS-BILL-07: a voided bill keeps its number in the series ("cancelled"); stock and drawer cash were reversed. */
export interface SaleVoid {
  by: string;
  byName: string;
  approverId: string | null;
  reason: string;
  at: string;
}

/** POS-BILL-05: every reprint ("DUPLICATE COPY") is recorded. */
export interface SaleReprint {
  by: string;
  byName: string;
  at: string;
}

export interface SaleSeller {
  legalName: string;
  storeName: string;
  address: string;
  state: string;
  gstin: string;
  phone: string;
  grievance: string | null;
  /** POS-CUS-06: the Privacy Notice link printed on the bill. */
  privacyUrl?: string;
}

export interface PosSale {
  id: string;
  /** GST invoice number, e.g. "PU01/2627/000001" (≤ 16 characters). */
  number: string;
  storeCode: string;
  deviceId: string;
  shiftId: string;
  cashierId: string;
  cashierName: string;
  /** Register-chosen key: a retried "complete" returns the same bill (never two bills for one sale). */
  key: string;
  businessDate: string;
  createdAt: string;
  status: "completed" | "voided";
  seller: SaleSeller;
  placeOfSupply: string;
  lines: SaleLine[];
  totals: SaleTotals;
  tenders: Tender[];
  void?: SaleVoid | null;
  reprints?: SaleReprint[];
  /** POS-CUS-01: the customer who proved their number at the counter (first name + masked number only). */
  customer?: SaleCustomer | null;
  /** POS-CUS-05: B2B bill — buyer's GSTIN, legal name, address, state. */
  buyer?: SaleBuyer | null;
  /** POS-M3a: units returned so far per bill line index, and refunded so far per tender index. */
  returned?: Record<string, number>;
  refundedTenders?: number[];
  /** POS-SALE-12: a staff member's own purchase (staff discount, approved by a store lead). */
  staffPurchase?: { buyerId: string; buyerName: string; percent: number; approverId: string; approverName: string } | null;
  /** POS-SALE-04: the coupon applied (server-checked). */
  coupon?: { code: string; discount: number } | null;
  /**
   * POS-M7d: made while the register was offline (cash only, priced from the offline pack). `short` = units that
   * weren't on the shelf record when the bill came in (the stock went down only as far as it could — count it).
   */
  offline?: { packId: string; madeAt: string; syncedAt: string; short: { productId: string; size: string; qty: number }[] } | null;
  /** POS-SALE-05: manual discounts / overrides, who gave them and who approved. */
  manual?: { total: number; shareBp: number; items: AppliedAdjustment[]; byId: string; approverId: string | null; approverName: string | null } | null;
}

export interface SaleCustomer {
  id: string;
  firstName: string | null;
  maskedPhone: string;
}

export interface SaleBuyer {
  gstin: string;
  legalName: string;
  address: string;
  state: string;
}

/** A bill can be voided within this time, on the same open shift (before the customer leaves). */
export const VOID_WINDOW_MS = 60 * 60_000;

export class SaleInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SaleInputError";
  }
}

export const BAG_MAX_LINES = 50;
/** Per product + size on one bill: the same cap as the online bag (one price engine, `STORE_CONFIG.maxQtyPerSku`). */
export const BAG_MAX_QTY = STORE_CONFIG.maxQtyPerSku;
export const SALE_KEY_RE = /^[A-Za-z0-9-]{16,64}$/;
/**
 * M7e (security review): keys the server makes itself (an exchange's credit note + new bill) start with this; a key
 * sent by the register may not, so it can never collide with — and replay — an exchange's documents.
 */
export const INTERNAL_KEY_PREFIX = "xc-";
export const isReservedKey = (k: unknown) => typeof k === "string" && k.toLowerCase().startsWith(INTERNAL_KEY_PREFIX);
export const SALE_ID_RE = /^sale_[a-f0-9]{20}$/;

/** Income-tax Act s.269ST: no cash receipt of ₹2,00,000 or more from one person for one transaction. */
export const CASH_LIMIT = 2_00_000_00;
/** Rule 114B: PAN needed for a sale above ₹2,00,000 in any mode — not collected yet, so such a bill is refused. */
export const PAN_THRESHOLD = 2_00_000_00;

const PRODUCT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SIZE_RE = /^[A-Za-z0-9 ./-]{1,16}$/;

/** Validates the bag from the register: known shape, merges repeats of the same product + size. */
export function parseBag(raw: unknown): BagLineInput[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new SaleInputError("The bag is empty.");
  if (raw.length > BAG_MAX_LINES) throw new SaleInputError(`At most ${BAG_MAX_LINES} lines per bill.`);
  const merged = new Map<string, BagLineInput>();
  for (const r of raw) {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const productId = typeof o.productId === "string" ? o.productId : "";
    const size = typeof o.size === "string" ? o.size : "";
    const qty = o.qty;
    const salespersonId = o.salespersonId === undefined || o.salespersonId === null ? undefined : typeof o.salespersonId === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(o.salespersonId) ? o.salespersonId : null;
    if (salespersonId === null) throw new SaleInputError("Unknown salesperson.");
    if (!PRODUCT_ID_RE.test(productId) || !SIZE_RE.test(size)) throw new SaleInputError("A bag line is not a product + size.");
    if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > BAG_MAX_QTY) throw new SaleInputError(`Quantity: 1–${BAG_MAX_QTY}.`);
    const k = `${productId}::${size}`;
    const prev = merged.get(k);
    merged.set(k, { productId, size, qty: (prev?.qty ?? 0) + qty, ...((prev?.salespersonId ?? salespersonId) ? { salespersonId: prev?.salespersonId ?? salespersonId } : {}) });
  }
  for (const l of merged.values()) if (l.qty > BAG_MAX_QTY) throw new SaleInputError(`At most ${BAG_MAX_QTY} of one size per bill.`);
  return [...merged.values()];
}

/** Tenders as the register sends them (amounts in paise). */
export type TenderInput =
  | { type: "cash"; tendered: number }
  | { type: "card"; amount: number; rrn: string; approval: string; last4: string }
  | { type: "upi_edc"; amount: number; rrn: string }
  /** Never from the register: added by the server once the gateway confirms the payment. */
  | { type: "upi_qr"; amount: number; paymentId: string }
  | { type: "coins"; coins: number }
  | { type: "store_credit"; amount: number }
  | { type: "gift_card"; code: string; amount: number }
  | { type: "exchange"; returnId: string; amount: number };

const RRN_RE = /^\d{12}$/;
const APPROVAL_RE = /^[A-Z0-9]{6}$/;
const LAST4_RE = /^\d{4}$/;
const money = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= 10_00_000_00;

export function parseTenders(raw: unknown): TenderInput[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 4) throw new SaleInputError("Add 1–4 payments.");
  const out: TenderInput[] = [];
  for (const r of raw) {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string).trim().toUpperCase() : "");
    if (o.type === "cash") {
      if (!money(o.tendered) || (o.tendered as number) % 100 !== 0) throw new SaleInputError("Cash received: whole rupees.");
      out.push({ type: "cash", tendered: o.tendered as number });
    } else if (o.type === "card") {
      if (!money(o.amount)) throw new SaleInputError("Card amount: more than ₹0.");
      if (!RRN_RE.test(s("rrn"))) throw new SaleInputError("Card: the 12-digit RRN from the machine slip.");
      if (!APPROVAL_RE.test(s("approval"))) throw new SaleInputError("Card: the 6-character approval code from the slip.");
      if (!LAST4_RE.test(s("last4"))) throw new SaleInputError("Card: only the last 4 digits of the card.");
      out.push({ type: "card", amount: o.amount as number, rrn: s("rrn"), approval: s("approval"), last4: s("last4") });
    } else if (o.type === "upi_edc") {
      if (!money(o.amount)) throw new SaleInputError("UPI amount: more than ₹0.");
      if (!RRN_RE.test(s("rrn"))) throw new SaleInputError("UPI: the 12-digit RRN / UTR from the machine slip.");
      out.push({ type: "upi_edc", amount: o.amount as number, rrn: s("rrn") });
    } else if (o.type === "coins") {
      if (typeof o.coins !== "number" || !Number.isSafeInteger(o.coins) || o.coins < 1 || o.coins > 1_000_000) throw new SaleInputError("Hood Coins: a whole number.");
      out.push({ type: "coins", coins: o.coins });
    } else if (o.type === "store_credit") {
      if (!money(o.amount)) throw new SaleInputError("Store credit: more than ₹0.");
      out.push({ type: "store_credit", amount: o.amount as number });
    } else if (o.type === "gift_card") {
      const code = typeof o.code === "string" ? o.code.toUpperCase().replace(/[\s-]/g, "") : "";
      if (!/^[A-HJ-NP-Z2-9]{16}$/.test(code)) throw new SaleInputError("That gift card code isn't valid.");
      if (!money(o.amount)) throw new SaleInputError("Gift card amount: more than ₹0.");
      out.push({ type: "gift_card", code, amount: o.amount as number });
    } else if (o.type === "exchange") {
      if (typeof o.returnId !== "string" || !/^ret_[a-f0-9]{20}$/.test(o.returnId)) throw new SaleInputError("Unknown exchange credit.");
      if (!money(o.amount)) throw new SaleInputError("Exchange credit: more than ₹0.");
      out.push({ type: "exchange", returnId: o.returnId, amount: o.amount as number });
    } else throw new SaleInputError("Payment: cash, card, UPI, Hood Coins, store credit or a gift card.");
  }
  for (const t of ["coins", "store_credit", "gift_card", "exchange"] as const) if (out.filter((x) => x.type === t).length > 1) throw new SaleInputError("One payment of each kind per bill.");
  if (out.filter((t) => t.type === "cash").length > 1) throw new SaleInputError("One cash payment per bill.");
  const rrns = out.flatMap((t) => (t.type === "card" || t.type === "upi_edc" ? [t.rrn] : []));
  if (new Set(rrns).size !== rrns.length) throw new SaleInputError("The same machine slip was added twice.");
  return out;
}

/**
 * POS-PAY-01/04/06: settles a bill. Cash bills round to the nearest rupee (rounding line); non-cash tenders can't
 * exceed what's due (no change on a card); cash covers the rest and gives change. Tenders must cover the bill exactly.
 */
export function settle(total: number, tenders: TenderInput[]): { roundOff: number; payable: number; tenders: Tender[]; cashIn: number } {
  if (total > PAN_THRESHOLD) throw new SaleInputError("Bills above ₹2,00,000 need the buyer's PAN (Rule 114B), which the register can't record yet.");
  const cash = tenders.find((t) => t.type === "cash");
  const payable = cash ? Math.round(total / 100) * 100 : total;
  const roundOff = payable - total;
  const others = tenders.filter((t) => t.type !== "cash") as Exclude<TenderInput, { type: "cash" }>[];
  const amountOf = (t: Exclude<TenderInput, { type: "cash" }>) => (t.type === "coins" ? t.coins * 100 : t.amount);
  const nonCash = others.reduce((n, t) => n + amountOf(t), 0);
  if (nonCash > payable) throw new SaleInputError("Card / UPI is more than the bill. Card payments can't give change.");
  const cashDue = payable - nonCash;
  if (cash && others.some((t) => t.type === "upi_qr")) throw new SaleInputError("UPI QR can't be combined with cash on one bill.");
  const out: Tender[] = others.map((t): Tender =>
    t.type === "coins" ? { type: "coins", coins: t.coins, amount: t.coins * 100 } : t.type === "gift_card" ? { type: "gift_card", amount: t.amount, hash: "", last4: "" } : t.type === "exchange" ? { type: "exchange", amount: t.amount, returnId: t.returnId, returnNumber: "" } : { ...t },
  );
  if (cash) {
    if (cashDue === 0) throw new SaleInputError("Card / UPI already cover the bill — remove the cash payment.");
    if (cash.tendered < cashDue) throw new SaleInputError("Not enough cash for the rest of the bill.");
    if (cashDue >= CASH_LIMIT) throw new SaleInputError("Cash of ₹2,00,000 or more can't be taken for one bill (Income-tax Act s.269ST).");
    out.unshift({ type: "cash", amount: cashDue, tendered: cash.tendered, change: cash.tendered - cashDue });
  } else if (cashDue !== 0) {
    throw new SaleInputError("The payments don't add up to the bill.");
  }
  return { roundOff, payable, tenders: out, cashIn: cash ? cashDue : 0 };
}

/**
 * The GST invoice series of a store: 2 letters + the 2 digits of its location code ("PUN-01" → "PU01"), so a bill
 * number is "PU01/2627/000001" (16 characters). Two stores that would share a prefix are refused (see `sale.ts`).
 */
export function billPrefix(locationCode: string): string {
  const m = /^([A-Z]{2,4})-(\d{2})$/.exec(locationCode);
  if (!m) throw new SaleInputError(`Not a store code: ${locationCode}`);
  return `${m[1].slice(0, 2)}${m[2]}`;
}

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function under100(n: number) {
  return n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`;
}
function under1000(n: number) {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : "", r ? under100(r) : ""].filter(Boolean).join(" ");
}
/** Indian numbering in words (crore / lakh / thousand), e.g. 1,25,050 → "One Lakh Twenty Five Thousand Fifty". */
function words(n: number): string {
  if (n === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(n / 1_00_00_000);
  const lakh = Math.floor((n % 1_00_00_000) / 1_00_000);
  const thousand = Math.floor((n % 1_00_000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(`${words(crore)} Crore`);
  if (lakh) parts.push(`${under100(lakh)} Lakh`);
  if (thousand) parts.push(`${under100(thousand)} Thousand`);
  if (rest) parts.push(under1000(rest));
  return parts.join(" ");
}
/** Bill total in words (POS-BILL-01): "Rupees One Thousand Two Hundred and Fifty Paise Only". */
export function amountInWords(paise: number): string {
  const r = Math.floor(Math.abs(paise) / 100);
  const p = Math.abs(paise) % 100;
  return `Rupees ${words(r)}${p ? ` and ${under100(p)} Paise` : ""} Only`;
}

/**
 * The first two digits of a GSTIN are the state's GST code. A store bills with the GSTIN of ITS state, so a mismatch
 * (e.g. a Maharashtra GSTIN on a Karnataka store) is refused. Codes per the GST state code list — CA to confirm.
 */
export const GST_STATE_CODES: Record<string, readonly string[]> = {
  "Jammu and Kashmir": ["01"], "Himachal Pradesh": ["02"], Punjab: ["03"], Chandigarh: ["04"], Uttarakhand: ["05"], Haryana: ["06"],
  Delhi: ["07"], Rajasthan: ["08"], "Uttar Pradesh": ["09"], Bihar: ["10"], Sikkim: ["11"], "Arunachal Pradesh": ["12"], Nagaland: ["13"],
  Manipur: ["14"], Mizoram: ["15"], Tripura: ["16"], Meghalaya: ["17"], Assam: ["18"], "West Bengal": ["19"], Jharkhand: ["20"],
  Odisha: ["21"], Chhattisgarh: ["22"], "Madhya Pradesh": ["23"], Gujarat: ["24"], "Dadra and Nagar Haveli and Daman and Diu": ["25", "26"],
  Maharashtra: ["27"], Karnataka: ["29"], Goa: ["30"], Lakshadweep: ["31"], Kerala: ["32"], "Tamil Nadu": ["33"], Puducherry: ["34"],
  "Andaman and Nicobar Islands": ["35"], Telangana: ["36"], "Andhra Pradesh": ["37"], Ladakh: ["38"],
};
export const gstinMatchesState = (gstin: string, state: string) => (GST_STATE_CODES[state] ?? []).includes(gstin.slice(0, 2));
