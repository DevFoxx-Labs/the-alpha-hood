import { dbStores } from "@/lib/db";
import { BackendUnavailableError, devSingleton, type Env, mockDataAllowed } from "@/lib/mock-guard";
import type { DisplayConsentPurpose, DisplayState } from "./display-types";

/**
 * POS-M7a (POS-DEV-05): customer screens on a separate device (a tablet), paired to ONE register. The register
 * publishes what the customer should see; the tablet polls it. A consent question ("offers on WhatsApp?") is
 * stored on the screen record until the customer answers on the tablet.
 *
 * Every change is conditional on `version` (optimistic), so a publish, a consent answer and an unpair can't
 * interleave. The tablet's credential and its pairing code are stored only as SHA-256 hashes (UNIQUE).
 */

export interface ConsentAsk {
  id: string;
  /** Server only — never sent to the screen or the register. */
  customerId: string;
  firstName: string | null;
  /** The customer's current choice per purpose when the question was asked. */
  purposes: { purpose: DisplayConsentPurpose; on: boolean }[];
  status: "pending" | "answered" | "cancelled";
  askedBy: string;
  createdAt: string;
  expiresAt: string;
  answeredAt: string | null;
}

export interface PosDisplay {
  id: string;
  /** The register this screen follows. */
  deviceId: string;
  storeCode: string;
  name: string;
  status: "pending" | "active" | "revoked";
  credentialHash: string | null;
  pairingHash: string | null;
  pairingExpiresAt: string | null;
  pairingAttempts: number;
  state: DisplayState;
  /** Bumped on every publish; the screen asks "anything newer than N?". */
  stateVersion: number;
  consent: ConsentAsk | null;
  version: number;
  createdAt: string;
  pairedAt: string | null;
  lastSeenAt: string | null;
}

export interface DisplayStore {
  create(d: PosDisplay): Promise<PosDisplay>;
  get(id: string): Promise<PosDisplay | null>;
  byCredential(hash: string): Promise<PosDisplay | null>;
  byPairing(hash: string): Promise<PosDisplay | null>;
  listForDevice(deviceId: string): Promise<PosDisplay[]>;
  list(q: { storeCode?: string; limit?: number }): Promise<PosDisplay[]>;
  /** Writes when the stored `version` is still `expectedVersion`. Returns the new record or null. */
  update(id: string, expectedVersion: number, next: PosDisplay): Promise<PosDisplay | null>;
}

const clone = <T>(v: T | null | undefined): T | null => (v ? (structuredClone(v) as T) : null);

export function createMemoryDisplayStore(): DisplayStore {
  const rows = new Map<string, PosDisplay>();
  return {
    async create(d) {
      if (rows.has(d.id) || (d.pairingHash && [...rows.values()].some((x) => x.pairingHash === d.pairingHash))) throw new Error("duplicate display");
      rows.set(d.id, structuredClone(d));
      return clone(d)!;
    },
    get: async (id) => clone(rows.get(id)),
    byCredential: async (h) => clone([...rows.values()].find((x) => x.credentialHash === h)),
    byPairing: async (h) => clone([...rows.values()].find((x) => x.pairingHash === h)),
    listForDevice: async (deviceId) =>
      [...rows.values()]
        .filter((x) => x.deviceId === deviceId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((x) => clone(x)!),
    list: async (q) =>
      [...rows.values()]
        .filter((x) => !q.storeCode || x.storeCode === q.storeCode)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, Math.min(q.limit ?? 200, 1000))
        .map((x) => clone(x)!),
    async update(id, expectedVersion, next) {
      const cur = rows.get(id);
      if (!cur || cur.version !== expectedVersion) return null;
      if (next.credentialHash && [...rows.values()].some((x) => x.id !== id && x.credentialHash === next.credentialHash)) throw new Error("duplicate credential");
      rows.set(id, structuredClone(next));
      return clone(next);
    },
  };
}

export function resolveDisplays(env: Env = process.env): DisplayStore {
  const db = dbStores(env);
  if (db) return db.displays;
  if (mockDataAllowed(env)) return devSingleton("pos-displays", createMemoryDisplayStore);
  const fail = async (): Promise<never> => {
    throw new BackendUnavailableError("Customer screens");
  };
  return { create: fail, get: fail, byCredential: fail, byPairing: fail, listForDevice: fail, list: fail, update: fail };
}
