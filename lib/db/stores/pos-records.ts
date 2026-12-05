import { AlreadyClockedInError, type Attendance, type AttendanceStore, type DepositStore, DuplicateDepositError, type PaymentStore, type PosDeposit, type PosPayment } from "@/lib/pos/records-store";
import { isMongoDuplicate, type MongoConn } from "../mongo";
import { fromJson, isUniqueViolation, type SqlDb } from "../sql";

/**
 * POS-M1d records on the own backend: UPI QR payments (UNIQUE gateway payment id) and bank deposits (UNIQUE store +
 * slip number). Documents with a version; updates are conditional on it.
 */
export function createSqlPaymentStore(db: SqlDb): PaymentStore {
  const view = (r: { doc: unknown }) => fromJson<PosPayment>(r.doc, null as unknown as PosPayment);
  const row = (p: PosPayment) => ({ id: p.id, device_id: p.deviceId, store_code: p.storeCode, idem_key: p.key, payment_id: p.paymentId, status: p.status, created_at: new Date(p.createdAt), version: p.version, doc: JSON.stringify(p) });
  return {
    async create(p) {
      await db.insertInto("pos_payments").values(row(p)).execute();
      return p;
    },
    async get(id) {
      const r = await db.selectFrom("pos_payments").select("doc").where("id", "=", id).executeTakeFirst();
      return r ? view(r) : null;
    },
    async byKey(deviceId, key) {
      const r = await db.selectFrom("pos_payments").select("doc").where("device_id", "=", deviceId).where("idem_key", "=", key).orderBy("created_at", "desc").limit(1).executeTakeFirst();
      return r ? view(r) : null;
    },
    async list(q) {
      let sel = db.selectFrom("pos_payments").select("doc");
      if (q.storeCode) sel = sel.where("store_code", "=", q.storeCode);
      if (q.status?.length) sel = sel.where("status", "in", q.status);
      return (await sel.orderBy("created_at", "desc").limit(Math.min(q.limit ?? 200, 1000)).execute()).map(view);
    },
    async update(id, expectedVersion, next) {
      const r = await db.updateTable("pos_payments").set({ status: next.status, version: next.version, doc: JSON.stringify(next) }).where("id", "=", id).where("version", "=", expectedVersion).executeTakeFirst();
      return Number(r.numUpdatedRows) === 1 ? next : null;
    },
  };
}

export function createSqlDepositStore(db: SqlDb): DepositStore {
  const view = (r: { doc: unknown }) => fromJson<PosDeposit>(r.doc, null as unknown as PosDeposit);
  return {
    async create(d) {
      try {
        await db
          .insertInto("pos_deposits")
          .values({ id: d.id, store_code: d.storeCode, slip_no: d.slipNo, business_date: d.businessDate, status: d.status, amount: d.amount, recorded_at: new Date(d.recordedAt), version: d.version, doc: JSON.stringify(d) })
          .execute();
      } catch (e) {
        if (isUniqueViolation(e)) throw new DuplicateDepositError();
        throw e;
      }
      return d;
    },
    async get(id) {
      const r = await db.selectFrom("pos_deposits").select("doc").where("id", "=", id).executeTakeFirst();
      return r ? view(r) : null;
    },
    async list(q) {
      let sel = db.selectFrom("pos_deposits").select("doc");
      if (q.storeCode) sel = sel.where("store_code", "=", q.storeCode);
      if (q.status) sel = sel.where("status", "=", q.status);
      if (q.from) sel = sel.where("business_date", ">=", q.from);
      if (q.to) sel = sel.where("business_date", "<=", q.to);
      return (await sel.orderBy("business_date", "desc").orderBy("recorded_at", "desc").limit(Math.min(q.limit ?? 200, 1000)).execute()).map(view);
    },
    async update(id, expectedVersion, next) {
      const r = await db.updateTable("pos_deposits").set({ status: next.status, version: next.version, doc: JSON.stringify(next) }).where("id", "=", id).where("version", "=", expectedVersion).executeTakeFirst();
      return Number(r.numUpdatedRows) === 1 ? next : null;
    },
  };
}

function strip<T extends { id: string }>(d: (T & { _id: string }) | null): T | null {
  if (!d) return null;
  const { _id, ...rest } = d;
  void _id;
  return rest as unknown as T;
}

export function createMongoPaymentStore(conn: Promise<MongoConn>): PaymentStore {
  type Doc = PosPayment & { _id: string };
  const col = async () => (await conn).db.collection<Doc>("pos_payments");
  return {
    async create(p) {
      await (await col()).insertOne({ ...p, _id: p.id });
      return p;
    },
    get: async (id) => strip<PosPayment>(await (await col()).findOne({ _id: id })),
    byKey: async (deviceId, key) => strip<PosPayment>((await (await col()).find({ deviceId, key }).sort({ createdAt: -1 }).limit(1).toArray())[0] ?? null),
    async list(q) {
      const f: Record<string, unknown> = {};
      if (q.storeCode) f.storeCode = q.storeCode;
      if (q.status?.length) f.status = { $in: q.status };
      return (await (await col()).find(f).sort({ createdAt: -1 }).limit(Math.min(q.limit ?? 200, 1000)).toArray()).map((d) => strip<PosPayment>(d)!);
    },
    async update(id, expectedVersion, next) {
      const r = await (await col()).replaceOne({ _id: id, version: expectedVersion }, { ...next });
      return r.matchedCount === 1 ? next : null;
    },
  };
}

export function createMongoDepositStore(conn: Promise<MongoConn>): DepositStore {
  type Doc = PosDeposit & { _id: string };
  const col = async () => (await conn).db.collection<Doc>("pos_deposits");
  return {
    async create(d) {
      try {
        await (await col()).insertOne({ ...d, _id: d.id });
      } catch (e) {
        if (isMongoDuplicate(e)) throw new DuplicateDepositError();
        throw e;
      }
      return d;
    },
    get: async (id) => strip<PosDeposit>(await (await col()).findOne({ _id: id })),
    async list(q) {
      const f: Record<string, unknown> = {};
      if (q.storeCode) f.storeCode = q.storeCode;
      if (q.status) f.status = q.status;
      if (q.from || q.to) f.businessDate = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
      return (await (await col()).find(f).sort({ businessDate: -1, recordedAt: -1 }).limit(Math.min(q.limit ?? 200, 1000)).toArray()).map((d) => strip<PosDeposit>(d)!);
    },
    async update(id, expectedVersion, next) {
      const r = await (await col()).replaceOne({ _id: id, version: expectedVersion }, { ...next });
      return r.matchedCount === 1 ? next : null;
    },
  };
}

/** POS-AUTH-06: `open_staff` = staff id while clocked in (UNIQUE → one open clock-in per person), NULL after. */
export function createSqlAttendanceStore(db: SqlDb): AttendanceStore {
  const view = (r: { doc: unknown }) => fromJson<Attendance>(r.doc, null as unknown as Attendance);
  return {
    async clockIn(a) {
      try {
        await db.insertInto("pos_attendance").values({ id: a.id, staff_id: a.staffId, open_staff: a.staffId, store_code: a.storeCode, day: a.day, in_at: new Date(a.inAt), version: a.version, doc: JSON.stringify(a) }).execute();
      } catch (e) {
        if (isUniqueViolation(e)) throw new AlreadyClockedInError();
        throw e;
      }
      return a;
    },
    async openFor(staffId) {
      const r = await db.selectFrom("pos_attendance").select("doc").where("open_staff", "=", staffId).executeTakeFirst();
      return r ? view(r) : null;
    },
    async clockOut(id, at) {
      const r = await db.selectFrom("pos_attendance").select(["doc", "version"]).where("id", "=", id).executeTakeFirst();
      if (!r) return null;
      const cur = view(r);
      if (cur.outAt) return null;
      const next: Attendance = { ...cur, outAt: at, version: cur.version + 1 };
      const u = await db.updateTable("pos_attendance").set({ open_staff: null, version: next.version, doc: JSON.stringify(next) }).where("id", "=", id).where("version", "=", cur.version).executeTakeFirst();
      return Number(u.numUpdatedRows) === 1 ? next : null;
    },
    async list(q) {
      let sel = db.selectFrom("pos_attendance").select("doc");
      if (q.storeCode) sel = sel.where("store_code", "=", q.storeCode);
      if (q.staffId) sel = sel.where("staff_id", "=", q.staffId);
      if (q.from) sel = sel.where("day", ">=", q.from);
      if (q.to) sel = sel.where("day", "<=", q.to);
      return (await sel.orderBy("in_at", "desc").limit(Math.min(q.limit ?? 500, 2000)).execute()).map(view);
    },
  };
}

export function createMongoAttendanceStore(conn: Promise<MongoConn>): AttendanceStore {
  type Doc = Attendance & { _id: string; openStaff: string | null };
  const col = async () => (await conn).db.collection<Doc>("pos_attendance");
  const strip = (d: Doc | null): Attendance | null => {
    if (!d) return null;
    const { _id, openStaff, ...a } = d;
    void _id;
    void openStaff;
    return a;
  };
  return {
    async clockIn(a) {
      try {
        await (await col()).insertOne({ ...a, _id: a.id, openStaff: a.staffId });
      } catch (e) {
        if (isMongoDuplicate(e)) throw new AlreadyClockedInError();
        throw e;
      }
      return a;
    },
    openFor: async (staffId) => strip(await (await col()).findOne({ openStaff: staffId })),
    async clockOut(id, at) {
      const d = await (await col()).findOneAndUpdate({ _id: id, outAt: null }, { $set: { outAt: at, openStaff: null }, $inc: { version: 1 } }, { returnDocument: "after" });
      return strip(d);
    },
    async list(q) {
      const f: Record<string, unknown> = {};
      if (q.storeCode) f.storeCode = q.storeCode;
      if (q.staffId) f.staffId = q.staffId;
      if (q.from || q.to) f.day = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
      return (await (await col()).find(f).sort({ inAt: -1 }).limit(Math.min(q.limit ?? 500, 2000)).toArray()).map((d) => strip(d)!);
    },
  };
}
