import { CommerceError, type CommerceAdapter } from "@/lib/commerce/types";
import { resolveStockLedger, StockError, type StockLedger } from "@/lib/stock/ledger";
import type { Order, OrderStore } from "./store";

/**
 * Where an order's stock comes from — the ONE switch every checkout / cancel path goes through (M7c):
 * - a delivery order: the online warehouse through `commerce.inventory` (reserve → commit, or release / restock);
 * - a click & collect order: the chosen store's shelf in the stock ledger. The units are taken at placement
 *   (`sale` movement) and put back (`restock`) if payment fails, the order expires, is cancelled or isn't collected.
 *
 * Store holds are idempotent: each hold / release has its own ledger reference (`cc:<order>:hold:<n>` /
 * `cc:<order>:release:<n>`, UNIQUE in the ledger), and the order records `holdSeq` / `stockHeld` after the move.
 * A crash between the move and the order update is repaired by the next call (same reference = no second move;
 * a release also looks for a hold the order didn't record).
 */
export interface OrderStockDeps {
  commerce: CommerceAdapter;
  orders: OrderStore;
  /** Store stock (default: resolveStockLedger()). */
  storeStock?: StockLedger;
}

type Line = { productId: string; size: string; quantity: number };
const items = (o: Pick<Order, "lines">): Line[] => o.lines.map((l) => ({ productId: l.productId, size: l.size, quantity: l.quantity }));
/** One move per product + size (the ledger allows one line per location and size). */
function merged(o: Pick<Order, "lines">): Line[] {
  const m = new Map<string, Line>();
  for (const l of items(o)) {
    const k = `${l.productId}::${l.size}`;
    const cur = m.get(k);
    m.set(k, cur ? { ...cur, quantity: cur.quantity + l.quantity } : { ...l });
  }
  return [...m.values()];
}
const ledger = (deps: OrderStockDeps) => deps.storeStock ?? resolveStockLedger();
const holdRef = (n: string, seq: number) => `cc:${n}:hold:${seq}`;
const releaseRef = (n: string, seq: number) => `cc:${n}:release:${seq}`;

/** Takes the order's stock (all or nothing). CommerceError("out_of_stock") when short. */
export async function holdOrderStock(deps: OrderStockDeps, order: Order, ttlMs: number, now = new Date()): Promise<void> {
  if (!order.collect) return deps.commerce.inventory.reserve(order.id, items(order), ttlMs, now);
  const cur = (await deps.orders.get(order.number)) ?? order;
  if (!cur.collect || cur.collect.stockHeld) return;
  const seq = cur.collect.holdSeq + 1;
  const store = cur.collect.storeCode;
  try {
    await ledger(deps).apply(holdRef(cur.number, seq), merged(cur).map((l) => ({ locationCode: store, productId: l.productId, size: l.size, delta: -l.quantity, reason: "sale" as const })), { actor: null, note: `Click & collect ${cur.number}` }, now);
  } catch (e) {
    if (e instanceof StockError && e.code === "below_zero") throw new CommerceError("out_of_stock", "Some items just sold out at this store.");
    throw e;
  }
  await deps.orders.update(cur.number, (o) => {
    if (o.collect) o.collect = { ...o.collect, stockHeld: true, holdSeq: seq };
  });
}

/** After payment: the warehouse hold becomes a sale. Store stock was already taken at placement. */
export async function commitOrderStock(deps: OrderStockDeps, order: Order): Promise<void> {
  if (!order.collect) await deps.commerce.inventory.commit(order.id);
}

export async function isOrderStockHeld(deps: OrderStockDeps, order: Order, now = new Date()): Promise<boolean> {
  if (!order.collect) return deps.commerce.inventory.isHeld(order.id, now);
  const cur = (await deps.orders.get(order.number)) ?? order;
  return !!cur.collect?.stockHeld;
}

/** A hold whose ledger move happened but the order never recorded it (crash between the two). */
async function unrecordedHold(deps: OrderStockDeps, o: Order): Promise<number | null> {
  const first = merged(o)[0];
  if (!o.collect || !first) return null;
  const seq = o.collect.holdSeq + 1;
  const hist = await ledger(deps).history(o.collect.storeCode, first.productId, first.size, 200);
  return hist.some((m) => m.ref.startsWith(`${holdRef(o.number, seq)}#`)) ? seq : null;
}

/** Gives back stock held for an unpaid / failed / expired order. */
export async function releaseOrderStock(deps: OrderStockDeps, order: Order, now = new Date()): Promise<void> {
  if (!order.collect) return deps.commerce.inventory.release(order.id);
  await putBack(deps, order, now);
}

/** Puts a cancelled (paid) order's units back where they came from. `ref` is the warehouse restock reference. */
export async function restockOrder(deps: OrderStockDeps, ref: string, order: Order, now = new Date()): Promise<void> {
  if (!order.collect) return deps.commerce.inventory.restock(ref, items(order));
  await putBack(deps, order, now);
}

async function putBack(deps: OrderStockDeps, order: Order, now: Date) {
  const cur = (await deps.orders.get(order.number)) ?? order;
  if (!cur.collect) return;
  const seq = cur.collect.stockHeld ? cur.collect.holdSeq : await unrecordedHold(deps, cur);
  if (seq === null) return; // nothing held
  const store = cur.collect.storeCode;
  await ledger(deps).apply(releaseRef(cur.number, seq), merged(cur).map((l) => ({ locationCode: store, productId: l.productId, size: l.size, delta: l.quantity, reason: "restock" as const })), { actor: null, note: `Click & collect ${cur.number} not completed` }, now);
  await deps.orders.update(cur.number, (o) => {
    if (o.collect) o.collect = { ...o.collect, stockHeld: false, holdSeq: Math.max(o.collect.holdSeq, seq) };
  });
}
