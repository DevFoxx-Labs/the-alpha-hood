import { type OfflinePack, type OfflineStore, OpenPackExistsError, randomOfflinePrefix } from "@/lib/pos/offline-store";
import { isMongoDuplicate, type MongoConn, mongoTx } from "../mongo";
import { fromJson, isUniqueViolation, type SqlDb, sqlTx } from "../sql";

/**
 * POS-M7d offline packs + each register's offline series. Tables `pos_offline_series` (device_id PK, prefix UNIQUE,
 * doc = next number per financial year, version) and `pos_offline_packs` (open_device UNIQUE while open). Issue and
 * close lock the series row (SQL `FOR UPDATE`; MongoDB transaction).
 */
type Series = { prefix: string; next: Record<string, number> };

export function createSqlOfflineStore(db: SqlDb): OfflineStore {
  const view = (r: { doc: unknown }) => fromJson<OfflinePack>(r.doc, null as unknown as OfflinePack);
  async function prefixFor(deviceId: string): Promise<string> {
    for (let i = 0; i < 20; i++) {
      const r = await db.selectFrom("pos_offline_series").select("prefix").where("device_id", "=", deviceId).executeTakeFirst();
      if (r) return r.prefix;
      const prefix = randomOfflinePrefix();
      try {
        await db.insertInto("pos_offline_series").values({ device_id: deviceId, prefix, doc: JSON.stringify({ prefix, next: {} } satisfies Series), version: 1 }).execute();
        return prefix;
      } catch (e) {
        if (!isUniqueViolation(e)) throw e; // prefix taken (or a parallel first use) → read again / new prefix
      }
    }
    throw new Error("Could not allocate an offline series");
  }
  const cols = (p: OfflinePack) => ({ status: p.status, open_device: p.status === "open" ? p.deviceId : null, version: p.version, doc: JSON.stringify(p) });
  return {
    prefixFor,
    async issue(pack, count) {
      await prefixFor(pack.deviceId);
      try {
        return await sqlTx(db, async (trx) => {
          const s = await trx.selectFrom("pos_offline_series").select(["doc", "version"]).where("device_id", "=", pack.deviceId).forUpdate().executeTakeFirstOrThrow();
          const doc = fromJson<Series>(s.doc, { prefix: "", next: {} });
          const open = await trx.selectFrom("pos_offline_packs").select("id").where("open_device", "=", pack.deviceId).executeTakeFirst();
          if (open) throw new OpenPackExistsError();
          const from = doc.next[pack.fy] ?? 1;
          const full: OfflinePack = { ...pack, prefix: doc.prefix, from, to: from + count - 1 };
          await trx.updateTable("pos_offline_series").set({ doc: JSON.stringify({ ...doc, next: { ...doc.next, [pack.fy]: full.to + 1 } }), version: Number(s.version) + 1 }).where("device_id", "=", pack.deviceId).execute();
          await trx.insertInto("pos_offline_packs").values({ id: full.id, device_id: full.deviceId, store_code: full.storeCode, issued_at: new Date(full.issuedAt), ...cols(full) }).execute();
          return full;
        });
      } catch (e) {
        if (isUniqueViolation(e)) throw new OpenPackExistsError();
        throw e;
      }
    },
    async get(id) {
      const r = await db.selectFrom("pos_offline_packs").select("doc").where("id", "=", id).executeTakeFirst();
      return r ? view(r) : null;
    },
    async openFor(deviceId) {
      const r = await db.selectFrom("pos_offline_packs").select("doc").where("open_device", "=", deviceId).executeTakeFirst();
      return r ? view(r) : null;
    },
    async update(id, expectedVersion, next) {
      const u = await db.updateTable("pos_offline_packs").set(cols(next)).where("id", "=", id).where("version", "=", expectedVersion).executeTakeFirst();
      return Number(u.numUpdatedRows) === 1 ? next : null;
    },
    async close(id, expectedVersion, next, returnFrom) {
      return sqlTx(db, async (trx) => {
        const r = await trx.selectFrom("pos_offline_packs").select(["doc", "version", "status"]).where("id", "=", id).forUpdate().executeTakeFirst();
        if (!r || Number(r.version) !== expectedVersion || r.status !== "open") return null;
        const cur = view(r);
        const s = await trx.selectFrom("pos_offline_series").select(["doc", "version"]).where("device_id", "=", cur.deviceId).forUpdate().executeTakeFirst();
        if (s) {
          const doc = fromJson<Series>(s.doc, { prefix: "", next: {} });
          if (doc.next[cur.fy] === cur.to + 1) {
            const back = Math.max(cur.from, Math.min(returnFrom, cur.to + 1));
            await trx.updateTable("pos_offline_series").set({ doc: JSON.stringify({ ...doc, next: { ...doc.next, [cur.fy]: back } }), version: Number(s.version) + 1 }).where("device_id", "=", cur.deviceId).execute();
          }
        }
        await trx.updateTable("pos_offline_packs").set(cols(next)).where("id", "=", id).execute();
        return next;
      });
    },
    async list(q) {
      let sel = db.selectFrom("pos_offline_packs").select("doc");
      if (q.storeCode) sel = sel.where("store_code", "=", q.storeCode);
      if (q.deviceId) sel = sel.where("device_id", "=", q.deviceId);
      return (await sel.orderBy("issued_at", "desc").limit(Math.min(q.limit ?? 200, 1000)).execute()).map(view);
    },
  };
}

export function createMongoOfflineStore(conn: Promise<MongoConn>): OfflineStore {
  type SeriesDoc = Series & { _id: string; v: number };
  type PackDoc = OfflinePack & { _id: string; openDevice: string | null };
  const seriesCol = async () => (await conn).db.collection<SeriesDoc>("pos_offline_series");
  const packCol = async () => (await conn).db.collection<PackDoc>("pos_offline_packs");
  const strip = (d: PackDoc | null): OfflinePack | null => {
    if (!d) return null;
    const { _id, openDevice, ...p } = d;
    void _id;
    void openDevice;
    return p;
  };
  async function prefixFor(deviceId: string): Promise<string> {
    const c = await seriesCol();
    for (let i = 0; i < 20; i++) {
      const r = await c.findOne({ _id: deviceId });
      if (r) return r.prefix;
      const prefix = randomOfflinePrefix();
      try {
        await c.insertOne({ _id: deviceId, prefix, next: {}, v: 1 });
        return prefix;
      } catch (e) {
        if (!isMongoDuplicate(e)) throw e;
      }
    }
    throw new Error("Could not allocate an offline series");
  }
  const doc = (p: OfflinePack): PackDoc => ({ ...p, _id: p.id, openDevice: p.status === "open" ? p.deviceId : null });
  return {
    prefixFor,
    async issue(pack, count) {
      await prefixFor(pack.deviceId);
      const c = await conn;
      try {
        return await mongoTx(c, async (session) => {
          const s = await c.db.collection<SeriesDoc>("pos_offline_series").findOneAndUpdate({ _id: pack.deviceId }, { $inc: { v: 1 } }, { session, returnDocument: "after" });
          if (!s) throw new Error("Offline series missing");
          if (await c.db.collection<PackDoc>("pos_offline_packs").findOne({ openDevice: pack.deviceId }, { session })) throw new OpenPackExistsError();
          const from = s.next[pack.fy] ?? 1;
          const full: OfflinePack = { ...pack, prefix: s.prefix, from, to: from + count - 1 };
          await c.db.collection<SeriesDoc>("pos_offline_series").updateOne({ _id: pack.deviceId }, { $set: { [`next.${pack.fy}`]: full.to + 1 } }, { session });
          await c.db.collection<PackDoc>("pos_offline_packs").insertOne(doc(full), { session });
          return full;
        });
      } catch (e) {
        if (isMongoDuplicate(e)) throw new OpenPackExistsError();
        throw e;
      }
    },
    get: async (id) => strip(await (await packCol()).findOne({ _id: id })),
    openFor: async (deviceId) => strip(await (await packCol()).findOne({ openDevice: deviceId })),
    async update(id, expectedVersion, next) {
      const r = await (await packCol()).replaceOne({ _id: id, version: expectedVersion }, doc(next));
      return r.matchedCount === 1 ? next : null;
    },
    async close(id, expectedVersion, next, returnFrom) {
      const c = await conn;
      return mongoTx(c, async (session) => {
        const packs = c.db.collection<PackDoc>("pos_offline_packs");
        const cur = strip(await packs.findOne({ _id: id, version: expectedVersion, status: "open" }, { session }));
        if (!cur) return null;
        const s = await c.db.collection<SeriesDoc>("pos_offline_series").findOneAndUpdate({ _id: cur.deviceId }, { $inc: { v: 1 } }, { session, returnDocument: "after" });
        if (s && s.next[cur.fy] === cur.to + 1) {
          const back = Math.max(cur.from, Math.min(returnFrom, cur.to + 1));
          await c.db.collection<SeriesDoc>("pos_offline_series").updateOne({ _id: cur.deviceId }, { $set: { [`next.${cur.fy}`]: back } }, { session });
        }
        const r = await packs.replaceOne({ _id: id, version: expectedVersion }, doc(next), { session });
        return r.matchedCount === 1 ? next : null;
      });
    },
    async list(q) {
      const f: Record<string, unknown> = {};
      if (q.storeCode) f.storeCode = q.storeCode;
      if (q.deviceId) f.deviceId = q.deviceId;
      return (await (await packCol()).find(f).sort({ issuedAt: -1 }).limit(Math.min(q.limit ?? 200, 1000)).toArray()).map((d) => strip(d)!);
    },
  };
}
