import { randomBytes } from "node:crypto";
import { buildSizeSku } from "@/lib/codes/format";
import { financialYear } from "@/lib/orders/lifecycle";
import { priceCart } from "@/lib/pricing/price-cart";
import type { Env } from "@/lib/mock-guard";
import { securityEvent } from "@/lib/security/log";
import { PosAuthError, type PosContext } from "./auth";
import { type OfflinePack, type OfflineStore, OpenPackExistsError } from "./offline-store";
import { OFFLINE_BLOCK, type OfflineItem, OfflineBillError, offlineBill, offlineNumber, type OfflinePackView } from "./offline-types";
import { type SaleDeps, sellerFor } from "./sale";
import { SaleShiftClosedError } from "./sale-store";
import type { PosSale } from "./sale-types";
import { istDate, shiftIsStale } from "./shift-types";

/**
 * POS-M7d offline selling (POS-NFR-02, owner decisions 6 Dec 2026): when the internet drops, the register keeps
 * selling — **cash only**, at most `POS_OFFLINE_BILL_LIMIT_INR` per bill (default ₹10,000), for at most
 * `POS_OFFLINE_MAX_HOURS` (default 4) after the pack was made, **no returns, discounts, coupons, customers or
 * wallet offline**. Switched off unless `POS_OFFLINE_ENABLED` is exactly "true".
 *
 * Flow:
 * 1. **prepare** (online, cashier / lead with an open shift): the server makes a pack (prices of what is on this
 *    store's shelf + a block of numbers from the register's own offline series) and keeps its own copy.
 * 2. Offline: the register prices from the pack (`offlineBill`), prints, queues the bills on the device.
 * 3. **sync** (online again): the server prices every bill again from ITS copy, checks the number belongs to the
 *    pack, the time is inside the pack's window, cash only, the limit — and records it in the pack's shift
 *    (stock down, drawer up) with the pre-printed number. Idempotent per number. Units the shelf record didn't have
 *    are recorded as "short" (count them) — the sale already happened.
 * 4. **close**: the register reports the last number it printed. Unused numbers go back to the series (gap-free);
 *    numbers that were printed but never sent are listed as missing (security event, owner follows up).
 * A shift can't be closed while the register holds an open pack (sync + close first).
 */
export const offlineEnabled = (env: Env = process.env) => env.POS_OFFLINE_ENABLED === "true";
export function offlineMaxHours(env: Env = process.env): number {
  const n = Number(env.POS_OFFLINE_MAX_HOURS);
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : 4;
}
export function offlineBillLimit(env: Env = process.env): number {
  const n = Number(env.POS_OFFLINE_BILL_LIMIT_INR);
  return (Number.isInteger(n) && n >= 500 && n <= 50_000 ? n : 10_000) * 100;
}

export interface OfflineDeps extends SaleDeps {
  offline: OfflineStore;
  env?: Env;
}

const PACK_ID_RE = /^opk_[a-f0-9]{20}$/;
const MAX_ITEMS = 3000;
const MAX_BILLS_PER_SYNC = 100;
/** Register clocks drift: a bill may be up to 5 minutes "in the future". */
const CLOCK_SKEW_MS = 5 * 60_000;

export const packView = (p: OfflinePack): OfflinePackView => ({
  id: p.id,
  storeCode: p.storeCode,
  shiftId: p.shiftId,
  staffId: p.staffId,
  staffName: p.staffName,
  prefix: p.prefix,
  fy: p.fy,
  from: p.from,
  to: p.to,
  issuedAt: p.issuedAt,
  expiresAt: p.expiresAt,
  billLimit: p.billLimit,
  seller: p.seller,
  placeOfSupply: p.placeOfSupply,
  items: p.items,
});

/** The store's shelf, priced like a one-piece counter sale (catalogue + automatic offers, channel "pos"). */
async function priceList(deps: OfflineDeps, storeCode: string, state: string): Promise<OfflineItem[]> {
  const levels = (await deps.stock.levels({ locationCodes: [storeCode] })).filter((l) => l.onHand > 0).slice(0, MAX_ITEMS);
  const out: OfflineItem[] = [];
  const products = new Map<string, Awaited<ReturnType<typeof deps.commerce.getProductById>>>();
  for (const l of levels) {
    if (!products.has(l.productId)) products.set(l.productId, await deps.commerce.getProductById(l.productId));
    const p = products.get(l.productId);
    if (!p || !p.sizes.some((s) => s.label === l.size) || p.price > p.mrp) continue;
    const b = priceCart({ channel: "pos", storeState: state, lines: [{ lineId: "0", productId: p.id, category: p.category, subcategory: p.subcategory, gstClass: p.gstClass, hsn: p.hsn, quantity: 1, unitPrice: p.price, unitMrp: p.mrp }] });
    const line = b.lines[0];
    let sku = "";
    try {
      sku = p.sku ? buildSizeSku(p.sku, l.size) : "";
    } catch {
      sku = p.sku ?? "";
    }
    out.push({ productId: p.id, size: l.size, codes: sku ? [sku.toUpperCase()] : [], title: p.title, colour: p.colour.name, sku, hsn: line.hsn, unitMrp: line.unitMrp, unitNet: line.net, gstRate: line.gstRate });
  }
  return out;
}

/** Step 1 (online): a new pack for this register, its open shift and the signed-in person. */
export async function preparePack(deps: OfflineDeps, ctx: PosContext, now = new Date()): Promise<OfflinePackView> {
  const env = deps.env ?? process.env;
  if (!offlineEnabled(env)) throw new PosAuthError("not_ready", "Offline selling is switched off (Admin → Settings).", 409);
  const shift = await deps.shifts.openFor(ctx.device.id);
  if (!shift) throw new PosAuthError("conflict", "Open a shift first.", 409);
  if (shiftIsStale(shift, now)) throw new PosAuthError("conflict", `This shift is from ${shift.businessDate}. Close it first.`, 409);
  const open = await deps.offline.openFor(ctx.device.id);
  const { location, seller } = await sellerFor(deps, ctx.storeCode);
  const items = await priceList(deps, ctx.storeCode, location.address.state);
  if (open) {
    // M7e: a refresh keeps the SAME pack and number block (prices + time window renewed). Numbers are never handed
    // out twice; a new block is only issued after the old pack is closed (shift close / another person).
    if (open.shiftId !== shift.id || open.staffId !== ctx.staff.id) throw new PosAuthError("conflict", "This register still has an offline pack. Send its bills and close it first.", 409);
    const next: OfflinePack = { ...open, items, seller, placeOfSupply: location.address.state, billLimit: offlineBillLimit(env), expiresAt: new Date(now.getTime() + offlineMaxHours(env) * 3_600_000).toISOString(), refreshedAt: now.toISOString(), version: open.version + 1 };
    const saved = await deps.offline.update(open.id, open.version, next);
    if (!saved) throw new PosAuthError("conflict", "The offline pack is busy. Try again.", 409);
    return packView(saved);
  }
  const base: Omit<OfflinePack, "from" | "to"> = {
    id: `opk_${randomBytes(10).toString("hex")}`,
    deviceId: ctx.device.id,
    storeCode: ctx.storeCode,
    shiftId: shift.id,
    staffId: ctx.staff.id,
    staffName: ctx.staff.name,
    prefix: "",
    fy: financialYear(now),
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + offlineMaxHours(env) * 3_600_000).toISOString(),
    billLimit: offlineBillLimit(env),
    seller,
    placeOfSupply: location.address.state,
    items,
    status: "open",
    synced: [],
    lastUsed: null,
    cancelled: [],
    closedAt: null,
    closedBy: null,
    version: 1,
  };
  try {
    return packView(await deps.offline.issue(base, OFFLINE_BLOCK));
  } catch (e) {
    if (e instanceof OpenPackExistsError) throw new PosAuthError("conflict", "This register still has an offline pack. Send its bills and close it first.", 409);
    throw e;
  }
}

/** The register's open pack (to resume after a reload), or null. */
export async function currentPack(deps: OfflineDeps, ctx: PosContext): Promise<OfflinePackView | null> {
  const p = await deps.offline.openFor(ctx.device.id);
  return p ? packView(p) : null;
}

async function myPack(deps: OfflineDeps, ctx: PosContext, packId: unknown): Promise<OfflinePack> {
  const p = typeof packId === "string" && PACK_ID_RE.test(packId) ? await deps.offline.get(packId) : null;
  if (!p || p.deviceId !== ctx.device.id || p.storeCode !== ctx.storeCode) throw new PosAuthError("invalid_input", "Unknown offline pack.", 404);
  return p;
}

type BillResult = { number: string; status: "recorded" | "already" | "rejected"; reason?: string; short?: { productId: string; size: string; qty: number }[]; late?: boolean };

/** Parses one queued bill from the register (shape only; prices come from the pack). */
function parseBill(raw: unknown): { seq: number; number: string; at: Date; lines: { productId: string; size: string; qty: number }[]; tendered: number } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const at = typeof o.at === "string" ? new Date(o.at) : null;
  if (!Number.isSafeInteger(o.seq) || typeof o.number !== "string" || !at || Number.isNaN(at.getTime()) || !Array.isArray(o.lines) || !Number.isSafeInteger(o.tendered)) return null;
  const lines = (o.lines as unknown[]).map((l) => {
    const x = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
    return typeof x.productId === "string" && x.productId.length <= 64 && typeof x.size === "string" && x.size.length <= 16 && Number.isSafeInteger(x.qty) ? { productId: x.productId, size: x.size, qty: x.qty as number } : null;
  });
  if (lines.some((l) => l === null)) return null;
  return { seq: o.seq as number, number: o.number, at, lines: lines as { productId: string; size: string; qty: number }[], tendered: o.tendered as number };
}

/** Step 3 (online again): records queued bills, then (optionally) closes the pack. */
export async function syncPack(deps: OfflineDeps, ctx: PosContext, input: { packId: unknown; bills: unknown; close?: unknown }, now = new Date()) {
  const pack = await myPack(deps, ctx, input.packId);
  // M7e (security review): a closed pack takes no more bills — its numbers are settled (recorded or missing).
  if (pack.status !== "open") {
    securityEvent("pos_offline_bill_rejected", { store: pack.storeCode, pack: pack.id });
    throw new PosAuthError("conflict", "This offline pack is closed. Its bills can't be added any more — ask head office.", 409);
  }
  if (!Array.isArray(input.bills) || input.bills.length > MAX_BILLS_PER_SYNC) throw new PosAuthError("invalid_input", `Send up to ${MAX_BILLS_PER_SYNC} bills at a time.`, 422);
  const results: BillResult[] = [];
  for (const raw of input.bills) {
    const b = parseBill(raw);
    if (!b) {
      results.push({ number: "?", status: "rejected", reason: "Unreadable bill." });
      continue;
    }
    results.push(await recordBill(deps, pack, b, now));
  }
  let closed: { missing: number[] } | null = null;
  if (input.close !== undefined && input.close !== null) closed = await closePack(deps, ctx, { packId: pack.id, lastUsed: (input.close as { lastUsed?: unknown })?.lastUsed }, now);
  return { results, closed };
}

async function recordBill(deps: OfflineDeps, pack: OfflinePack, b: NonNullable<ReturnType<typeof parseBill>>, now: Date): Promise<BillResult> {
  const reject = (reason: string): BillResult => {
    securityEvent("pos_offline_bill_rejected", { store: pack.storeCode, pack: pack.id });
    return { number: b.number, status: "rejected", reason };
  };
  if (b.seq < pack.from || b.seq > pack.to || b.number !== offlineNumber(pack, b.seq)) return reject("The bill number isn't from this register's offline block.");
  const t = b.at.getTime();
  if (t < Date.parse(pack.issuedAt) || t > now.getTime() + CLOCK_SKEW_MS) return reject("The bill's time is outside the offline period.");
  if (financialYear(b.at) !== pack.fy) return reject("The bill is from another financial year.");
  const existing = await deps.sales.byKey(pack.deviceId, `offline-${b.number}`);
  // A number already recorded under ANOTHER pack is never "the same bill" (defence in depth: numbers are never reissued).
  if (existing && existing.offline?.packId !== pack.id) {
    securityEvent("pos_offline_number_reuse", { store: pack.storeCode, pack: pack.id });
    return reject("This bill number was already used by another offline pack.");
  }
  if (existing) {
    await markSynced(deps, pack.id, b.seq);
    return { number: b.number, status: "already" };
  }
  let priced: ReturnType<typeof offlineBill>;
  try {
    priced = offlineBill(pack, b.lines, b.tendered);
  } catch (e) {
    if (e instanceof OfflineBillError) return reject(e.message);
    throw e;
  }
  const at = b.at.toISOString();
  const sale: Omit<PosSale, "number"> = {
    id: `sale_${randomBytes(10).toString("hex")}`,
    storeCode: pack.storeCode,
    deviceId: pack.deviceId,
    shiftId: pack.shiftId,
    cashierId: pack.staffId,
    cashierName: pack.staffName,
    key: `offline-${b.number}`,
    businessDate: istDate(b.at),
    createdAt: at,
    status: "completed",
    seller: pack.seller,
    placeOfSupply: pack.placeOfSupply,
    lines: priced.lines,
    totals: priced.totals,
    tenders: [{ type: "cash", amount: priced.cash.amount, tendered: priced.cash.tendered, change: priced.cash.change }],
    offline: { packId: pack.id, madeAt: at, syncedAt: now.toISOString(), short: [] },
  };
  try {
    const done = await deps.sales.complete({ sale, prefix: pack.prefix, fy: pack.fy, shift: { id: pack.shiftId, cashIn: priced.cash.amount, amount: priced.totals.payable }, offline: { number: b.number } });
    await markSynced(deps, pack.id, b.seq);
    const short = done.sale.offline?.short ?? [];
    return { number: b.number, status: done.replay ? "already" : "recorded", ...(short.length ? { short } : {}), ...(t > Date.parse(pack.expiresAt) ? { late: true } : {}) };
  } catch (e) {
    if (e instanceof SaleShiftClosedError) return reject("The shift of this offline pack is closed. Ask head office.");
    throw e;
  }
}

async function markSynced(deps: OfflineDeps, id: string, seq: number) {
  for (let i = 0; i < 10; i++) {
    const cur = await deps.offline.get(id);
    if (!cur || cur.synced.includes(seq)) return;
    if (await deps.offline.update(id, cur.version, { ...cur, synced: [...cur.synced, seq].sort((a, b) => a - b), version: cur.version + 1 })) return;
  }
}

/**
 * Step 4: closes the pack. `lastUsed` = the highest number the register printed (from its own counter, kept apart
 * from the queue). Printed-but-never-sent numbers are listed as **missing**; numbers after `lastUsed` as **unused**.
 * M7e (security review): no number of a closed pack is ever issued again — the register's word about what it
 * printed can't be trusted, so the series moves on past the whole block (unused numbers = "cancelled, never
 * issued" in the GSTR-1 document summary). Packs are refreshed in place, so this happens about once per shift.
 */
export async function closePack(deps: Pick<OfflineDeps, "offline">, ctx: Pick<PosContext, "device" | "storeCode" | "staff">, input: { packId: unknown; lastUsed: unknown }, now = new Date(), by?: string) {
  for (let i = 0; i < 10; i++) {
    const pack = await myPack(deps as OfflineDeps, ctx as PosContext, input.packId);
    if (pack.status !== "open") return { missing: pack.cancelled };
    const maxSynced = pack.synced.length ? Math.max(...pack.synced) : pack.from - 1;
    const reported = Number.isSafeInteger(input.lastUsed) && (input.lastUsed as number) >= pack.from - 1 && (input.lastUsed as number) <= pack.to ? (input.lastUsed as number) : null;
    if (input.lastUsed !== null && input.lastUsed !== undefined && reported === null) throw new PosAuthError("invalid_input", "Invalid last bill number.", 422);
    const last = Math.max(maxSynced, reported ?? maxSynced);
    const missing: number[] = [];
    for (let n = pack.from; n <= last; n++) if (!pack.synced.includes(n)) missing.push(n);
    const unused: number[] = [];
    for (let n = last + 1; n <= pack.to; n++) unused.push(n);
    const next: OfflinePack = { ...pack, status: "closed", lastUsed: reported, cancelled: missing, unused, closedAt: now.toISOString(), closedBy: by ?? ctx.staff.id, version: pack.version + 1 };
    // returnFrom = to + 1 → the series never goes back.
    const saved = await deps.offline.close(pack.id, pack.version, next, pack.to + 1);
    if (saved) {
      if (missing.length) securityEvent("pos_offline_bills_missing", { store: pack.storeCode, pack: pack.id, count: missing.length });
      return { missing };
    }
  }
  throw new PosAuthError("conflict", "The offline pack is busy. Try again.", 409);
}

/** Admin (lost / broken register): closes its open pack; every number not received is listed as missing. */
export async function adminClosePack(deps: Pick<OfflineDeps, "offline">, packId: string, adminId: string, now = new Date()) {
  const p = PACK_ID_RE.test(packId) ? await deps.offline.get(packId) : null;
  if (!p) throw new PosAuthError("invalid_input", "Unknown offline pack.", 404);
  return closePack(deps, { device: { id: p.deviceId } as PosContext["device"], storeCode: p.storeCode, staff: { id: adminId } as PosContext["staff"] }, { packId, lastUsed: p.to }, now, `admin:${adminId}`);
}

/** What the admin sees: no price list. */
export const packSummary = (p: OfflinePack) => ({ id: p.id, storeCode: p.storeCode, deviceId: p.deviceId, staffName: p.staffName, status: p.status, numbers: `${offlineNumber(p, p.from)} – ${offlineNumber(p, p.to)}`, issuedAt: p.issuedAt, refreshedAt: p.refreshedAt ?? null, expiresAt: p.expiresAt, synced: p.synced.length, missing: p.cancelled.map((n) => offlineNumber(p, n)), unused: (p.unused ?? []).map((n) => offlineNumber(p, n)), closedAt: p.closedAt, closedBy: p.closedBy });
