import { dbStores } from "@/lib/db";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import type { PosDevice, PosSession, PosStaff } from "./auth-types";

/**
 * Storage for POS registers, POS staff and register sessions (POS-M1a). Every change of a staff or device record is
 * conditional on what the caller read (`expected`), so two admins — or a sign-in and a disable — can't interleave.
 * Device credential and session tokens are stored only as SHA-256 hashes (UNIQUE).
 */
export interface PosStore {
  // staff
  createStaff(s: PosStaff): Promise<PosStaff>;
  getStaff(id: string): Promise<PosStaff | null>;
  listStaff(): Promise<PosStaff[]>;
  /** Writes when the stored `version` + `updatedAt` still match `expected` (optimistic). Returns the new row or null. */
  updateStaff(id: string, expected: Pick<PosStaff, "version" | "updatedAt">, next: PosStaff): Promise<PosStaff | null>;
  // devices
  createDevice(d: PosDevice): Promise<PosDevice>;
  getDevice(id: string): Promise<PosDevice | null>;
  deviceByCredential(hash: string): Promise<PosDevice | null>;
  deviceByPairing(hash: string): Promise<PosDevice | null>;
  listDevices(): Promise<PosDevice[]>;
  /** Writes when the stored status + pairingHash still match (enrol / revoke / new code can't race). */
  updateDevice(id: string, expected: Pick<PosDevice, "status" | "pairingHash">, next: PosDevice): Promise<PosDevice | null>;
  // sessions
  createSession(s: PosSession): Promise<void>;
  getSession(tokenHash: string): Promise<PosSession | null>;
  touchSession(tokenHash: string, lastSeenAt: string): Promise<void>;
  deleteSession(tokenHash: string): Promise<void>;
  deleteSessionsFor(q: { staffId?: string; deviceId?: string }): Promise<number>;
}

export function createMemoryPosStore(): PosStore {
  const staff = new Map<string, PosStaff>();
  const devices = new Map<string, PosDevice>();
  const sessions = new Map<string, PosSession>();
  const c = <T>(x: T | undefined) => (x ? structuredClone(x) : null);
  return {
    async createStaff(s) {
      if (staff.has(s.id)) throw new Error("duplicate staff id");
      staff.set(s.id, structuredClone(s));
      return c(s)!;
    },
    getStaff: async (id) => c(staff.get(id)),
    listStaff: async () => [...staff.values()].sort((a, b) => a.name.localeCompare(b.name)).map((s) => c(s)!),
    async updateStaff(id, expected, next) {
      const cur = staff.get(id);
      if (!cur || cur.version !== expected.version || cur.updatedAt !== expected.updatedAt) return null;
      staff.set(id, structuredClone(next));
      return c(next);
    },
    async createDevice(d) {
      if (devices.has(d.id)) throw new Error("duplicate device id");
      devices.set(d.id, structuredClone(d));
      return c(d)!;
    },
    getDevice: async (id) => c(devices.get(id)),
    deviceByCredential: async (h) => c([...devices.values()].find((d) => d.credentialHash === h)),
    deviceByPairing: async (h) => c([...devices.values()].find((d) => d.pairingHash === h)),
    listDevices: async () => [...devices.values()].sort((a, b) => a.storeCode.localeCompare(b.storeCode) || a.name.localeCompare(b.name)).map((d) => c(d)!),
    async updateDevice(id, expected, next) {
      const cur = devices.get(id);
      if (!cur || cur.status !== expected.status || cur.pairingHash !== expected.pairingHash) return null;
      devices.set(id, structuredClone(next));
      return c(next);
    },
    async createSession(s) {
      sessions.set(s.tokenHash, structuredClone(s));
    },
    getSession: async (h) => c(sessions.get(h)),
    async touchSession(h, at) {
      const s = sessions.get(h);
      if (s) s.lastSeenAt = at;
    },
    async deleteSession(h) {
      sessions.delete(h);
    },
    async deleteSessionsFor(q) {
      let n = 0;
      for (const [k, s] of sessions) {
        if ((q.staffId && s.staffId === q.staffId) || (q.deviceId && s.deviceId === q.deviceId)) {
          sessions.delete(k);
          n++;
        }
      }
      return n;
    },
  };
}

export function resolvePosStore(env: Env = process.env): PosStore {
  const db = dbStores(env);
  if (db) return db.pos;
  if (mockDataAllowed(env)) return devSingleton("pos-store", createMemoryPosStore);
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("POS");
  };
  return {
    createStaff: fail,
    getStaff: fail,
    listStaff: fail,
    updateStaff: fail,
    createDevice: fail,
    getDevice: fail,
    deviceByCredential: fail,
    deviceByPairing: fail,
    listDevices: fail,
    updateDevice: fail,
    createSession: fail,
    getSession: fail,
    touchSession: fail,
    deleteSession: fail,
    deleteSessionsFor: fail,
  };
}
