import type { LookbookCountRow, LookbookCountStore, LookbookEventKind } from "@/lib/cms/lookbook-stats";
import type { MongoConn } from "../mongo";
import { isDeadlock, isUniqueViolation, type SqlDb, sqlTx } from "../sql";

/**
 * LB-D4 look counts (lib/cms/lookbook-stats.ts) — one row per place + look + kind, incremented atomically.
 * No personal data: place ("store" / "drop" / "lb-<slug>"), the look's key, the kind and a number.
 */
const toIso = (v: unknown) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

export function createSqlLookbookCounts(db: SqlDb): LookbookCountStore {
  return {
    async bump(place, look, kind, now = new Date()) {
      for (let i = 0; i < 4; i++) {
        // Atomic increment in the database (no read-modify-write race); the first hit inserts the row.
        const r = await sqlTx(db, (trx) => trx.updateTable("lookbook_counts").set((eb) => ({ count: eb("count", "+", 1), updated_at: now })).where("place", "=", place).where("look", "=", look).where("kind", "=", kind).executeTakeFirst(), 5);
        if (Number(r.numUpdatedRows) > 0) return;
        try {
          await db.insertInto("lookbook_counts").values({ place, look, kind, count: 1, created_at: now, updated_at: now }).execute();
          return;
        } catch (e) {
          // Created by a parallel request → increment it on the next pass.
          if (!isUniqueViolation(e) && !isDeadlock(e)) throw e;
        }
      }
      throw new Error("lookbook counter busy");
    },
    async list(place) {
      let q = db.selectFrom("lookbook_counts").select(["place", "look", "kind", "count"]);
      if (place) q = q.where("place", "=", place);
      return (await q.execute()).map((r) => ({ place: r.place, look: r.look, kind: r.kind as LookbookEventKind, count: Number(r.count) }));
    },
    async since() {
      const r = await db.selectFrom("lookbook_counts").select((eb) => eb.fn.min("created_at").as("first")).executeTakeFirst();
      return r?.first ? toIso(r.first) : null;
    },
  };
}

export function createMongoLookbookCounts(conn: Promise<MongoConn>): LookbookCountStore {
  type Doc = { _id: string; place: string; look: string; kind: string; count: number; createdAt: Date; updatedAt: Date };
  const col = async () => (await conn).db.collection<Doc>("lookbook_counts");
  return {
    async bump(place, look, kind, now = new Date()) {
      await (await col()).updateOne({ _id: `${place}|${look}|${kind}` }, { $inc: { count: 1 }, $set: { updatedAt: now }, $setOnInsert: { place, look, kind, createdAt: now } }, { upsert: true });
    },
    async list(place) {
      const docs = await (await col()).find(place ? { place } : {}).toArray();
      return docs.map((d): LookbookCountRow => ({ place: d.place, look: d.look, kind: d.kind as LookbookEventKind, count: d.count }));
    },
    async since() {
      const d = await (await col()).find({}).sort({ createdAt: 1 }).limit(1).next();
      return d ? d.createdAt.toISOString() : null;
    },
  };
}
