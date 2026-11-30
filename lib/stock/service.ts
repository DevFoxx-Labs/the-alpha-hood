import type { CommerceAdapter, Product } from "@/lib/commerce/types";
import { listLocations, type LocationStore } from "@/lib/locations/store";
import { DEFAULT_WAREHOUSE_CODE, type Location } from "@/lib/locations/types";
import { MANUAL_REASONS, type ManualReason, type StockLedger, type StockMove, StockError } from "./ledger";
import { inTransitByLocation, type TransferStore } from "./transfers";

/**
 * Stock across locations (INV-01/02, HQ-12 "Where is it?"). ONE place that answers "how many, where":
 * - WH-01 (online pool) comes from `commerce.inventory.snapshot()` — the same numbers checkout uses, including
 *   units held by checkouts;
 * - every other location comes from the stock ledger.
 * Online sellable = WH-01 available only (owner decision 2026-11-29: store stock may serve online orders later,
 * behind safety stock + an accuracy gate — INV-03/INV-07).
 */
export interface StockDeps {
  commerce: CommerceAdapter;
  locations: LocationStore;
  ledger: StockLedger;
  /** Optional: adds "in transit to here" (dispatched, not yet received). */
  transfers?: TransferStore;
}

export interface MatrixLocation {
  code: string;
  name: string;
  type: Location["type"];
  status: Location["status"];
}

export interface MatrixRow {
  productId: string;
  title: string;
  sku: string;
  sizes: string[];
  /** cells[locationCode][size] = on hand. */
  cells: Record<string, Record<string, number>>;
  /** WH-01 units held by checkouts right now, per size. */
  held: Record<string, number>;
  /** What the website can sell now, per size (WH-01 on hand − held). */
  onlineAvailable: Record<string, number>;
  /** inTransit[locationCode][size] = units dispatched to that location, not yet received. */
  inTransit: Record<string, Record<string, number>>;
  total: number;
}

async function allProducts(commerce: CommerceAdapter): Promise<Product[]> {
  const out: Product[] = [];
  for (let offset = 0; offset < 10_000; offset += 60) {
    const { products, total } = await commerce.listProducts({ limit: 60, offset });
    out.push(...products);
    if (products.length === 0 || out.length >= total) break;
  }
  return out;
}

/** Locations shown as columns: the warehouse first, then the rest by code; closed ones only if they still hold stock. */
export async function stockMatrix(deps: StockDeps, q: { search?: string; location?: string; lowOnly?: boolean } = {}): Promise<{ locations: MatrixLocation[]; rows: MatrixRow[]; total: number }> {
  const [locs, products, snap, levels, transit] = await Promise.all([
    // The online warehouse always exists here (a fresh install may not have opened Stores & locations yet).
    listLocations(deps.locations),
    allProducts(deps.commerce),
    deps.commerce.inventory.snapshot(),
    deps.ledger.levels(),
    deps.transfers ? inTransitByLocation(deps.transfers) : Promise.resolve({} as Record<string, Record<string, number>>),
  ]);
  const others = levels.filter((l) => l.locationCode !== DEFAULT_WAREHOUSE_CODE);
  const holding = new Set(others.filter((l) => l.onHand > 0).map((l) => l.locationCode));
  const columns = locs
    .filter((l) => l.code === DEFAULT_WAREHOUSE_CODE || l.status !== "closed" || holding.has(l.code))
    .sort((a, b) => (a.code === DEFAULT_WAREHOUSE_CODE ? -1 : b.code === DEFAULT_WAREHOUSE_CODE ? 1 : a.code.localeCompare(b.code)))
    .filter((l) => !q.location || l.code === q.location)
    .map((l) => ({ code: l.code, name: l.name, type: l.type, status: l.status }));
  const codes = new Set(columns.map((c) => c.code));

  const term = (q.search ?? "").trim().toLowerCase().slice(0, 60);
  const rows: MatrixRow[] = [];
  for (const p of products) {
    if (term && !p.title.toLowerCase().includes(term) && !p.sku.toLowerCase().includes(term) && p.id !== term) continue;
    const sizes = p.sizes.map((s) => s.label);
    const cells: MatrixRow["cells"] = {};
    for (const c of columns) cells[c.code] = Object.fromEntries(sizes.map((s) => [s, 0]));
    const held: Record<string, number> = {};
    const onlineAvailable: Record<string, number> = {};
    for (const s of sizes) {
      const w = snap.find((x) => x.productId === p.id && x.size === s);
      if (codes.has(DEFAULT_WAREHOUSE_CODE)) cells[DEFAULT_WAREHOUSE_CODE][s] = w?.onHand ?? 0;
      held[s] = w?.held ?? 0;
      onlineAvailable[s] = w?.available ?? 0;
    }
    for (const l of others) if (l.productId === p.id && codes.has(l.locationCode) && l.locationCode in cells && l.size in cells[l.locationCode]) cells[l.locationCode][l.size] = l.onHand;
    const inTransit: MatrixRow["inTransit"] = {};
    for (const c of columns) {
      const t = transit[c.code];
      if (!t) continue;
      for (const s of sizes) if (t[`${p.id}::${s}`]) (inTransit[c.code] ??= {})[s] = t[`${p.id}::${s}`];
    }
    const total = Object.values(cells).reduce((n, bySize) => n + Object.values(bySize).reduce((a, b) => a + b, 0), 0);
    if (q.lowOnly && !sizes.some((s) => onlineAvailable[s] <= 3)) continue;
    rows.push({ productId: p.id, title: p.title, sku: p.sku, sizes, cells, held, onlineAvailable, inTransit, total });
  }
  return { locations: columns, rows: rows.slice(0, 200), total: rows.length };
}

export interface StoreStockInput {
  locationId: unknown;
  productId: unknown;
  reason: unknown;
  /** receive / found / damage: units per size (positive numbers). count: the counted on-hand per size. */
  quantities: unknown;
  note: unknown;
  /** Client-made idempotency key (a retried save applies once). */
  requestId: unknown;
}

/**
 * Changes stock at a store / outlet / other warehouse (never WH-01 — that is Admin → Inventory, through checkout's
 * rules). receive / found add, damage removes, count sets the counted number. All sizes in one all-or-nothing batch.
 */
export async function changeStoreStock(deps: StockDeps, input: StoreStockInput, actor: string): Promise<{ applied: boolean; location: string; lines: StockMove[] }> {
  if (typeof input.locationId !== "string" || !/^loc_[a-f0-9]{20}$/.test(input.locationId)) throw new StockError("invalid_input", "Choose a location.");
  const loc = await deps.locations.get(input.locationId);
  if (!loc) throw new StockError("invalid_input", "Choose a location.");
  if (loc.code === DEFAULT_WAREHOUSE_CODE) throw new StockError("warehouse_managed_by_checkout", `${DEFAULT_WAREHOUSE_CODE} stock is changed in Admin → Inventory.`);
  if (loc.status === "closed") throw new StockError("invalid_input", "This location is closed. Reopen it before changing its stock.");
  if (typeof input.productId !== "string" || input.productId.length > 64) throw new StockError("invalid_input", "Choose a product.");
  const product = await deps.commerce.getProductById(input.productId);
  if (!product) throw new StockError("invalid_input", "Choose a product.");
  const reason = typeof input.reason === "string" && (MANUAL_REASONS as readonly string[]).includes(input.reason) ? (input.reason as ManualReason) : null;
  if (!reason) throw new StockError("invalid_input", "Choose what happened.");
  const note = typeof input.note === "string" ? input.note.replace(/[\u0000-\u001f\u007f]/g, " ").trim() : "";
  if (note.length < 3 || note.length > 200) throw new StockError("invalid_input", "Add a note (3–200 characters): delivery challan no., count sheet, what was damaged…");
  if (typeof input.requestId !== "string" || !/^[0-9a-f-]{36}$/.test(input.requestId)) throw new StockError("invalid_input", "Reload and try again.");
  const q = input.quantities && typeof input.quantities === "object" && !Array.isArray(input.quantities) ? (input.quantities as Record<string, unknown>) : {};
  const sizes = new Set(product.sizes.map((s) => s.label));
  for (const k of Object.keys(q)) if (!sizes.has(k)) throw new StockError("invalid_input", `Unknown size ${k.slice(0, 16)}.`);

  const current = reason === "count" ? await deps.ledger.levels({ locationCodes: [loc.code], productIds: [product.id] }) : [];
  const lines: StockMove[] = [];
  for (const [size, raw] of Object.entries(q)) {
    if (raw === null || raw === "" || raw === undefined) continue;
    const n = typeof raw === "number" ? raw : Number.NaN;
    if (!Number.isInteger(n) || n < 0 || n > 10_000) throw new StockError("invalid_input", `Size ${size}: a whole number from 0 to 10,000.`);
    let delta: number;
    if (reason === "count") delta = n - (current.find((l) => l.size === size)?.onHand ?? 0);
    else if (reason === "damage") delta = -n;
    else delta = n;
    if (delta !== 0) lines.push({ locationCode: loc.code, productId: product.id, size, delta, reason });
  }
  if (lines.length === 0) throw new StockError("invalid_input", reason === "count" ? "The counted numbers match the system — nothing to change." : "Enter a quantity for at least one size.");
  const applied = await deps.ledger.apply(`store:${input.requestId}`, lines, { actor, note });
  return { applied, location: loc.code, lines };
}
