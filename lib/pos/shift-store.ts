import { dbStores } from "@/lib/db";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import type { Shift } from "./shift-types";

/**
 * Shift storage (POS-M1b). **One open shift per register** is a database rule (UNIQUE `open_device`, set only while
 * the shift is open). Every change is conditional on (status, version), so two taps / two people can't interleave.
 */
export interface ShiftStore {
  /** Throws ShiftConflictError when this register already has an open shift. */
  create(s: Shift): Promise<Shift>;
  get(id: string): Promise<Shift | null>;
  openFor(deviceId: string): Promise<Shift | null>;
  /** The most recently closed shift of a register (for the float check). */
  lastClosedFor(deviceId: string): Promise<Shift | null>;
  list(q: { storeCode?: string; from?: string; to?: string; status?: Shift["status"]; limit?: number }): Promise<Shift[]>;
  /** Writes when the stored status + version match; returns the new row or null. */
  update(id: string, expected: Pick<Shift, "status" | "version">, next: Shift): Promise<Shift | null>;
}

export class ShiftConflictError extends Error {
  constructor() {
    super("This register already has an open shift.");
    this.name = "ShiftConflictError";
  }
}

export function createMemoryShiftStore(): ShiftStore {
  const rows = new Map<string, Shift>();
  const c = (s: Shift | undefined) => (s ? structuredClone(s) : null);
  return {
    async create(s) {
      if ([...rows.values()].some((x) => x.deviceId === s.deviceId && x.status === "open")) throw new ShiftConflictError();
      rows.set(s.id, structuredClone(s));
      return c(s)!;
    },
    get: async (id) => c(rows.get(id)),
    openFor: async (deviceId) => c([...rows.values()].find((s) => s.deviceId === deviceId && s.status === "open")),
    lastClosedFor: async (deviceId) =>
      c(
        [...rows.values()]
          .filter((s) => s.deviceId === deviceId && s.status === "closed")
          .sort((a, b) => (b.close?.at ?? "").localeCompare(a.close?.at ?? ""))[0],
      ),
    async list(q) {
      return [...rows.values()]
        .filter((s) => (!q.storeCode || s.storeCode === q.storeCode) && (!q.status || s.status === q.status) && (!q.from || s.businessDate >= q.from) && (!q.to || s.businessDate <= q.to))
        .sort((a, b) => b.openedAt.localeCompare(a.openedAt))
        .slice(0, q.limit ?? 200)
        .map((s) => c(s)!);
    },
    async update(id, expected, next) {
      const cur = rows.get(id);
      if (!cur || cur.status !== expected.status || cur.version !== expected.version) return null;
      if (next.status === "open" && [...rows.values()].some((x) => x.id !== id && x.deviceId === next.deviceId && x.status === "open")) throw new ShiftConflictError();
      rows.set(id, structuredClone(next));
      return c(next);
    },
  };
}

export function resolveShifts(env: Env = process.env): ShiftStore {
  const db = dbStores(env);
  if (db) return db.shifts;
  if (mockDataAllowed(env)) return devSingleton("pos-shifts", createMemoryShiftStore);
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("POS shifts");
  };
  return { create: fail, get: fail, openFor: fail, lastClosedFor: fail, list: fail, update: fail };
}
