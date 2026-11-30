import type { CommerceAdapter } from "@/lib/commerce/types";
import { MAX_SCANS } from "@/lib/codes/match";
import { type CodeIndex, resolveCode } from "@/lib/codes/resolve";
import type { LocationStore } from "@/lib/locations/store";
import { DEFAULT_WAREHOUSE_CODE, type Location } from "@/lib/locations/types";
import { type StockLedger, type StockMove, StockError } from "./ledger";

/**
 * Scan operations at a location (BARCODES.md CODE-51 / CODE-52). The client sends raw scans; the server resolves
 * them (one resolver) and posts through the one stock path:
 * - stores / outlets → the store ledger (one all-or-nothing batch, idempotent per request id);
 * - WH-01 → the checkout inventory (`adjust` with a ref per unit, idempotent), never the store ledger (INV-01).
 *
 * CODE-51 receive / found / damage by scan: counts per unit → +n / +n / −n.
 * CODE-52 stock count: racks (`MUM-01/R03` location labels, CODE-32) group the scans; the posted count sets each
 * scanned unit's on-hand to the number counted. Optionally, sizes of the counted products that were NOT scanned are
 * set to 0 (a full count of those products) — the preview shows every change before posting.
 */
export const RACK_RE = /^([A-Z]{2,4}-\d{2})\/([A-Z0-9-]{1,10})$/;
export const rackCode = (locationCode: string, rack: string) => `${locationCode}/${rack}`;

export interface ScanOpsDeps {
  commerce: CommerceAdapter;
  locations: LocationStore;
  ledger: StockLedger;
  index: CodeIndex;
}

type Unit = { productId: string; size: string };
const key = (u: Unit) => `${u.productId}::${u.size}`;

async function location(deps: ScanOpsDeps, id: unknown): Promise<Location> {
  const loc = typeof id === "string" && /^loc_[a-f0-9]{20}$/.test(id) ? await deps.locations.get(id) : null;
  if (!loc) throw new StockError("invalid_input", "Choose a location.");
  if (loc.status === "closed") throw new StockError("invalid_input", "This location is closed.");
  return loc;
}

const noteOf = (v: unknown) => {
  const n = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim() : "";
  if (n.length < 3 || n.length > 200) throw new StockError("invalid_input", "Add a note (3–200 characters).");
  return n;
};
const requestOf = (v: unknown) => {
  if (typeof v !== "string" || !/^[0-9a-f-]{36}$/.test(v)) throw new StockError("invalid_input", "Reload and try again.");
  return v;
};

/** Resolves scans to units, refusing anything that isn't a size label (nothing moves). Rack codes are skipped. */
async function countScans(deps: ScanOpsDeps, scans: unknown, locationCode?: string): Promise<{ counts: Map<string, Unit & { qty: number; racks: Set<string> }> }> {
  if (!Array.isArray(scans) || scans.length === 0) throw new StockError("invalid_input", "Scan at least one piece.");
  if (scans.length > MAX_SCANS * 4) throw new StockError("invalid_input", `Up to ${MAX_SCANS * 4} scans at a time — post this part first.`);
  const counts = new Map<string, Unit & { qty: number; racks: Set<string> }>();
  const bad: string[] = [];
  let rack = "";
  for (const raw of scans) {
    const s = typeof raw === "string" ? raw.trim().toUpperCase() : "";
    const r = RACK_RE.exec(s);
    if (r) {
      if (locationCode && r[1] !== locationCode) throw new StockError("invalid_input", `Rack label ${s} belongs to ${r[1]}, not ${locationCode}.`);
      rack = r[2];
      continue;
    }
    const u = await resolveCode(deps.index, raw);
    if (u.kind !== "unit") {
      bad.push(u.code ?? "?");
      continue;
    }
    const k = key(u);
    const cur = counts.get(k) ?? { productId: u.productId, size: u.size, qty: 0, racks: new Set<string>() };
    cur.qty++;
    if (rack) cur.racks.add(rack);
    counts.set(k, cur);
  }
  if (bad.length) throw new StockError("invalid_input", `Not a size label: ${[...new Set(bad)].slice(0, 5).join(", ")}${bad.length > 5 ? "…" : ""}. Remove them and try again.`);
  return { counts };
}

// ── CODE-51 ───────────────────────────────────────────────────────────────────────────────────────

export async function scanStoreChange(deps: ScanOpsDeps, input: { locationId: unknown; reason: unknown; scanned: unknown; note: unknown; requestId: unknown }, actor: string) {
  const loc = await location(deps, input.locationId);
  if (input.reason !== "receive" && input.reason !== "found" && input.reason !== "damage") throw new StockError("invalid_input", "Choose received, found or damaged.");
  const reason = input.reason;
  const note = noteOf(input.note);
  const requestId = requestOf(input.requestId);
  const { counts } = await countScans(deps, input.scanned);
  const units = [...counts.values()];
  if (loc.code === DEFAULT_WAREHOUSE_CODE) {
    if (reason !== "receive") throw new StockError("warehouse_managed_by_checkout", `${DEFAULT_WAREHOUSE_CODE}: use Admin → Inventory for found / damaged corrections.`);
    for (const u of units) await deps.commerce.inventory.adjust(u.productId, u.size, u.qty, { actor, note, ref: `receive:${requestId}:${u.productId}:${u.size}`, reason: "receive" });
    return { applied: true, location: loc.code, units: units.length, total: units.reduce((n, u) => n + u.qty, 0) };
  }
  const moves: StockMove[] = units.map((u) => ({ locationCode: loc.code, productId: u.productId, size: u.size, delta: reason === "damage" ? -u.qty : u.qty, reason }));
  const applied = await deps.ledger.apply(`scan:${requestId}`, moves, { actor, note });
  return { applied, location: loc.code, units: units.length, total: units.reduce((n, u) => n + u.qty, 0) };
}

// ── CODE-52 ───────────────────────────────────────────────────────────────────────────────────────

export interface CountLine extends Unit {
  system: number;
  counted: number;
  racks: string[];
}

async function onHandAt(deps: ScanOpsDeps, loc: Location, units: Unit[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (loc.code === DEFAULT_WAREHOUSE_CODE) {
    const snap = await deps.commerce.inventory.snapshot();
    for (const u of units) out.set(key(u), snap.find((x) => x.productId === u.productId && x.size === u.size)?.onHand ?? 0);
    return out;
  }
  const levels = await deps.ledger.levels({ locationCodes: [loc.code], productIds: [...new Set(units.map((u) => u.productId))] });
  for (const u of units) out.set(key(u), levels.find((l) => l.productId === u.productId && l.size === u.size)?.onHand ?? 0);
  return out;
}

/** Preview (nothing moves): system vs counted for every unit the count would change. */
export async function previewCount(deps: ScanOpsDeps, input: { locationId: unknown; scanned: unknown; zeroUnscanned: unknown }): Promise<{ location: string; lines: CountLine[] }> {
  const loc = await location(deps, input.locationId);
  const { counts } = await countScans(deps, input.scanned, loc.code);
  const units: (Unit & { qty: number; racks: Set<string> })[] = [...counts.values()];
  if (input.zeroUnscanned === true) {
    for (const pid of new Set(units.map((u) => u.productId))) {
      const p = await deps.commerce.getProductById(pid);
      for (const s of p?.sizes ?? []) if (!counts.has(key({ productId: pid, size: s.label }))) units.push({ productId: pid, size: s.label, qty: 0, racks: new Set() });
    }
  }
  const system = await onHandAt(deps, loc, units);
  const lines = units
    .map((u) => ({ productId: u.productId, size: u.size, system: system.get(key(u)) ?? 0, counted: u.qty, racks: [...u.racks].sort() }))
    .sort((a, b) => key(a).localeCompare(key(b)));
  return { location: loc.code, lines };
}

/** Posts a count: each changed unit's on-hand becomes the counted number (`count` movements). Idempotent per request id. */
export async function postCount(deps: ScanOpsDeps, input: { locationId: unknown; scanned: unknown; zeroUnscanned: unknown; note: unknown; requestId: unknown }, actor: string) {
  const note = noteOf(input.note);
  const requestId = requestOf(input.requestId);
  const { location: code, lines } = await previewCount(deps, input);
  const changed = lines.filter((l) => l.counted !== l.system);
  if (changed.length === 0) return { applied: false, location: code, changed: 0, lines };
  const racks = (l: CountLine) => (l.racks.length ? ` · racks ${l.racks.join(",")}` : "");
  if (code === DEFAULT_WAREHOUSE_CODE) {
    // WH-01: through the checkout inventory (respects its rules; can't go below zero). Each unit idempotent.
    for (const l of changed) await deps.commerce.inventory.adjust(l.productId, l.size, l.counted - l.system, { actor, note: `${note}${racks(l)}`.slice(0, 200), ref: `count:${requestId}:${l.productId}:${l.size}`, reason: "count" });
    return { applied: true, location: code, changed: changed.length, lines };
  }
  const moves: StockMove[] = changed.map((l) => ({ locationCode: code, productId: l.productId, size: l.size, delta: l.counted - l.system, reason: "count" }));
  const applied = await deps.ledger.apply(`count:${requestId}`, moves, { actor, note });
  return { applied, location: code, changed: changed.length, lines };
}
