import { dbStores } from "@/lib/db";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import { formatDocumentNumber, seriesCounter } from "@/lib/orders/document-series";
import { resolveStockLedger, type StockLedger } from "@/lib/stock/ledger";
import type { StockMove } from "@/lib/stock/types";
import type { PosReturn } from "./return-types";
import { resolveSales, type SaleStore } from "./sale-store";
import type { PosSale } from "./sale-types";
import { resolveShifts, type ShiftStore } from "./shift-store";

/**
 * POS-M3a returns storage. `create` is ONE transaction: the bill row is locked (so two returns of the same bill can't
 * both pass the "how many are left" check) → `build` plans the return from the bill AS LOCKED → sellable items go back
 * into the store's stock → the store's credit-note series gives the next number → the shift's cash refunds go up →
 * the bill records what was returned / refunded → the return is written. A failure changes nothing (gap-free series).
 */
export interface ReturnBuild {
  ret: Omit<PosReturn, "number">;
  /** Per bill line index → units returned so far INCLUDING this return; per tender index → refunded so far. */
  returned: Record<string, number>;
  refundedTenders: number[];
  /** Cash handed back from the drawer. */
  cashOut: number;
}

export interface CreateReturnInput {
  saleId: string;
  deviceId: string;
  key: string;
  shiftId: string;
  prefix: string;
  fy: string;
  build: (sale: PosSale) => ReturnBuild;
}

export interface PosReturnStore {
  create(input: CreateReturnInput): Promise<{ ret: PosReturn; replay: boolean }>;
  get(id: string): Promise<PosReturn | null>;
  byKey(deviceId: string, key: string): Promise<PosReturn | null>;
  list(q: { storeCode?: string; saleId?: string; shiftId?: string; from?: string; to?: string; limit?: number }): Promise<PosReturn[]>;
  /** After a gateway refund (UPI QR) succeeds / fails: the status of that part (the rest never changes). */
  setRefundStatus(id: string, paymentId: string, status: "refunded" | "refund_due"): Promise<void>;
}

export class ReturnBillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReturnBillError";
  }
}

export const returnBatchRef = (id: string) => `pos-return:${id}`;
export const returnMoves = (r: Pick<PosReturn, "storeCode" | "lines">): StockMove[] =>
  r.lines.filter((l) => l.condition === "sellable").map((l) => ({ locationCode: r.storeCode, productId: l.productId, size: l.size, delta: l.qty, reason: "return" as const }));

export function createMemoryReturnStore(sales: SaleStore & { _patch?: (id: string, patch: Partial<PosSale>) => void }, ledger: StockLedger, shifts: ShiftStore): PosReturnStore {
  const rows = new Map<string, PosReturn>();
  const counters = new Map<string, number>();
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
  const copy = <T>(v: T | null | undefined): T | null => (v ? (structuredClone(v) as T) : null);
  const byKey = (d: string, k: string) => [...rows.values()].find((r) => r.deviceId === d && r.key === k) ?? null;
  return {
    create: (input) =>
      serial(async () => {
        const prior = byKey(input.deviceId, input.key);
        if (prior) return { ret: copy(prior)!, replay: true };
        const sale = await sales.get(input.saleId);
        if (!sale || sale.status !== "completed") throw new ReturnBillError("This bill can't take a return.");
        const shift = await shifts.get(input.shiftId);
        if (!shift || shift.status !== "open") throw new ReturnBillError("Open a shift first.");
        const b = input.build(sale);
        const moves = returnMoves(b.ret);
        if (moves.length) await ledger.apply(returnBatchRef(b.ret.id), moves, { actor: b.ret.staffId, note: `POS return on ${sale.number}` }, new Date(b.ret.createdAt));
        const counter = seriesCounter(input.prefix, input.fy);
        const seq = (counters.get(counter) ?? 0) + 1;
        const number = formatDocumentNumber(input.prefix, input.fy, seq);
        counters.set(counter, seq);
        for (let i = 0; i < 10; i++) {
          const cur = await shifts.get(input.shiftId);
          if (!cur) break;
          if (await shifts.update(cur.id, cur, { ...cur, cashRefunds: cur.cashRefunds + b.cashOut, version: cur.version + 1 })) break;
        }
        if (!sales._patch) throw new Error("memory sale store without _patch");
        sales._patch(sale.id, { returned: b.returned, refundedTenders: b.refundedTenders });
        const ret: PosReturn = { ...b.ret, number };
        rows.set(ret.id, structuredClone(ret));
        return { ret, replay: false };
      }),
    get: async (id) => copy(rows.get(id)),
    byKey: async (d, k) => copy(byKey(d, k)),
    list: async (q) =>
      [...rows.values()]
        .filter((r) => (!q.storeCode || r.storeCode === q.storeCode) && (!q.saleId || r.saleId === q.saleId) && (!q.shiftId || r.shiftId === q.shiftId) && (!q.from || r.businessDate >= q.from) && (!q.to || r.businessDate <= q.to))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, Math.min(q.limit ?? 200, 1000))
        .map((r) => copy(r)!),
    setRefundStatus: (id, paymentId, status) =>
      serial(async () => {
        const r = rows.get(id);
        if (!r) return;
        rows.set(id, { ...r, refunds: r.refunds.map((p) => (p.type === "upi_qr" && p.paymentId === paymentId ? { ...p, status } : p)) });
      }),
  };
}

export function resolvePosReturns(env: Env = process.env): PosReturnStore {
  const db = dbStores(env);
  if (db) return db.posReturns;
  if (mockDataAllowed(env)) return devSingleton("pos-returns", () => createMemoryReturnStore(resolveSales(env) as SaleStore & { _patch?: (id: string, p: Partial<PosSale>) => void }, resolveStockLedger(env), resolveShifts(env)));
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("POS returns");
  };
  return { create: fail, get: fail, byKey: fail, list: fail, setRefundStatus: fail };
}
