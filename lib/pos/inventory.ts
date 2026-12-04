import type { CommerceAdapter } from "@/lib/commerce/types";
import type { CodeIndex } from "@/lib/codes/resolve";
import type { LocationStore } from "@/lib/locations/store";
import { DEFAULT_WAREHOUSE_CODE, type Location } from "@/lib/locations/types";
import { StockError, type StockLedger } from "@/lib/stock/ledger";
import { postCount, previewCount, scanStoreChange } from "@/lib/stock/scan-ops";
import { cancelTransfer, createTransfer, dispatchTransfer, receiveTransfer, type TransferStore } from "@/lib/stock/transfers";
import type { Transfer } from "@/lib/stock/types";
import { PosAuthError, type PosContext } from "./auth";
import type { SaleStore } from "./sale-store";

/**
 * POS-M4 store inventory at the register (POS-STK-03…05, POS-STK-07) — the store lead (`pos.stock`) works on THEIR
 * store only, through the same stock services the admin uses (one rule per thing):
 * - transfers: ask the warehouse / another store for stock (request), send stock from here (dispatch, scan out),
 *   take in what arrived here (receive, scan in; shortfall needs a note), cancel a request of this store;
 * - stock count by scan (preview → post; racks group it; "zero the unscanned sizes" for a full count of a product);
 * - found / damaged by scan (damaged = out of sellable stock), including "sold but not in the system" (found +
 *   a note), which also asks for a count of that product;
 * - low stock here + a simple refill suggestion from the last 14 days of sales.
 * The admin keeps everything for every location (Admin → Stock / Transfers).
 */
export interface InventoryDeps {
  commerce: CommerceAdapter;
  locations: LocationStore;
  transfers: TransferStore;
  ledger: StockLedger;
  index: CodeIndex;
  sales: SaleStore;
}

const actorOf = (ctx: PosContext) => `pos:${ctx.staff.id}`;

const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof StockError) throw new PosAuthError(e.code === "below_zero" ? "out_of_stock" : "invalid_input", e.message, e.code === "below_zero" ? 409 : 422);
    throw e;
  }
};

async function here(deps: InventoryDeps, ctx: PosContext): Promise<Location> {
  const loc = await deps.locations.getByCode(ctx.storeCode);
  if (!loc) throw new PosAuthError("not_ready", "Store not found.", 409);
  return loc;
}

/** Transfers that touch this store (to or from), newest first; the warehouse's internal moves never show. */
export async function storeTransfers(deps: InventoryDeps, ctx: PosContext) {
  const list = await deps.transfers.list({ location: ctx.storeCode, limit: 100 });
  const products = new Map<string, string>();
  for (const t of list) for (const l of t.lines) if (!products.has(l.productId)) products.set(l.productId, (await deps.commerce.getProductById(l.productId))?.title ?? l.productId);
  return list.map((t) => ({ ...t, direction: t.toCode === ctx.storeCode ? ("in" as const) : ("out" as const), titles: Object.fromEntries(t.lines.map((l) => [l.productId, products.get(l.productId) ?? l.productId])) }));
}

async function mine(deps: InventoryDeps, ctx: PosContext, id: unknown, side: "to" | "from" | "either"): Promise<Transfer> {
  const t = typeof id === "string" && /^trf_[a-f0-9]{20}$/.test(id) ? await deps.transfers.get(id) : null;
  const ok = t && (side === "to" ? t.toCode === ctx.storeCode : side === "from" ? t.fromCode === ctx.storeCode : t.toCode === ctx.storeCode || t.fromCode === ctx.storeCode);
  if (!t || !ok) throw new PosAuthError("invalid_input", "Transfer not found for this store.", 404);
  return t;
}

/** POS-STK-04 request: stock FOR this store, from the warehouse or another store (never from here to elsewhere). */
export async function requestStock(deps: InventoryDeps, ctx: PosContext, input: { fromCode: unknown; lines: unknown; note: unknown }, now = new Date()) {
  return wrap(async () => {
    const fromCode = typeof input.fromCode === "string" ? input.fromCode : DEFAULT_WAREHOUSE_CODE;
    if (fromCode === ctx.storeCode) throw new PosAuthError("invalid_input", "Ask another location for stock.", 422);
    const from = await deps.locations.getByCode(fromCode);
    if (!from) throw new PosAuthError("invalid_input", "Unknown location.", 422);
    const to = await here(deps, ctx);
    return createTransfer(deps, { fromId: from.id, toId: to.id, lines: input.lines, note: input.note }, actorOf(ctx), now);
  });
}

/** POS-STK-04 dispatch: only a transfer FROM this store; the parcel is scanned and must match exactly. */
export async function sendStock(deps: InventoryDeps, ctx: PosContext, input: { id: unknown; version: unknown; scanned: unknown; note?: unknown }, now = new Date()) {
  return wrap(async () => {
    const t = await mine(deps, ctx, input.id, "from");
    if (!Array.isArray(input.scanned)) throw new PosAuthError("invalid_input", "Scan every piece going into the parcel.", 422);
    const r = await dispatchTransfer(deps, { id: t.id, version: input.version, note: input.note ?? "", scanned: input.scanned }, actorOf(ctx), now);
    if (!r) throw new PosAuthError("conflict", "The transfer changed meanwhile. Reload.", 409);
    return r;
  });
}

/** POS-STK-04 receive: only a transfer TO this store; what arrived = what was scanned (shortfall → note). */
export async function receiveStock(deps: InventoryDeps, ctx: PosContext, input: { id: unknown; version: unknown; scanned: unknown; note?: unknown }, now = new Date()) {
  return wrap(async () => {
    const t = await mine(deps, ctx, input.id, "to");
    if (!Array.isArray(input.scanned)) throw new PosAuthError("invalid_input", "Scan every piece that arrived.", 422);
    const r = await receiveTransfer(deps, { id: t.id, version: input.version, note: input.note ?? "", scanned: input.scanned }, actorOf(ctx), now);
    if (!r) throw new PosAuthError("conflict", "The transfer changed meanwhile. Reload.", 409);
    return r;
  });
}

/** Cancel a request that touches this store and hasn't been sent yet. */
export async function cancelStockRequest(deps: InventoryDeps, ctx: PosContext, input: { id: unknown; version: unknown; note: unknown }, now = new Date()) {
  return wrap(async () => {
    const t = await mine(deps, ctx, input.id, "either");
    const r = await cancelTransfer(deps, { id: t.id, version: input.version, note: input.note }, actorOf(ctx), now);
    if (!r) throw new PosAuthError("conflict", "It was already sent or changed. Reload.", 409);
    return r;
  });
}

const scanDeps = (deps: InventoryDeps) => ({ commerce: deps.commerce, locations: deps.locations, ledger: deps.ledger, index: deps.index });

/** POS-STK-05 count by scan — preview (nothing moves). */
export async function previewStoreCount(deps: InventoryDeps, ctx: PosContext, input: { scanned: unknown; zeroUnscanned: unknown }) {
  return wrap(async () => previewCount(scanDeps(deps), { locationId: (await here(deps, ctx)).id, scanned: input.scanned, zeroUnscanned: input.zeroUnscanned }));
}

/** POS-STK-05 post the count: each changed size becomes what was counted (`count` movements, with the lead's note). */
export async function postStoreCount(deps: InventoryDeps, ctx: PosContext, input: { scanned: unknown; zeroUnscanned: unknown; note: unknown; requestId: unknown }) {
  return wrap(async () => postCount(scanDeps(deps), { locationId: (await here(deps, ctx)).id, scanned: input.scanned, zeroUnscanned: input.zeroUnscanned, note: input.note, requestId: input.requestId }, actorOf(ctx)));
}

/**
 * Found / damaged by scan at this store. "Sold but not in the system" (POS-STK-03) = found with a note; the register
 * then asks for a count of those products, because the system was wrong about them.
 */
export async function storeStockChange(deps: InventoryDeps, ctx: PosContext, input: { reason: unknown; scanned: unknown; note: unknown; requestId: unknown }) {
  return wrap(async () => {
    if (input.reason !== "found" && input.reason !== "damage") throw new PosAuthError("invalid_input", "Choose found or damaged.", 422);
    return scanStoreChange(scanDeps(deps), { locationId: (await here(deps, ctx)).id, reason: input.reason, scanned: input.scanned, note: input.note, requestId: input.requestId }, actorOf(ctx));
  });
}

/** POS-STK-07: low stock here (≤ 2 of a size this store carries) with a refill suggestion from the last 14 days of sales. */
export async function lowStockHere(deps: InventoryDeps, ctx: PosContext, now = new Date()) {
  const levels = await deps.ledger.levels({ locationCodes: [ctx.storeCode] });
  const since = new Date(now.getTime() - 14 * 86_400_000 + 330 * 60_000).toISOString().slice(0, 10);
  const sold = new Map<string, number>();
  for (const s of await deps.sales.list({ storeCode: ctx.storeCode, from: since, limit: 1000 })) {
    if (s.status !== "completed") continue;
    for (const l of s.lines) sold.set(`${l.productId}::${l.size}`, (sold.get(`${l.productId}::${l.size}`) ?? 0) + l.qty - (s.returned?.[String(s.lines.indexOf(l))] ?? 0));
  }
  const low = levels.filter((l) => l.onHand <= 2).slice(0, 300);
  const snap = await deps.commerce.inventory.snapshot();
  const out = [];
  for (const l of low) {
    const k = `${l.productId}::${l.size}`;
    const sold14 = Math.max(0, sold.get(k) ?? 0);
    if (l.onHand > 0 && sold14 === 0) continue; // still on the shelf and not selling: not urgent
    const p = await deps.commerce.getProductById(l.productId);
    out.push({ productId: l.productId, size: l.size, title: p?.title ?? l.productId, here: l.onHand, sold14, suggest: Math.max(sold14 - l.onHand, l.onHand === 0 ? 2 : 0), warehouse: snap.find((x) => x.productId === l.productId && x.size === l.size)?.available ?? 0 });
  }
  return out.sort((a, b) => b.sold14 - a.sold14 || a.here - b.here).slice(0, 100);
}
