import type { DisplayStore, PosDisplay } from "@/lib/pos/display-store";
import type { MongoConn } from "../mongo";
import { fromJson, type SqlDb } from "../sql";

/**
 * POS-M7a customer screens. Hashes of the tablet credential and the pairing code are UNIQUE columns (lookups by
 * hash); every write is conditional on `version`.
 */
export function createSqlDisplayStore(db: SqlDb): DisplayStore {
  const view = (r: { doc: unknown }) => fromJson<PosDisplay>(r.doc, null as unknown as PosDisplay);
  const cols = (d: PosDisplay) => ({ device_id: d.deviceId, store_code: d.storeCode, status: d.status, credential_hash: d.credentialHash, pairing_hash: d.pairingHash, version: d.version, doc: JSON.stringify(d) });
  return {
    async create(d) {
      await db
        .insertInto("pos_displays")
        .values({ id: d.id, created_at: new Date(d.createdAt), ...cols(d) })
        .execute();
      return d;
    },
    async get(id) {
      const r = await db.selectFrom("pos_displays").select("doc").where("id", "=", id).executeTakeFirst();
      return r ? view(r) : null;
    },
    async byCredential(hash) {
      const r = await db.selectFrom("pos_displays").select("doc").where("credential_hash", "=", hash).executeTakeFirst();
      return r ? view(r) : null;
    },
    async byPairing(hash) {
      const r = await db.selectFrom("pos_displays").select("doc").where("pairing_hash", "=", hash).executeTakeFirst();
      return r ? view(r) : null;
    },
    async listForDevice(deviceId) {
      return (await db.selectFrom("pos_displays").select("doc").where("device_id", "=", deviceId).orderBy("created_at", "asc").orderBy("id", "asc").execute()).map(view);
    },
    async list(q) {
      let sel = db.selectFrom("pos_displays").select("doc");
      if (q.storeCode) sel = sel.where("store_code", "=", q.storeCode);
      return (await sel.orderBy("created_at", "desc").limit(Math.min(q.limit ?? 200, 1000)).execute()).map(view);
    },
    async update(id, expectedVersion, next) {
      const u = await db.updateTable("pos_displays").set(cols(next)).where("id", "=", id).where("version", "=", expectedVersion).executeTakeFirst();
      return Number(u.numUpdatedRows) === 1 ? next : null;
    },
  };
}

export function createMongoDisplayStore(conn: Promise<MongoConn>): DisplayStore {
  type Doc = PosDisplay & { _id: string };
  const col = async () => (await conn).db.collection<Doc>("pos_displays");
  const strip = (d: Doc | null): PosDisplay | null => {
    if (!d) return null;
    const { _id, ...x } = d;
    void _id;
    return x;
  };
  return {
    async create(d) {
      await (await col()).insertOne({ ...d, _id: d.id });
      return d;
    },
    get: async (id) => strip(await (await col()).findOne({ _id: id })),
    byCredential: async (hash) => strip(await (await col()).findOne({ credentialHash: hash })),
    byPairing: async (hash) => strip(await (await col()).findOne({ pairingHash: hash })),
    listForDevice: async (deviceId) => (await (await col()).find({ deviceId }).sort({ createdAt: 1, _id: 1 }).toArray()).map((d) => strip(d)!),
    list: async (q) => (await (await col()).find(q.storeCode ? { storeCode: q.storeCode } : {}).sort({ createdAt: -1 }).limit(Math.min(q.limit ?? 200, 1000)).toArray()).map((d) => strip(d)!),
    async update(id, expectedVersion, next) {
      const r = await (await col()).replaceOne({ _id: id, version: expectedVersion }, { ...next });
      return r.matchedCount === 1 ? next : null;
    },
  };
}
