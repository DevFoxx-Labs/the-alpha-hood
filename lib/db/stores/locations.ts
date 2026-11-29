import type { Location, LocationDraft } from "@/lib/locations/types";
import { LocationConflictError, type LocationStore } from "@/lib/locations/store";
import { isMongoDuplicate, type MongoConn } from "../mongo";
import { fromJson, isUniqueViolation, type SqlDb, toIso } from "../sql";

/**
 * Locations on the own backend (OMNI-M0, LOC-01). UNIQUE `code` and `slug` are database rules; updates are
 * conditional on `version` (optimistic concurrency). No delete path exists by design.
 */
type Doc = LocationDraft;

/** Which UNIQUE index a duplicate-key error hit (MySQL names the key in the message; PostgreSQL in `constraint`). */
function conflictField(e: unknown): "code" | "slug" {
  const o = e as { message?: string; constraint?: string; keyPattern?: Record<string, unknown> };
  if (o.keyPattern) return "code" in o.keyPattern ? "code" : "slug";
  // Match the index name only — the message also carries the duplicate value, which could contain "code".
  return /locations_code_uq/.test(`${o.constraint ?? ""} ${o.message ?? ""}`) ? "code" : "slug";
}

const draftOf = (l: LocationDraft): Doc => ({
  name: l.name,
  type: l.type,
  status: l.status,
  region: l.region,
  address: l.address,
  geo: l.geo,
  phone: l.phone,
  whatsapp: l.whatsapp,
  email: l.email,
  gstin: l.gstin,
  hours: l.hours,
  specialDays: l.specialDays,
  capabilities: l.capabilities,
  safetyStock: l.safetyStock,
  showOnLocator: l.showOnLocator,
  description: l.description,
  amenities: l.amenities,
  reopensOn: l.reopensOn,
});

export function createSqlLocationStore(db: SqlDb): LocationStore {
  type Row = { id: string; code: string; slug: string; doc: unknown; version: number | string; created_at: Date | string; updated_at: Date | string };
  const view = (r: Row): Location => ({ ...fromJson<Doc>(r.doc, {} as Doc), id: r.id, code: r.code, slug: r.slug, version: Number(r.version), createdAt: toIso(r.created_at), updatedAt: toIso(r.updated_at) });
  const one = async (col: "id" | "code" | "slug", v: string) => {
    const r = await db.selectFrom("locations").selectAll().where(col, "=", v).executeTakeFirst();
    return r ? view(r) : null;
  };
  return {
    async list() {
      return (await db.selectFrom("locations").selectAll().orderBy("code").execute()).map(view);
    },
    get: (id) => one("id", id),
    getByCode: (code) => one("code", code),
    getBySlug: (slug) => one("slug", slug),
    async create(row) {
      const doc = draftOf(row);
      try {
        await db
          .insertInto("locations")
          .values({ id: row.id, code: row.code, slug: row.slug, type: doc.type, status: doc.status, show_on_locator: doc.showOnLocator, doc: JSON.stringify(doc), version: row.version, created_at: new Date(row.createdAt), updated_at: new Date(row.updatedAt) })
          .execute();
      } catch (e) {
        if (isUniqueViolation(e)) throw new LocationConflictError(conflictField(e));
        throw e;
      }
      return (await one("id", row.id))!;
    },
    async update(id, expectedVersion, draft, slug, now) {
      const doc = draftOf(draft);
      try {
        const r = await db
          .updateTable("locations")
          .set({ slug, type: doc.type, status: doc.status, show_on_locator: doc.showOnLocator, doc: JSON.stringify(doc), version: expectedVersion + 1, updated_at: now })
          .where("id", "=", id)
          .where("version", "=", expectedVersion)
          .executeTakeFirst();
        if (Number(r.numUpdatedRows) !== 1) return null;
      } catch (e) {
        if (isUniqueViolation(e)) throw new LocationConflictError("slug");
        throw e;
      }
      return one("id", id);
    },
  };
}

export function createMongoLocationStore(conn: Promise<MongoConn>): LocationStore {
  type MDoc = Doc & { _id: string; code: string; slug: string; version: number; createdAt: Date; updatedAt: Date };
  const col = async () => (await conn).db.collection<MDoc>("locations");
  const view = (d: MDoc): Location => {
    const { _id, createdAt, updatedAt, ...rest } = d;
    return { ...rest, id: _id, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
  };
  const one = async (filter: Partial<Pick<MDoc, "_id" | "code" | "slug">>) => {
    const d = await (await col()).findOne(filter);
    return d ? view(d) : null;
  };
  return {
    async list() {
      return (await (await col()).find().sort({ code: 1 }).toArray()).map(view);
    },
    get: (id) => one({ _id: id }),
    getByCode: (code) => one({ code }),
    getBySlug: (slug) => one({ slug }),
    async create(row) {
      try {
        await (await col()).insertOne({ ...draftOf(row), _id: row.id, code: row.code, slug: row.slug, version: row.version, createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt) });
      } catch (e) {
        if (isMongoDuplicate(e)) throw new LocationConflictError(conflictField(e));
        throw e;
      }
      return (await one({ _id: row.id }))!;
    },
    async update(id, expectedVersion, draft, slug, now) {
      try {
        const r = await (await col()).updateOne({ _id: id, version: expectedVersion }, { $set: { ...draftOf(draft), slug, version: expectedVersion + 1, updatedAt: now } });
        if (r.matchedCount !== 1) return null;
      } catch (e) {
        if (isMongoDuplicate(e)) throw new LocationConflictError("slug");
        throw e;
      }
      return one({ _id: id });
    },
  };
}
