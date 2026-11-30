import type { PosDevice, PosSession, PosStaff } from "@/lib/pos/auth-types";
import type { PosStore } from "@/lib/pos/store";
import type { MongoConn } from "../mongo";
import { fromJson, type SqlDb, toIso } from "../sql";

/**
 * POS registers, staff and sessions on the own backend (POS-M1a). Staff / device rows: key columns + a JSON doc;
 * every update is conditional on what the caller read. Credential, pairing and session values are SHA-256 hashes
 * (UNIQUE); the raw values never reach the database.
 */
export function createSqlPosStore(db: SqlDb): PosStore {
  type StaffRow = { id: string; status: string; doc: unknown; version: number | string; updated_at: Date | string };
  type DeviceRow = { id: string; store_code: string; status: string; credential_hash: string | null; pairing_hash: string | null; doc: unknown };
  const staffView = (r: StaffRow): PosStaff => fromJson<PosStaff>(r.doc, null as unknown as PosStaff);
  const deviceView = (r: DeviceRow): PosDevice => fromJson<PosDevice>(r.doc, null as unknown as PosDevice);
  const sessionView = (r: { token_hash: string; device_id: string; staff_id: string; store_code: string; staff_version: number | string; created_at: Date | string; last_seen_at: Date | string; expires_at: Date | string }): PosSession => ({
    tokenHash: r.token_hash,
    deviceId: r.device_id,
    staffId: r.staff_id,
    storeCode: r.store_code,
    staffVersion: Number(r.staff_version),
    createdAt: toIso(r.created_at),
    lastSeenAt: toIso(r.last_seen_at),
    expiresAt: toIso(r.expires_at),
  });
  const staffRow = (s: PosStaff) => ({ id: s.id, status: s.status, doc: JSON.stringify(s), version: s.version, updated_at: new Date(s.updatedAt) });
  const deviceRow = (d: PosDevice) => ({ id: d.id, store_code: d.storeCode, status: d.status, credential_hash: d.credentialHash, pairing_hash: d.pairingHash, doc: JSON.stringify(d) });
  return {
    async createStaff(s) {
      await db.insertInto("pos_staff").values(staffRow(s)).execute();
      return s;
    },
    async getStaff(id) {
      const r = await db.selectFrom("pos_staff").selectAll().where("id", "=", id).executeTakeFirst();
      return r ? staffView(r) : null;
    },
    async listStaff() {
      return (await db.selectFrom("pos_staff").selectAll().execute()).map(staffView).sort((a, b) => a.name.localeCompare(b.name));
    },
    async updateStaff(id, expected, next) {
      const r = await db.updateTable("pos_staff").set(staffRow(next)).where("id", "=", id).where("version", "=", expected.version).where("updated_at", "=", new Date(expected.updatedAt)).executeTakeFirst();
      return Number(r.numUpdatedRows) === 1 ? next : null;
    },
    async createDevice(d) {
      await db.insertInto("pos_devices").values(deviceRow(d)).execute();
      return d;
    },
    async getDevice(id) {
      const r = await db.selectFrom("pos_devices").selectAll().where("id", "=", id).executeTakeFirst();
      return r ? deviceView(r) : null;
    },
    async deviceByCredential(h) {
      const r = await db.selectFrom("pos_devices").selectAll().where("credential_hash", "=", h).executeTakeFirst();
      return r ? deviceView(r) : null;
    },
    async deviceByPairing(h) {
      const r = await db.selectFrom("pos_devices").selectAll().where("pairing_hash", "=", h).executeTakeFirst();
      return r ? deviceView(r) : null;
    },
    async listDevices() {
      return (await db.selectFrom("pos_devices").selectAll().orderBy("store_code").execute()).map(deviceView);
    },
    async updateDevice(id, expected, next) {
      let q = db.updateTable("pos_devices").set(deviceRow(next)).where("id", "=", id).where("status", "=", expected.status);
      q = expected.pairingHash === null ? q.where("pairing_hash", "is", null) : q.where("pairing_hash", "=", expected.pairingHash);
      const r = await q.executeTakeFirst();
      return Number(r.numUpdatedRows) === 1 ? next : null;
    },
    async createSession(s) {
      await db
        .insertInto("pos_sessions")
        .values({ token_hash: s.tokenHash, device_id: s.deviceId, staff_id: s.staffId, store_code: s.storeCode, staff_version: s.staffVersion, created_at: new Date(s.createdAt), last_seen_at: new Date(s.lastSeenAt), expires_at: new Date(s.expiresAt) })
        .execute();
    },
    async getSession(h) {
      const r = await db.selectFrom("pos_sessions").selectAll().where("token_hash", "=", h).executeTakeFirst();
      return r ? sessionView(r) : null;
    },
    async touchSession(h, at) {
      await db.updateTable("pos_sessions").set({ last_seen_at: new Date(at) }).where("token_hash", "=", h).execute();
    },
    async deleteSession(h) {
      await db.deleteFrom("pos_sessions").where("token_hash", "=", h).execute();
    },
    async deleteSessionsFor(q) {
      if (!q.staffId && !q.deviceId) return 0;
      let d = db.deleteFrom("pos_sessions");
      if (q.staffId) d = d.where("staff_id", "=", q.staffId);
      if (q.deviceId) d = d.where("device_id", "=", q.deviceId);
      return Number((await d.executeTakeFirst()).numDeletedRows);
    },
  };
}

export function createMongoPosStore(conn: Promise<MongoConn>): PosStore {
  type SDoc = PosStaff & { _id: string };
  type DDoc = PosDevice & { _id: string };
  type XDoc = PosSession & { _id: string; expiresAtDate: Date };
  const staff = async () => (await conn).db.collection<SDoc>("pos_staff");
  const devices = async () => (await conn).db.collection<DDoc>("pos_devices");
  const sessions = async () => (await conn).db.collection<XDoc>("pos_sessions");
  const strip = <T extends { _id: string }>(d: T | null) => {
    if (!d) return null;
    const { _id, ...rest } = d;
    void _id;
    return rest;
  };
  return {
    async createStaff(s) {
      await (await staff()).insertOne({ ...s, _id: s.id });
      return s;
    },
    getStaff: async (id) => strip(await (await staff()).findOne({ _id: id })) as PosStaff | null,
    listStaff: async () => ((await (await staff()).find().toArray()).map((d) => strip(d)) as PosStaff[]).sort((a, b) => a.name.localeCompare(b.name)),
    async updateStaff(id, expected, next) {
      const r = await (await staff()).replaceOne({ _id: id, version: expected.version, updatedAt: expected.updatedAt }, { ...next });
      return r.matchedCount === 1 ? next : null;
    },
    async createDevice(d) {
      await (await devices()).insertOne({ ...d, _id: d.id });
      return d;
    },
    getDevice: async (id) => strip(await (await devices()).findOne({ _id: id })) as PosDevice | null,
    deviceByCredential: async (h) => strip(await (await devices()).findOne({ credentialHash: h })) as PosDevice | null,
    deviceByPairing: async (h) => strip(await (await devices()).findOne({ pairingHash: h })) as PosDevice | null,
    listDevices: async () => (await (await devices()).find().sort({ storeCode: 1, name: 1 }).toArray()).map((d) => strip(d)) as PosDevice[],
    async updateDevice(id, expected, next) {
      const r = await (await devices()).replaceOne({ _id: id, status: expected.status, pairingHash: expected.pairingHash }, { ...next });
      return r.matchedCount === 1 ? next : null;
    },
    async createSession(s) {
      await (await sessions()).insertOne({ ...s, _id: s.tokenHash, expiresAtDate: new Date(s.expiresAt) });
    },
    async getSession(h) {
      const d = await (await sessions()).findOne({ _id: h });
      if (!d) return null;
      const { _id, expiresAtDate, ...rest } = d;
      void _id;
      void expiresAtDate;
      return rest;
    },
    async touchSession(h, at) {
      await (await sessions()).updateOne({ _id: h }, { $set: { lastSeenAt: at } });
    },
    async deleteSession(h) {
      await (await sessions()).deleteOne({ _id: h });
    },
    async deleteSessionsFor(q) {
      if (!q.staffId && !q.deviceId) return 0;
      const f: Record<string, string> = {};
      if (q.staffId) f.staffId = q.staffId;
      if (q.deviceId) f.deviceId = q.deviceId;
      return (await (await sessions()).deleteMany(f)).deletedCount;
    },
  };
}
