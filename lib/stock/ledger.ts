import { dbStores } from "@/lib/db";
import { DEFAULT_WAREHOUSE_CODE } from "@/lib/locations/types";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";

/**
 * Stock per location (OMNICHANNEL.md INV-01). Two parts, the same on every engine:
 * - `stock_levels`: units on hand per (location, product, size); never below zero (CHECK in SQL).
 * - `stock_movements`: append-only ledger. Every change of any level is one movement written in the same
 *   transaction; `ref` is UNIQUE, so a retried request is applied once.
 *
 * The online warehouse (WH-01) is the web store's pool: its level changes ONLY through `commerce.inventory`
 * (checkout holds, sales, restocks, admin adjustments), which also writes its movements. This ledger therefore
 * refuses WH-01, so nothing can move web stock around the checkout's reservation rules.
 */
export { MANUAL_REASONS, MOVE_REASONS, REASON_LABEL, type ManualReason, type MoveReason, type StockLevel, type StockMove, type StockMovement } from "./types";
import type { StockLevel, StockMove, StockMovement } from "./types";
import { MOVE_REASONS } from "./types";

export class StockError extends Error {
  constructor(
    public readonly code: "below_zero" | "invalid_input" | "warehouse_managed_by_checkout",
    message: string,
  ) {
    super(message);
    this.name = "StockError";
  }
}

export interface StockLedger {
  levels(q?: { locationCodes?: string[]; productIds?: string[] }): Promise<StockLevel[]>;
  /**
   * All-or-nothing: every move applies, or none (StockError("below_zero") names the first short line).
   * Idempotent per `batchRef` (a repeat returns false and changes nothing). Refuses WH-01.
   */
  apply(batchRef: string, moves: StockMove[], meta: { actor: string | null; note: string }, now?: Date): Promise<boolean>;
  /** Newest first. */
  history(locationCode: string, productId: string, size: string, limit?: number): Promise<StockMovement[]>;
}

export const levelKey = (locationCode: string, productId: string, size: string) => `${locationCode}::${productId}::${size}`;
export const moveRef = (batchRef: string, i: number) => `${batchRef}#${i}`;

/** Shared input checks for every engine. Returns the moves in a fixed lock order (no deadlocks). */
export function checkMoves(batchRef: string, moves: StockMove[]): StockMove[] {
  if (!/^[A-Za-z0-9:_-]{8,120}$/.test(batchRef)) throw new StockError("invalid_input", "Invalid reference");
  if (moves.length === 0 || moves.length > 200) throw new StockError("invalid_input", "1–200 lines per change");
  const seen = new Set<string>();
  for (const m of moves) {
    if (m.locationCode === DEFAULT_WAREHOUSE_CODE) throw new StockError("warehouse_managed_by_checkout", `${DEFAULT_WAREHOUSE_CODE} stock changes through the online inventory`);
    if (!Number.isInteger(m.delta) || m.delta === 0 || Math.abs(m.delta) > 10_000) throw new StockError("invalid_input", "Invalid quantity");
    if (!(MOVE_REASONS as readonly string[]).includes(m.reason)) throw new StockError("invalid_input", "Invalid reason");
    const k = levelKey(m.locationCode, m.productId, m.size);
    if (seen.has(k)) throw new StockError("invalid_input", "One line per location and size");
    seen.add(k);
  }
  return [...moves].sort((a, b) => levelKey(a.locationCode, a.productId, a.size).localeCompare(levelKey(b.locationCode, b.productId, b.size)));
}

export function createMemoryStockLedger(): StockLedger {
  const levels = new Map<string, StockLevel>();
  const movements: StockMovement[] = [];
  const batches = new Set<string>();
  return {
    async levels(q = {}) {
      return [...levels.values()]
        .filter((l) => (!q.locationCodes || q.locationCodes.includes(l.locationCode)) && (!q.productIds || q.productIds.includes(l.productId)))
        .map((l) => ({ ...l }));
    },
    async apply(batchRef, moves, meta, now = new Date()) {
      const list = checkMoves(batchRef, moves);
      if (batches.has(batchRef)) return false; // retried request: already applied
      for (const m of list) {
        const cur = levels.get(levelKey(m.locationCode, m.productId, m.size))?.onHand ?? 0;
        if (cur + m.delta < 0) throw new StockError("below_zero", `Only ${cur} of ${m.productId} ${m.size} at ${m.locationCode}`);
      }
      batches.add(batchRef);
      list.forEach((m, i) => {
        const k = levelKey(m.locationCode, m.productId, m.size);
        const onHand = (levels.get(k)?.onHand ?? 0) + m.delta;
        levels.set(k, { locationCode: m.locationCode, productId: m.productId, size: m.size, onHand });
        movements.push({ ...m, ref: moveRef(batchRef, i), onHandAfter: onHand, actor: meta.actor, note: meta.note, createdAt: now.toISOString() });
      });
      return true;
    },
    async history(locationCode, productId, size, limit = 100) {
      return movements
        .filter((m) => m.locationCode === locationCode && m.productId === productId && m.size === size)
        .reverse()
        .slice(0, limit)
        .map((m) => ({ ...m }));
    },
  };
}

export function resolveStockLedger(env: Env = process.env): StockLedger {
  const db = dbStores(env);
  if (db) return db.stock;
  if (mockDataAllowed(env)) return devSingleton("stock-ledger", createMemoryStockLedger);
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("Store stock");
  };
  return { levels: fail, apply: fail, history: fail };
}
