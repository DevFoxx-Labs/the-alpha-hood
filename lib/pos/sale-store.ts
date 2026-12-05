import { dbStores } from "@/lib/db";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import { formatDocumentNumber, seriesCounter } from "@/lib/orders/document-series";
import { resolveStockLedger, type StockLedger } from "@/lib/stock/ledger";
import type { StockMove } from "@/lib/stock/types";
import type { PosSale, SaleReprint, SaleVoid } from "./sale-types";
import { resolveShifts, type ShiftStore } from "./shift-store";

/**
 * POS-M1c sales on the own backend. `complete` is ONE transaction (POS-PAY-07, POS-BILL-02):
 * the register's open shift is locked → the store's stock goes down (refused if short) → the next number of the
 * store's GST series is taken → the shift's cash is updated → the bill is written. If anything fails nothing
 * happened — no stock sold, no number burnt (gap-free). A retried key returns the bill already made (`replay`).
 */
export interface CompleteSaleInput {
  sale: Omit<PosSale, "number">;
  prefix: string;
  fy: string;
  /** Cash that stays in the drawer (cash tendered − change) and the bill amount. */
  shift: { id: string; cashIn: number; amount: number };
  /**
   * POS-M7d: a bill made offline. Its number was printed already (the register's offline block), so no counter is
   * taken; the sale happened, so stock goes down only as far as the shelf record allows and the rest is recorded in
   * `sale.offline.short` (never refused).
   */
  offline?: { number: string };
}

/** POS-M7d: how much of each move the shelf can give; the rest is short. Pure. */
export function clampMoves(moves: StockMove[], onHand: (m: StockMove) => number): { moves: StockMove[]; short: { productId: string; size: string; qty: number }[] } {
  const out: StockMove[] = [];
  const short: { productId: string; size: string; qty: number }[] = [];
  for (const m of moves) {
    const take = Math.min(-m.delta, Math.max(0, onHand(m)));
    if (take > 0) out.push({ ...m, delta: -take });
    if (take < -m.delta) short.push({ productId: m.productId, size: m.size, qty: -m.delta - take });
  }
  return { moves: out, short };
}

export const withShort = (sale: PosSale, short: { productId: string; size: string; qty: number }[]): PosSale => (sale.offline ? { ...sale, offline: { ...sale.offline, short } } : sale);

/** POS-BILL-07 void: one transaction — bill still "completed" + its shift still open → stock back, drawer down. */
export interface VoidSaleInput {
  saleId: string;
  shiftId: string;
  entry: SaleVoid;
  /** Cash that leaves the drawer again, and the bill amount. */
  cashOut: number;
  amount: number;
}

export interface SaleStore {
  complete(input: CompleteSaleInput): Promise<{ sale: PosSale; replay: boolean }>;
  /** Throws SaleNotVoidableError when the bill is no longer "completed", SaleShiftClosedError when the shift closed. */
  void(input: VoidSaleInput): Promise<PosSale>;
  /** Appends a reprint record (the bill itself never changes). */
  reprint(id: string, entry: SaleReprint): Promise<PosSale | null>;
  get(id: string): Promise<PosSale | null>;
  /** POS-RET-01: the bill by its GST number (scanned from the receipt barcode or typed). */
  byNumber(number: string): Promise<PosSale | null>;
  byKey(deviceId: string, key: string): Promise<PosSale | null>;
  list(q: { storeCode?: string; shiftId?: string; customerId?: string; from?: string; to?: string; limit?: number }): Promise<PosSale[]>;
  /** DPDP erasure: removes the customer link from their bills (the tax record itself stays). Returns how many. */
  forgetCustomer(customerId: string): Promise<number>;
}

export class SaleShiftClosedError extends Error {
  constructor() {
    super("The shift is not open");
    this.name = "SaleShiftClosedError";
  }
}

export class SaleNotVoidableError extends Error {
  constructor() {
    super("The bill is already voided");
    this.name = "SaleNotVoidableError";
  }
}

export const saleBatchRef = (saleId: string) => `pos-sale:${saleId}`;
export const saleMoves = (s: Pick<PosSale, "storeCode" | "lines">): StockMove[] => s.lines.map((l) => ({ locationCode: s.storeCode, productId: l.productId, size: l.size, delta: -l.qty, reason: "sale" }));
export const saleMoveNote = (s: Pick<PosSale, "id">) => `POS sale ${s.id}`;
export const voidBatchRef = (saleId: string) => `pos-void:${saleId}`;
export const voidMoves = (s: Pick<PosSale, "storeCode" | "lines">): StockMove[] => s.lines.map((l) => ({ locationCode: s.storeCode, productId: l.productId, size: l.size, delta: l.qty, reason: "void" }));

export function createMemorySaleStore(ledger: StockLedger, shifts: ShiftStore): SaleStore & { _patch: (id: string, patch: Partial<PosSale>) => void } {
  const rows = new Map<string, PosSale>();
  const counters = new Map<string, number>();
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
  const byKey = async (deviceId: string, key: string) => [...rows.values()].find((s) => s.deviceId === deviceId && s.key === key) ?? null;
  const copy = (s: PosSale | null) => (s ? (structuredClone(s) as PosSale) : null);
  return {
    complete: (input) =>
      serial(async () => {
        const prior = await byKey(input.sale.deviceId, input.sale.key);
        if (prior) return { sale: copy(prior)!, replay: true };
        const shift = await shifts.get(input.shift.id);
        if (!shift || shift.status !== "open") throw new SaleShiftClosedError();
        if (input.offline && [...rows.values()].some((s) => s.number === input.offline!.number)) throw new Error("duplicate bill number");
        let short: { productId: string; size: string; qty: number }[] = [];
        if (input.offline) {
          const levels = await ledger.levels({ locationCodes: [input.sale.storeCode], productIds: input.sale.lines.map((l) => l.productId) });
          const c = clampMoves(saleMoves(input.sale), (m) => levels.find((l) => l.productId === m.productId && l.size === m.size)?.onHand ?? 0);
          short = c.short;
          if (c.moves.length) await ledger.apply(saleBatchRef(input.sale.id), c.moves, { actor: input.sale.cashierId, note: saleMoveNote(input.sale) }, new Date(input.sale.createdAt));
        } else {
          await ledger.apply(saleBatchRef(input.sale.id), saleMoves(input.sale), { actor: input.sale.cashierId, note: saleMoveNote(input.sale) }, new Date(input.sale.createdAt));
        }
        let number: string;
        if (input.offline) number = input.offline.number;
        else {
          const counter = seriesCounter(input.prefix, input.fy);
          const seq = (counters.get(counter) ?? 0) + 1;
          number = formatDocumentNumber(input.prefix, input.fy, seq);
          counters.set(counter, seq);
        }
        for (let i = 0; i < 10; i++) {
          const cur = await shifts.get(input.shift.id);
          if (!cur) break;
          if (await shifts.update(cur.id, cur, { ...cur, cashSales: cur.cashSales + input.shift.cashIn, sales: cur.sales + input.shift.amount, version: cur.version + 1 })) break;
        }
        const sale: PosSale = withShort({ ...input.sale, number }, short);
        rows.set(sale.id, structuredClone(sale));
        return { sale, replay: false };
      }),
    void: (input) =>
      serial(async () => {
        const s = rows.get(input.saleId);
        if (!s || s.status !== "completed" || Object.values(s.returned ?? {}).some((n) => n > 0)) throw new SaleNotVoidableError();
        const shift = await shifts.get(input.shiftId);
        if (!shift || shift.status !== "open" || s.shiftId !== shift.id) throw new SaleShiftClosedError();
        await ledger.apply(voidBatchRef(s.id), voidMoves(s), { actor: input.entry.by, note: `POS void ${s.number}` }, new Date(input.entry.at));
        for (let i = 0; i < 10; i++) {
          const cur = await shifts.get(input.shiftId);
          if (!cur) break;
          if (await shifts.update(cur.id, cur, { ...cur, cashSales: cur.cashSales - input.cashOut, sales: cur.sales - input.amount, version: cur.version + 1 })) break;
        }
        const next: PosSale = { ...s, status: "voided", void: input.entry };
        rows.set(s.id, structuredClone(next));
        return copy(next)!;
      }),
    reprint: (id, entry) =>
      serial(async () => {
        const s = rows.get(id);
        if (!s) return null;
        const next: PosSale = { ...s, reprints: [...(s.reprints ?? []), entry] };
        rows.set(id, structuredClone(next));
        return copy(next);
      }),
    /** Memory only: lets the memory return store record returned / refunded amounts on the bill. */
    _patch: (id, patch) => {
      const s = rows.get(id);
      if (s) rows.set(id, structuredClone({ ...s, ...patch }));
    },
    forgetCustomer: (customerId) =>
      serial(async () => {
        let n = 0;
        for (const [id, s] of rows) {
          if (s.customer?.id !== customerId) continue;
          rows.set(id, { ...s, customer: null });
          n++;
        }
        return n;
      }),
    get: async (id) => copy(rows.get(id) ?? null),
    byNumber: async (number) => copy([...rows.values()].find((s) => s.number === number) ?? null),
    byKey: async (d, k) => copy(await byKey(d, k)),
    list: async (q) =>
      [...rows.values()]
        .filter((s) => (!q.storeCode || s.storeCode === q.storeCode) && (!q.shiftId || s.shiftId === q.shiftId) && (!q.customerId || s.customer?.id === q.customerId) && (!q.from || s.businessDate >= q.from) && (!q.to || s.businessDate <= q.to))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, Math.min(q.limit ?? 200, 1000))
        .map((s) => copy(s)!),
  };
}

export function resolveSales(env: Env = process.env): SaleStore {
  const db = dbStores(env);
  if (db) return db.sales;
  if (mockDataAllowed(env)) return devSingleton("pos-sales", () => createMemorySaleStore(resolveStockLedger(env), resolveShifts(env)));
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("POS sales");
  };
  return { complete: fail, void: fail, reprint: fail, get: fail, byNumber: fail, byKey: fail, list: fail, forgetCustomer: fail };
}
