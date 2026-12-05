import { dbStores } from "@/lib/db";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import type { OfflinePackView } from "./offline-types";

/**
 * POS-M7d offline packs and each register's offline bill series.
 *
 * - **Series:** every register has its own prefix (`O` + digit + 2 letters/digits, e.g. `O7K2`). It can never clash
 *   with a store series (2 letters + 2 digits) or INV / CN. Per financial year, `next` is the first unissued number.
 * - **Issue** (one transaction): the register may hold at most ONE open pack (UNIQUE), and the pack takes
 *   `from..to` from the series. **Close** (one transaction) closes the pack. The service passes `returnFrom = to + 1`,
 *   so no number is ever issued twice (M7e security review); the store keeps the parameter for that rule only.
 * - Writes are conditional on `version`.
 */
export interface OfflinePack extends OfflinePackView {
  deviceId: string;
  status: "open" | "closed";
  /** Sequences recorded by the server (synced bills). */
  synced: number[];
  /** Highest sequence the register says it printed (reported at close; may be above the synced ones). */
  lastUsed: number | null;
  /** Numbers that were issued but can never be used (pack closed by an admin with bills lost on the device). */
  cancelled: number[];
  /** M7e: numbers after the last printed one — never issued, never reused ("cancelled, never issued"). */
  unused?: number[];
  /** M7e: last price / time-window refresh (same pack, same numbers). */
  refreshedAt?: string | null;
  closedAt: string | null;
  closedBy: string | null;
  version: number;
}

export class OpenPackExistsError extends Error {
  constructor() {
    super("This register already has an open offline pack");
    this.name = "OpenPackExistsError";
  }
}

export interface OfflineStore {
  /** The register's series prefix (created on first use, unique). */
  prefixFor(deviceId: string): Promise<string>;
  /**
   * Takes `count` numbers from the register's series for `pack.fy` and stores the pack (open). Throws
   * OpenPackExistsError when the register already has an open pack.
   */
  issue(pack: Omit<OfflinePack, "from" | "to">, count: number): Promise<OfflinePack>;
  get(id: string): Promise<OfflinePack | null>;
  openFor(deviceId: string): Promise<OfflinePack | null>;
  /** Conditional on `version` (synced list, lastUsed). */
  update(id: string, expectedVersion: number, next: OfflinePack): Promise<OfflinePack | null>;
  /**
   * Closes the pack (conditional on `version`) and, if the series' next number is still `pack.to + 1`, sets it back
   * to `returnFrom` (the first number nobody used). Returns the closed pack or null (changed meanwhile).
   */
  close(id: string, expectedVersion: number, next: OfflinePack, returnFrom: number): Promise<OfflinePack | null>;
  list(q: { storeCode?: string; deviceId?: string; limit?: number }): Promise<OfflinePack[]>;
}

const ALNUM = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
/** `O` + digit + 2 characters: 10 × 34 × 34 = 11,560 registers. */
export function randomOfflinePrefix(rand = Math.random): string {
  const pick = () => ALNUM[Math.floor(rand() * ALNUM.length)];
  return `O${Math.floor(rand() * 10)}${pick()}${pick()}`;
}
export const OFFLINE_PREFIX_RE = /^O\d[0-9A-Z]{2}$/;

const clone = <T>(v: T | null | undefined): T | null => (v ? (structuredClone(v) as T) : null);

export function createMemoryOfflineStore(): OfflineStore {
  const series = new Map<string, { prefix: string; next: Record<string, number> }>();
  const packs = new Map<string, OfflinePack>();
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
  const prefixFor = async (deviceId: string) => {
    let s = series.get(deviceId);
    if (!s) {
      let prefix = randomOfflinePrefix();
      while ([...series.values()].some((x) => x.prefix === prefix)) prefix = randomOfflinePrefix();
      s = { prefix, next: {} };
      series.set(deviceId, s);
    }
    return s.prefix;
  };
  return {
    prefixFor: (deviceId) => serial(() => prefixFor(deviceId)),
    issue: (pack, count) =>
      serial(async () => {
        if ([...packs.values()].some((p) => p.deviceId === pack.deviceId && p.status === "open")) throw new OpenPackExistsError();
        await prefixFor(pack.deviceId);
        const s = series.get(pack.deviceId)!;
        const from = s.next[pack.fy] ?? 1;
        const full: OfflinePack = { ...structuredClone(pack), prefix: s.prefix, from, to: from + count - 1 };
        s.next[pack.fy] = full.to + 1;
        packs.set(full.id, structuredClone(full));
        return clone(full)!;
      }),
    get: async (id) => clone(packs.get(id)),
    openFor: async (deviceId) => clone([...packs.values()].find((p) => p.deviceId === deviceId && p.status === "open")),
    update: (id, expectedVersion, next) =>
      serial(async () => {
        const cur = packs.get(id);
        if (!cur || cur.version !== expectedVersion) return null;
        packs.set(id, structuredClone(next));
        return clone(next);
      }),
    close: (id, expectedVersion, next, returnFrom) =>
      serial(async () => {
        const cur = packs.get(id);
        if (!cur || cur.version !== expectedVersion || cur.status !== "open") return null;
        const s = series.get(cur.deviceId);
        if (s && s.next[cur.fy] === cur.to + 1) s.next[cur.fy] = Math.max(cur.from, Math.min(returnFrom, cur.to + 1));
        packs.set(id, structuredClone(next));
        return clone(next);
      }),
    list: async (q) =>
      [...packs.values()]
        .filter((p) => (!q.storeCode || p.storeCode === q.storeCode) && (!q.deviceId || p.deviceId === q.deviceId))
        .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt))
        .slice(0, Math.min(q.limit ?? 200, 1000))
        .map((p) => clone(p)!),
  };
}

export function resolveOffline(env: Env = process.env): OfflineStore {
  const db = dbStores(env);
  if (db) return db.offline;
  if (mockDataAllowed(env)) return devSingleton("pos-offline", createMemoryOfflineStore);
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("Offline selling");
  };
  return { prefixFor: fail, issue: fail, get: fail, openFor: fail, update: fail, close: fail, list: fail };
}
