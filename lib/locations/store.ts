import { randomBytes } from "node:crypto";
import { dbStores } from "@/lib/db";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import { DEFAULT_WAREHOUSE_CODE, emptyDraft, type Location, type LocationDraft, LocationInputError, locationSlug, parseLocationCode, parseLocationDraft } from "./types";

/**
 * Location storage (LOC-01) on every engine. Locations are never deleted — bills, stock movements and transfers
 * point at them; "closed" is a status. `code` and `slug` are UNIQUE in the database; edits are optimistic
 * (`version`), so two admins can't silently overwrite each other.
 */
export interface LocationStore {
  /** Ordered by code. */
  list(): Promise<Location[]>;
  get(id: string): Promise<Location | null>;
  getByCode(code: string): Promise<Location | null>;
  getBySlug(slug: string): Promise<Location | null>;
  /** Throws LocationConflictError("code" | "slug") when taken. */
  create(row: Location): Promise<Location>;
  /** Writes only when the stored version is `expectedVersion`; returns the new row, or null when stale/missing. Throws LocationConflictError("slug"). */
  update(id: string, expectedVersion: number, draft: LocationDraft, slug: string, now: Date): Promise<Location | null>;
}

export class LocationConflictError extends Error {
  constructor(public readonly field: "code" | "slug") {
    super(field === "code" ? "That code is already used" : "That page address is already used");
    this.name = "LocationConflictError";
  }
}

export const LOCATION_ID_RE = /^loc_[a-f0-9]{20}$/;
export const newLocationId = () => `loc_${randomBytes(10).toString("hex")}`;

export function createMemoryLocationStore(): LocationStore {
  const rows = new Map<string, Location>();
  const copy = (l: Location | undefined) => (l ? structuredClone(l) : null);
  const find = (pred: (l: Location) => boolean) => copy([...rows.values()].find(pred));
  return {
    async list() {
      return [...rows.values()].sort((a, b) => a.code.localeCompare(b.code)).map((l) => copy(l)!);
    },
    async get(id) {
      return copy(rows.get(id));
    },
    async getByCode(code) {
      return find((l) => l.code === code);
    },
    async getBySlug(slug) {
      return find((l) => l.slug === slug);
    },
    async create(row) {
      if ([...rows.values()].some((l) => l.code === row.code)) throw new LocationConflictError("code");
      if ([...rows.values()].some((l) => l.slug === row.slug)) throw new LocationConflictError("slug");
      rows.set(row.id, structuredClone(row));
      return copy(row)!;
    },
    async update(id, expectedVersion, draft, slug, now) {
      const cur = rows.get(id);
      if (!cur || cur.version !== expectedVersion) return null;
      if ([...rows.values()].some((l) => l.id !== id && l.slug === slug)) throw new LocationConflictError("slug");
      const next: Location = { ...structuredClone(draft), id, code: cur.code, slug, version: cur.version + 1, createdAt: cur.createdAt, updatedAt: now.toISOString() };
      rows.set(id, next);
      return copy(next);
    },
  };
}

export function resolveLocations(env: Env = process.env): LocationStore {
  const db = dbStores(env);
  if (db) return db.locations;
  if (mockDataAllowed(env)) return devSingleton("locations", createMemoryLocationStore);
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("Stores & locations");
  };
  return { list: fail, get: fail, getByCode: fail, getBySlug: fail, create: fail, update: fail };
}

// ── Service: the one place that creates / edits locations ──────────────────────────────────────────

/** Makes sure the online store's warehouse exists (idempotent, race-safe through the UNIQUE code). */
export async function ensureDefaultWarehouse(store: LocationStore, now = new Date()): Promise<Location> {
  const hit = await store.getByCode(DEFAULT_WAREHOUSE_CODE);
  if (hit) return hit;
  const draft: LocationDraft = { ...emptyDraft("warehouse"), name: "Main warehouse" };
  try {
    return await store.create({ ...draft, id: newLocationId(), code: DEFAULT_WAREHOUSE_CODE, slug: "warehouse-wh-01", version: 1, createdAt: now.toISOString(), updatedAt: now.toISOString() });
  } catch (e) {
    if (!(e instanceof LocationConflictError)) throw e;
    return (await store.getByCode(DEFAULT_WAREHOUSE_CODE))!;
  }
}

/** All locations, the default warehouse first created if missing. */
export async function listLocations(store: LocationStore): Promise<Location[]> {
  await ensureDefaultWarehouse(store);
  return store.list();
}

async function freeSlug(store: LocationStore, base: string, selfId: string | null): Promise<string> {
  for (let i = 1; i <= 50; i++) {
    const slug = i === 1 ? base : `${base.slice(0, 66)}-${i}`;
    const hit = await store.getBySlug(slug);
    if (!hit || hit.id === selfId) return slug;
  }
  throw new LocationInputError({ name: "Too many locations with this name in this city — change the name." });
}

export async function createLocation(store: LocationStore, input: { code: unknown; draft: unknown }, now = new Date()): Promise<Location> {
  const code = parseLocationCode(input.code);
  const draft = parseLocationDraft(input.draft, { isDefaultWarehouse: code === DEFAULT_WAREHOUSE_CODE });
  if (await store.getByCode(code)) throw new LocationInputError({ code: "That code is already used." });
  const slug = await freeSlug(store, draft.type === "warehouse" ? `warehouse-${code.toLowerCase()}` : locationSlug(draft.address.city, draft.name), null);
  try {
    return await store.create({ ...draft, id: newLocationId(), code, slug, version: 1, createdAt: now.toISOString(), updatedAt: now.toISOString() });
  } catch (e) {
    if (e instanceof LocationConflictError) throw new LocationInputError(e.field === "code" ? { code: "That code is already used." } : { name: "Another location just took this page address — save again." });
    throw e;
  }
}

/** Returns the saved location, or null when someone else saved first (stale version → 409). */
export async function updateLocation(store: LocationStore, id: string, input: { version: unknown; draft: unknown }, now = new Date()): Promise<Location | null> {
  const cur = await store.get(id);
  if (!cur) throw new LocationInputError({ id: "Location not found." });
  if (typeof input.version !== "number" || !Number.isInteger(input.version)) throw new LocationInputError({ version: "Reload and try again." });
  const draft = parseLocationDraft(input.draft, { isDefaultWarehouse: cur.code === DEFAULT_WAREHOUSE_CODE });
  // The page address follows the name/city of public locations; a warehouse keeps its private one.
  const slug = draft.type === "warehouse" ? cur.slug : await freeSlug(store, locationSlug(draft.address.city, draft.name), id);
  try {
    return await store.update(id, input.version, draft, slug, now);
  } catch (e) {
    if (e instanceof LocationConflictError) throw new LocationInputError({ name: "Another location just took this page address — save again." });
    throw e;
  }
}
