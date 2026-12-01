import { dbStores } from "@/lib/db";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import { formatDocumentNumber, seriesCounter } from "@/lib/orders/document-series";
import { resolveStockLedger, type StockLedger } from "@/lib/stock/ledger";
import type { StockMove } from "@/lib/stock/types";
import type { PosSale } from "./sale-types";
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
}

export interface SaleStore {
  complete(input: CompleteSaleInput): Promise<{ sale: PosSale; replay: boolean }>;
  get(id: string): Promise<PosSale | null>;
  byKey(deviceId: string, key: string): Promise<PosSale | null>;
  list(q: { storeCode?: string; shiftId?: string; from?: string; to?: string; limit?: number }): Promise<PosSale[]>;
}

export class SaleShiftClosedError extends Error {
  constructor() {
    super("The shift is not open");
    this.name = "SaleShiftClosedError";
  }
}

export const saleBatchRef = (saleId: string) => `pos-sale:${saleId}`;
export const saleMoves = (s: Pick<PosSale, "storeCode" | "lines">): StockMove[] => s.lines.map((l) => ({ locationCode: s.storeCode, productId: l.productId, size: l.size, delta: -l.qty, reason: "sale" }));
export const saleMoveNote = (s: Pick<PosSale, "id">) => `POS sale ${s.id}`;

export function createMemorySaleStore(ledger: StockLedger, shifts: ShiftStore): SaleStore {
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
        await ledger.apply(saleBatchRef(input.sale.id), saleMoves(input.sale), { actor: input.sale.cashierId, note: saleMoveNote(input.sale) }, new Date(input.sale.createdAt));
        const counter = seriesCounter(input.prefix, input.fy);
        const seq = (counters.get(counter) ?? 0) + 1;
        const number = formatDocumentNumber(input.prefix, input.fy, seq);
        counters.set(counter, seq);
        for (let i = 0; i < 10; i++) {
          const cur = await shifts.get(input.shift.id);
          if (!cur) break;
          if (await shifts.update(cur.id, cur, { ...cur, cashSales: cur.cashSales + input.shift.cashIn, sales: cur.sales + input.shift.amount, version: cur.version + 1 })) break;
        }
        const sale: PosSale = { ...input.sale, number };
        rows.set(sale.id, structuredClone(sale));
        return { sale, replay: false };
      }),
    get: async (id) => copy(rows.get(id) ?? null),
    byKey: async (d, k) => copy(await byKey(d, k)),
    list: async (q) =>
      [...rows.values()]
        .filter((s) => (!q.storeCode || s.storeCode === q.storeCode) && (!q.shiftId || s.shiftId === q.shiftId) && (!q.from || s.businessDate >= q.from) && (!q.to || s.businessDate <= q.to))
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
  return { complete: fail, get: fail, byKey: fail, list: fail };
}
