import { ShiftConflictError, type ShiftStore } from "@/lib/pos/shift-store";
import type { Shift } from "@/lib/pos/shift-types";
import { isMongoDuplicate, type MongoConn } from "../mongo";
import { fromJson, isUniqueViolation, type SqlDb } from "../sql";

/**
 * POS shifts on the own backend (POS-M1b). `open_device` holds the register id only while the shift is open and is
 * UNIQUE — the database itself refuses a second open shift on one register (NULLs never collide). Updates are
 * conditional on (status, version).
 */
export function createSqlShiftStore(db: SqlDb): ShiftStore {
  type Row = { doc: unknown };
  const view = (r: Row) => fromJson<Shift>(r.doc, null as unknown as Shift);
  const row = (s: Shift) => ({
    id: s.id,
    store_code: s.storeCode,
    device_id: s.deviceId,
    open_device: s.status === "open" ? s.deviceId : null,
    status: s.status,
    business_date: s.businessDate,
    opened_at: new Date(s.openedAt),
    closed_at: s.close ? new Date(s.close.at) : null,
    version: s.version,
    doc: JSON.stringify(s),
  });
  return {
    async create(s) {
      try {
        await db.insertInto("pos_shifts").values(row(s)).execute();
      } catch (e) {
        if (isUniqueViolation(e)) throw new ShiftConflictError();
        throw e;
      }
      return s;
    },
    async get(id) {
      const r = await db.selectFrom("pos_shifts").select("doc").where("id", "=", id).executeTakeFirst();
      return r ? view(r) : null;
    },
    async openFor(deviceId) {
      const r = await db.selectFrom("pos_shifts").select("doc").where("open_device", "=", deviceId).executeTakeFirst();
      return r ? view(r) : null;
    },
    async lastClosedFor(deviceId) {
      const r = await db.selectFrom("pos_shifts").select("doc").where("device_id", "=", deviceId).where("status", "=", "closed").orderBy("closed_at", "desc").limit(1).executeTakeFirst();
      return r ? view(r) : null;
    },
    async list(q) {
      let sel = db.selectFrom("pos_shifts").select("doc");
      if (q.storeCode) sel = sel.where("store_code", "=", q.storeCode);
      if (q.status) sel = sel.where("status", "=", q.status);
      if (q.from) sel = sel.where("business_date", ">=", q.from);
      if (q.to) sel = sel.where("business_date", "<=", q.to);
      return (await sel.orderBy("opened_at", "desc").limit(Math.min(q.limit ?? 200, 1000)).execute()).map(view);
    },
    async update(id, expected, next) {
      try {
        const r = await db.updateTable("pos_shifts").set(row(next)).where("id", "=", id).where("status", "=", expected.status).where("version", "=", expected.version).executeTakeFirst();
        return Number(r.numUpdatedRows) === 1 ? next : null;
      } catch (e) {
        if (isUniqueViolation(e)) throw new ShiftConflictError();
        throw e;
      }
    },
  };
}

export function createMongoShiftStore(conn: Promise<MongoConn>): ShiftStore {
  type Doc = Shift & { _id: string; openDevice: string | null };
  const col = async () => (await conn).db.collection<Doc>("pos_shifts");
  const strip = (d: Doc | null): Shift | null => {
    if (!d) return null;
    const { _id, openDevice, ...s } = d;
    void _id;
    void openDevice;
    return s;
  };
  const doc = (s: Shift): Doc => ({ ...s, _id: s.id, openDevice: s.status === "open" ? s.deviceId : null });
  return {
    async create(s) {
      try {
        await (await col()).insertOne(doc(s));
      } catch (e) {
        if (isMongoDuplicate(e)) throw new ShiftConflictError();
        throw e;
      }
      return s;
    },
    get: async (id) => strip(await (await col()).findOne({ _id: id })),
    openFor: async (deviceId) => strip(await (await col()).findOne({ openDevice: deviceId })),
    lastClosedFor: async (deviceId) => strip((await (await col()).find({ deviceId, status: "closed" }).sort({ "close.at": -1 }).limit(1).toArray())[0] ?? null),
    async list(q) {
      const f: Record<string, unknown> = {};
      if (q.storeCode) f.storeCode = q.storeCode;
      if (q.status) f.status = q.status;
      if (q.from || q.to) f.businessDate = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
      return (await (await col()).find(f).sort({ openedAt: -1 }).limit(Math.min(q.limit ?? 200, 1000)).toArray()).map((d) => strip(d)!);
    },
    async update(id, expected, next) {
      try {
        const r = await (await col()).replaceOne({ _id: id, status: expected.status, version: expected.version }, doc(next));
        return r.matchedCount === 1 ? next : null;
      } catch (e) {
        if (isMongoDuplicate(e)) throw new ShiftConflictError();
        throw e;
      }
    },
  };
}
