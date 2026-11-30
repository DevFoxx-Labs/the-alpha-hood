import { randomBytes } from "node:crypto";
import type { CommerceAdapter } from "@/lib/commerce/types";
import { dbStores } from "@/lib/db";
import type { LocationStore } from "@/lib/locations/store";
import { DEFAULT_WAREHOUSE_CODE } from "@/lib/locations/types";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import { resolveStockLedger, StockError, type StockLedger } from "./ledger";
import type { Transfer, TransferEvent, TransferLine, TransferStatus } from "./types";
import { describeMismatch, MatchInputError, matchScans } from "@/lib/codes/match";
import type { CodeIndex } from "@/lib/codes/resolve";

/**
 * Stock transfers (OMNICHANNEL.md INV-05, POS-STK-04): WH-01 → store, store → store, store → WH-01.
 *
 * requested ──dispatch──▶ dispatched (in transit) ──receive──▶ received
 *     └──cancel──▶ cancelled (nothing moved)
 *
 * - **Dispatch** takes the units out of the source in ONE transaction with the status change. From WH-01 it may
 *   only take units no checkout is holding (on hand − held), so a transfer can never oversell the website.
 * - **Receive** puts the units that arrived into the destination, in one transaction with the status change. Units
 *   short are written off as lost in transit (a note is required) — never silently added back to the source.
 * - Every step is conditional on (status, version): a double click or two staff members can't apply it twice;
 *   every stock change is a movement (`transfer_out` / `transfer_in`) with a unique ref.
 */
export interface TransferStore {
  create(t: Transfer): Promise<Transfer>;
  get(id: string): Promise<Transfer | null>;
  /** Newest first. `location` matches source or destination. */
  list(q?: { status?: TransferStatus; location?: string; limit?: number }): Promise<Transfer[]>;
  nextNumber(): Promise<string>;
  /** requested → dispatched + source stock out. null = stale version / wrong status. Throws StockError("below_zero"). */
  dispatch(id: string, expectedVersion: number, event: TransferEvent): Promise<Transfer | null>;
  /** dispatched → received + destination stock in (`received[i]` per line). null = stale / wrong status. */
  receive(id: string, expectedVersion: number, received: number[], event: TransferEvent): Promise<Transfer | null>;
  /** requested → cancelled. null = stale / wrong status. */
  cancel(id: string, expectedVersion: number, event: TransferEvent): Promise<Transfer | null>;
}

export const TRANSFER_ID_RE = /^trf_[a-f0-9]{20}$/;
export const newTransferId = () => `trf_${randomBytes(10).toString("hex")}`;
export const transferMoveRef = (id: string, dir: "out" | "in", l: Pick<TransferLine, "productId" | "size">) => `trf:${id}:${dir}:${l.productId}:${l.size}`;
const lineKey = (l: Pick<TransferLine, "productId" | "size">) => `${l.productId}::${l.size}`;
/** Lines in a fixed order (lock order in the databases). */
export const sortedLines = <T extends Pick<TransferLine, "productId" | "size">>(lines: T[]) => [...lines].sort((a, b) => lineKey(a).localeCompare(lineKey(b)));
export const moveNote = (t: Transfer, dir: "out" | "in") => (dir === "out" ? `${t.number} to ${t.toCode}` : `${t.number} from ${t.fromCode}`);

type Inventory = CommerceAdapter["inventory"];

/**
 * Memory (development / tests). Store-side stock goes through the memory ledger; the WH-01 side through the mock
 * checkout inventory (respecting its holds). Single process, so check-then-act is safe enough for development.
 */
export function createMemoryTransferStore(ledger: StockLedger, warehouse: Inventory): TransferStore {
  const rows = new Map<string, Transfer>();
  const busy = new Set<string>();
  let seq = 0;
  /** Claims the transfer synchronously (before any await) so parallel steps can't both pass the status check. */
  const claim = async <T>(id: string, fn: () => Promise<T | null>): Promise<T | null> => {
    if (busy.has(id)) return null;
    busy.add(id);
    try {
      return await fn();
    } finally {
      busy.delete(id);
    }
  };
  const copy = (t: Transfer | undefined) => (t ? structuredClone(t) : null);
  const step = (t: Transfer, status: TransferStatus, event: TransferEvent, patch: Partial<Transfer> = {}) => {
    Object.assign(t, patch, { status, version: t.version + 1, updatedAt: event.at, events: [...t.events, event] });
    return copy(t);
  };
  return {
    async create(t) {
      rows.set(t.id, structuredClone(t));
      return copy(t)!;
    },
    async get(id) {
      return copy(rows.get(id));
    },
    async list(q = {}) {
      return [...rows.values()]
        .filter((t) => (!q.status || t.status === q.status) && (!q.location || t.fromCode === q.location || t.toCode === q.location))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.number.localeCompare(a.number))
        .slice(0, q.limit ?? 200)
        .map((t) => copy(t)!);
    },
    async nextNumber() {
      return `TRF-${String(++seq).padStart(6, "0")}`;
    },
    dispatch: (id, expectedVersion, event) => claim(id, async () => {
      const t = rows.get(id);
      if (!t || t.status !== "requested" || t.version !== expectedVersion) return null;
      const lines = sortedLines(t.lines);
      if (t.fromCode === DEFAULT_WAREHOUSE_CODE) {
        for (const l of lines) {
          const avail = await warehouse.available(l.productId, l.size);
          if (avail < l.qty) throw new StockError("below_zero", `Only ${avail} of ${l.productId} ${l.size} free at ${t.fromCode}`);
        }
        for (const l of lines) await warehouse.adjust(l.productId, l.size, -l.qty, { actor: event.actor ?? undefined, note: moveNote(t, "out") });
      } else {
        await ledger.apply(`trf:${id}:out`, lines.map((l) => ({ locationCode: t.fromCode, productId: l.productId, size: l.size, delta: -l.qty, reason: "transfer_out" as const })), { actor: event.actor, note: moveNote(t, "out") });
      }
      return step(t, "dispatched", event);
    }),
    receive: (id, expectedVersion, received, event) => claim(id, async () => {
      const t = rows.get(id);
      if (!t || t.status !== "dispatched" || t.version !== expectedVersion) return null;
      const lines = t.lines.map((l, i) => ({ ...l, received: received[i] }));
      const moving = sortedLines(lines.filter((l) => (l.received ?? 0) > 0));
      if (t.toCode === DEFAULT_WAREHOUSE_CODE) {
        for (const l of moving) await warehouse.adjust(l.productId, l.size, l.received!, { actor: event.actor ?? undefined, note: moveNote(t, "in") });
      } else if (moving.length) {
        await ledger.apply(`trf:${id}:in`, moving.map((l) => ({ locationCode: t.toCode, productId: l.productId, size: l.size, delta: l.received!, reason: "transfer_in" as const })), { actor: event.actor, note: moveNote(t, "in") });
      }
      return step(t, "received", event, { lines });
    }),
    async cancel(id, expectedVersion, event) {
      const t = rows.get(id);
      if (!t || t.status !== "requested" || t.version !== expectedVersion) return null;
      return step(t, "cancelled", event);
    },
  };
}

export function resolveTransfers(env: Env = process.env, warehouse?: Inventory): TransferStore {
  const db = dbStores(env);
  if (db) return db.transfers;
  if (mockDataAllowed(env) && warehouse) return devSingleton("transfers", () => createMemoryTransferStore(resolveStockLedger(env), warehouse));
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("Stock transfers");
  };
  return { create: fail, get: fail, list: fail, nextNumber: fail, dispatch: fail, receive: fail, cancel: fail };
}

// ── Service (the one place with the transfer rules) ───────────────────────────────────────────────

export interface TransferDeps {
  commerce: CommerceAdapter;
  locations: LocationStore;
  transfers: TransferStore;
  /** CODE-50: resolves scanned codes when a step is done by scan. */
  index?: CodeIndex;
}

/** CODE-50: scans → units per transfer line (re-resolved on the server). */
async function scannedPerLine(deps: TransferDeps, t: Transfer, scans: unknown) {
  if (!deps.index) throw new StockError("invalid_input", "Scanning isn't available here.");
  const lines = t.lines.map((l, i) => ({ lineId: String(i), productId: l.productId, size: l.size, quantity: l.qty }));
  try {
    return { m: await matchScans(deps.index, lines, scans), lines };
  } catch (e) {
    if (e instanceof MatchInputError) throw new StockError("invalid_input", e.message);
    throw e;
  }
}
const lineTitle = (t: Transfer) => (id: string) => {
  const l = t.lines[Number(id)];
  return l ? `${l.productId} ${l.size}` : id;
};

const cleanNote = (v: unknown, max = 200) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max + 1) : "");
const event = (action: TransferEvent["action"], actor: string, note: string, now: Date): TransferEvent => ({ at: now.toISOString(), actor, action, note });

/** WH-01 rows are created lazily from the catalogue; make sure they exist before a transfer touches them. */
async function seedWarehouse(commerce: CommerceAdapter, lines: Pick<TransferLine, "productId" | "size">[]) {
  for (const l of lines) await commerce.inventory.available(l.productId, l.size);
}

export async function createTransfer(deps: TransferDeps, input: { fromId: unknown; toId: unknown; lines: unknown; note: unknown }, actor: string, now = new Date()): Promise<Transfer> {
  const id = (v: unknown) => (typeof v === "string" && /^loc_[a-f0-9]{20}$/.test(v) ? v : null);
  const [from, to] = await Promise.all([id(input.fromId) ? deps.locations.get(id(input.fromId)!) : null, id(input.toId) ? deps.locations.get(id(input.toId)!) : null]);
  if (!from) throw new StockError("invalid_input", "Choose where the stock comes from.");
  if (!to) throw new StockError("invalid_input", "Choose where the stock goes.");
  if (from.id === to.id) throw new StockError("invalid_input", "Source and destination must be different.");
  if (from.status === "closed" || to.status === "closed") throw new StockError("invalid_input", "A closed location can't send or receive stock.");
  if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > 200) throw new StockError("invalid_input", "Add 1–200 lines.");
  const seen = new Set<string>();
  const lines: TransferLine[] = [];
  for (const raw of input.lines as unknown[]) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (typeof o.productId !== "string" || typeof o.size !== "string" || o.productId.length > 64) throw new StockError("invalid_input", "Choose a product and size for every line.");
    const product = await deps.commerce.getProductById(o.productId);
    if (!product || !product.sizes.some((s) => s.label === o.size)) throw new StockError("invalid_input", "A line has an unknown product or size.");
    if (typeof o.qty !== "number" || !Number.isInteger(o.qty) || o.qty < 1 || o.qty > 10_000) throw new StockError("invalid_input", `${product.title} ${o.size}: a whole number from 1 to 10,000.`);
    const k = `${o.productId}::${o.size}`;
    if (seen.has(k)) throw new StockError("invalid_input", `${product.title} ${o.size} is in the list twice.`);
    seen.add(k);
    lines.push({ productId: o.productId, size: o.size as string, qty: o.qty, received: null });
  }
  const note = cleanNote(input.note);
  if (note.length > 200) throw new StockError("invalid_input", "Note: up to 200 characters.");
  const t: Transfer = {
    id: newTransferId(),
    number: await deps.transfers.nextNumber(),
    fromCode: from.code,
    toCode: to.code,
    status: "requested",
    lines,
    interState: !!from.address.state && !!to.address.state && from.address.state !== to.address.state,
    events: [event("requested", actor, note, now)],
    version: 1,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  return deps.transfers.create(t);
}

async function load(deps: TransferDeps, id: unknown): Promise<Transfer> {
  const t = typeof id === "string" && TRANSFER_ID_RE.test(id) ? await deps.transfers.get(id) : null;
  if (!t) throw new StockError("invalid_input", "Transfer not found.");
  return t;
}
const version = (v: unknown) => {
  if (typeof v !== "number" || !Number.isInteger(v)) throw new StockError("invalid_input", "Reload and try again.");
  return v;
};

/** Returns the transfer, or null when it was already dispatched / changed by someone else (409). */
export async function dispatchTransfer(deps: TransferDeps, input: { id: unknown; version: unknown; note: unknown; scanned?: unknown }, actor: string, now = new Date()): Promise<Transfer | null> {
  const t = await load(deps, input.id);
  const v = version(input.version);
  const note = cleanNote(input.note);
  if (note.length > 200) throw new StockError("invalid_input", "Note: up to 200 characters.");
  // CODE-50 scan out: the parcel must hold exactly what was requested (short or wrong → fix the parcel or the request).
  if (input.scanned !== undefined) {
    const { m } = await scannedPerLine(deps, t, input.scanned);
    if (!m.ok) throw new StockError("invalid_input", `The scanned pieces don't match the transfer — ${describeMismatch(m, lineTitle(t))}.`);
  }
  if (t.fromCode === DEFAULT_WAREHOUSE_CODE) await seedWarehouse(deps.commerce, t.lines);
  return deps.transfers.dispatch(t.id, v, event("dispatched", actor, note, now));
}

export async function receiveTransfer(deps: TransferDeps, input: { id: unknown; version: unknown; received?: unknown; note: unknown; scanned?: unknown }, actor: string, now = new Date()): Promise<Transfer | null> {
  const t = await load(deps, input.id);
  const v = version(input.version);
  // CODE-50 scan in: what arrived = what was scanned; a piece that wasn't sent is refused (record it as "Found").
  let fromScans: number[] | null = null;
  if (input.scanned !== undefined) {
    const { m } = await scannedPerLine(deps, t, input.scanned);
    if (m.extra.length) throw new StockError("invalid_input", `Scanned pieces that weren't sent — ${describeMismatch({ ...m, missing: [] }, lineTitle(t))}. Put them aside and record them as "Found".`);
    fromScans = t.lines.map((_, i) => m.scanned[String(i)] ?? 0);
  }
  const rawReceived = fromScans ?? input.received;
  if (!Array.isArray(rawReceived) || rawReceived.length !== t.lines.length) throw new StockError("invalid_input", "Enter what arrived for every line.");
  const received = (rawReceived as unknown[]).map((r, i) => {
    if (typeof r !== "number" || !Number.isInteger(r) || r < 0) throw new StockError("invalid_input", "Received: whole numbers, 0 or more.");
    if (r > t.lines[i].qty) throw new StockError("invalid_input", `Line ${i + 1}: more arrived than was sent — receive the sent units, then record the extra as "Found".`);
    return r;
  });
  const short = t.lines.reduce((n, l, i) => n + l.qty - received[i], 0);
  const note = cleanNote(input.note);
  if (note.length > 200) throw new StockError("invalid_input", "Note: up to 200 characters.");
  if (short > 0 && note.length < 3) throw new StockError("invalid_input", `${short} unit${short === 1 ? "" : "s"} short — add a note (what happened, who checked).`);
  if (t.toCode === DEFAULT_WAREHOUSE_CODE) await seedWarehouse(deps.commerce, t.lines);
  return deps.transfers.receive(t.id, v, received, event("received", actor, short > 0 ? `${short} short: ${note}` : note, now));
}

export async function cancelTransfer(deps: TransferDeps, input: { id: unknown; version: unknown; note: unknown }, actor: string, now = new Date()): Promise<Transfer | null> {
  const t = await load(deps, input.id);
  const note = cleanNote(input.note);
  if (note.length < 3 || note.length > 200) throw new StockError("invalid_input", "Add a reason (3–200 characters).");
  return deps.transfers.cancel(t.id, version(input.version), event("cancelled", actor, note, now));
}

/** In-transit units per destination: inTransit[toCode][productId::size]. */
export async function inTransitByLocation(transfers: TransferStore): Promise<Record<string, Record<string, number>>> {
  const out: Record<string, Record<string, number>> = {};
  for (const t of await transfers.list({ status: "dispatched", limit: 1000 })) {
    const m = (out[t.toCode] ??= {});
    for (const l of t.lines) m[lineKey(l)] = (m[lineKey(l)] ?? 0) + l.qty;
  }
  return out;
}
