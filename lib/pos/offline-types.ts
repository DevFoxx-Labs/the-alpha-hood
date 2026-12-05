import { inclusiveTax, splitTax } from "@/lib/pricing/gst";
import type { SaleLine, SaleSeller, SaleTotals } from "./sale-types";

/**
 * POS-NFR-02 offline selling (M7d) — shapes and the ONE bill calculation shared by the register (to print while
 * offline) and the server (to record the bill when the register is back online). Client-safe: no server imports.
 *
 * An "offline pack" is prepared by the server while the register is online:
 * - the prices of what is on this store's shelf (unit price after automatic offers, channel "pos"; no coupons,
 *   combos or hand discounts offline), with the tag codes;
 * - a block of bill numbers from the register's OWN offline series (e.g. `O7K2/2627/000041`), so offline bills never
 *   clash with the store's online series;
 * - limits: cash only, at most `billLimit` per bill, until `expiresAt`.
 * The server keeps its own copy; when bills come back it prices them again from ITS copy, never from the register.
 */
export interface OfflineItem {
  productId: string;
  size: string;
  /** Tag codes that scan to this unit (size SKU / GTIN), upper-case. */
  codes: string[];
  title: string;
  colour: string;
  sku: string;
  hsn: string;
  unitMrp: number;
  /** What one unit costs, GST inclusive (catalogue price after automatic offers). */
  unitNet: number;
  gstRate: number;
}

/** What the register stores (no customer data at all). */
export interface OfflinePackView {
  id: string;
  storeCode: string;
  shiftId: string;
  staffId: string;
  staffName: string;
  prefix: string;
  fy: string;
  from: number;
  to: number;
  issuedAt: string;
  expiresAt: string;
  billLimit: number;
  seller: SaleSeller;
  placeOfSupply: string;
  items: OfflineItem[];
}

export const OFFLINE_MAX_LINES = 20;
export const OFFLINE_MAX_QTY = 5;
/** Bill numbers per pack (a 4-hour block is renewed every 30 minutes while online). */
export const OFFLINE_BLOCK = 50;

export type OfflineLineInput = { productId: string; size: string; qty: number };

export class OfflineBillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OfflineBillError";
  }
}

/** Prices an offline bill from the pack: same lines, totals and cash tender on the register and the server. */
export function offlineBill(pack: Pick<OfflinePackView, "items" | "billLimit">, raw: OfflineLineInput[], tendered: number): { lines: SaleLine[]; totals: SaleTotals; cash: { amount: number; tendered: number; change: number } } {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > OFFLINE_MAX_LINES) throw new OfflineBillError(`1–${OFFLINE_MAX_LINES} lines per offline bill.`);
  const seen = new Set<string>();
  const lines: SaleLine[] = raw.map((l) => {
    const item = pack.items.find((i) => i.productId === l.productId && i.size === l.size);
    if (!item) throw new OfflineBillError("An item isn't in the offline price list.");
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > OFFLINE_MAX_QTY) throw new OfflineBillError(`1–${OFFLINE_MAX_QTY} of one size per bill.`);
    const k = `${l.productId}::${l.size}`;
    if (seen.has(k)) throw new OfflineBillError("One line per size.");
    seen.add(k);
    const net = item.unitNet * l.qty;
    const tax = splitTax(inclusiveTax(net, item.gstRate), true);
    return {
      productId: item.productId,
      size: item.size,
      sku: item.sku,
      title: item.title,
      colour: item.colour,
      hsn: item.hsn,
      qty: l.qty,
      unitMrp: item.unitMrp,
      unitPrice: item.unitNet,
      discount: 0,
      manualDiscount: 0,
      net,
      gstRate: item.gstRate,
      taxable: net - tax.cgst - tax.sgst,
      cgst: tax.cgst,
      sgst: tax.sgst,
    };
  });
  const sum = (f: (l: SaleLine) => number) => lines.reduce((n, l) => n + f(l), 0);
  const total = sum((l) => l.net);
  const mrp = sum((l) => l.unitMrp * l.qty);
  // Cash bill: rounded to the rupee (same rule as online bills at the counter).
  const payable = Math.round(total / 100) * 100;
  if (payable > pack.billLimit) throw new OfflineBillError(`Offline bills can be at most ₹${Math.floor(pack.billLimit / 100).toLocaleString("en-IN")}.`);
  if (!Number.isSafeInteger(tendered) || tendered < payable || tendered > payable + 2_000_00) throw new OfflineBillError("Cash given must cover the bill.");
  return {
    lines,
    totals: { items: sum((l) => l.qty), mrp, savings: mrp - total, taxable: sum((l) => l.taxable), cgst: sum((l) => l.cgst), sgst: sum((l) => l.sgst), total, roundOff: payable - total, payable },
    cash: { amount: payable, tendered, change: tendered - payable },
  };
}

/** The bill number for sequence n of a pack: `{prefix}/{fy4}/{000001}` (≤ 16 characters). */
export function offlineNumber(pack: Pick<OfflinePackView, "prefix" | "fy">, seq: number): string {
  const fy4 = `${pack.fy.slice(2, 4)}${pack.fy.slice(5, 7)}`;
  return `${pack.prefix}/${fy4}/${String(seq).padStart(6, "0")}`;
}

/** A bill made offline, queued on the register until it can be sent. */
export interface OfflineBill {
  packId: string;
  seq: number;
  number: string;
  at: string;
  lines: OfflineLineInput[];
  tendered: number;
}
