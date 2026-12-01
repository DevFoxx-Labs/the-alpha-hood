import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { dummyHash, hashPassword, verifyPassword } from "@/lib/admin/crypto";
import type { LocationStore } from "@/lib/locations/store";
import { DEFAULT_WAREHOUSE_CODE } from "@/lib/locations/types";
import type { Env } from "@/lib/mock-guard";
import {
  pinExpired,
  pinProblem,
  POS_PAIRING_TTL_MS,
  POS_PIN_MAX_ATTEMPTS,
  POS_SESSION_IDLE_MS,
  POS_SESSION_MAX_MS,
  POS_SETUP_TTL_MS,
  type PosDevice,
  type PosSession,
  type PosStaff,
  type PosStaffCard,
} from "./auth-types";
import { canApprove, POS_ROLES, type PosPermission, posCan, type StoreAssignment } from "./permissions";
import type { PosStore } from "./store";

/**
 * POS-M1a: register enrolment, POS staff, PIN sign-in and the per-request guard. The one place with these rules
 * (admin routes and `/api/pos/*` both call it).
 */
export class PosAuthError extends Error {
  constructor(
    public readonly code: "pos_disabled" | "not_enrolled" | "invalid_code" | "invalid_pin" | "locked" | "pin_expired" | "no_session" | "forbidden" | "invalid_input" | "conflict" | "needs_approval" | "out_of_stock" | "not_ready",
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "PosAuthError";
  }
}

/** Kill switch (fail closed): the POS works only while POS_ENABLED is exactly "true". */
export const posEnabled = (env: Env = process.env) => env.POS_ENABLED === "true";
export function assertPosEnabled(env: Env = process.env) {
  if (!posEnabled(env)) throw new PosAuthError("pos_disabled", "The point of sale is switched off.", 503);
}

export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const token = () => randomBytes(32).toString("base64url");
/** 8 digits, from a CSPRNG (no ambiguous letters — typed on a tablet). */
const shortCode = () => String(randomInt(0, 100_000_000)).padStart(8, "0");
const ID = (p: string) => `${p}_${randomBytes(10).toString("hex")}`;
export const POS_STAFF_ID_RE = /^pst_[a-f0-9]{20}$/;
export const POS_DEVICE_ID_RE = /^pdv_[a-f0-9]{20}$/;
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export interface PosAuthDeps {
  store: PosStore;
  locations: Pick<LocationStore, "getByCode" | "list">;
}

const cleanName = (v: unknown, what: string) => {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (s.length < 2 || s.length > 40) throw new PosAuthError("invalid_input", `${what}: 2–40 characters.`, 422);
  return s;
};

/** Stores a register may sell for: real, not the online warehouse, not closed, selling in store. */
async function sellingStore(deps: PosAuthDeps, code: unknown) {
  const loc = typeof code === "string" ? await deps.locations.getByCode(code.trim().toUpperCase()) : null;
  if (!loc || loc.code === DEFAULT_WAREHOUSE_CODE || loc.type === "warehouse") throw new PosAuthError("invalid_input", "Choose a store.", 422);
  if (loc.status === "closed") throw new PosAuthError("invalid_input", `${loc.code} is closed.`, 422);
  if (!loc.capabilities.sellsInStore) throw new PosAuthError("invalid_input", `${loc.code} isn't set to sell at a counter (Stores & locations → What this location does).`, 422);
  return loc;
}

// ── Devices (POS-DEV-07) ──────────────────────────────────────────────────────────────────────────

/** Admin creates a register for a store; the pairing code is returned ONCE (only its hash is stored). */
export async function createDevice(deps: PosAuthDeps, input: { storeCode: unknown; name: unknown }, now = new Date()): Promise<{ device: PosDevice; pairingCode: string }> {
  const loc = await sellingStore(deps, input.storeCode);
  const name = cleanName(input.name, "Register name");
  const code = shortCode();
  const device: PosDevice = { id: ID("pdv"), storeCode: loc.code, name, status: "pending", credentialHash: null, pairingHash: sha256(code), pairingExpiresAt: new Date(now.getTime() + POS_PAIRING_TTL_MS).toISOString(), pairingAttempts: 0, createdAt: now.toISOString(), enrolledAt: null, lastSeenAt: null };
  return { device: await deps.store.createDevice(device), pairingCode: code };
}

/** A new pairing code for a pending or revoked register (re-enrol); ends its sessions. */
export async function newPairingCode(deps: PosAuthDeps, id: string, now = new Date()): Promise<{ device: PosDevice; pairingCode: string }> {
  const d = await deps.store.getDevice(id);
  if (!d) throw new PosAuthError("invalid_input", "Register not found.", 404);
  const code = shortCode();
  const next: PosDevice = { ...d, status: "pending", credentialHash: null, pairingHash: sha256(code), pairingExpiresAt: new Date(now.getTime() + POS_PAIRING_TTL_MS).toISOString(), pairingAttempts: 0 };
  const saved = await deps.store.updateDevice(id, { status: d.status, pairingHash: d.pairingHash }, next);
  if (!saved) throw new PosAuthError("conflict", "Someone else changed this register. Reload.", 409);
  await deps.store.deleteSessionsFor({ deviceId: id });
  return { device: saved, pairingCode: code };
}

/** Lost / stolen: the register stops working at once and every session on it ends. */
export async function revokeDevice(deps: PosAuthDeps, id: string): Promise<PosDevice> {
  const d = await deps.store.getDevice(id);
  if (!d) throw new PosAuthError("invalid_input", "Register not found.", 404);
  const saved = await deps.store.updateDevice(id, { status: d.status, pairingHash: d.pairingHash }, { ...d, status: "revoked", credentialHash: null, pairingHash: null, pairingExpiresAt: null });
  if (!saved) throw new PosAuthError("conflict", "Someone else changed this register. Reload.", 409);
  await deps.store.deleteSessionsFor({ deviceId: id });
  return saved;
}

/**
 * The register types the pairing code → gets a device credential (cookie). Single use, 10 minutes. Wrong codes are
 * throttled per IP by the route; a code is useless once used or expired.
 */
export async function enrolDevice(deps: PosAuthDeps, input: { code: unknown }, now = new Date()): Promise<{ device: PosDevice; credential: string }> {
  assertPosEnabled();
  const code = typeof input.code === "string" ? input.code.replace(/\D/g, "") : "";
  const d = /^\d{8}$/.test(code) ? await deps.store.deviceByPairing(sha256(code)) : null;
  if (!d || d.status !== "pending" || !d.pairingExpiresAt || Date.parse(d.pairingExpiresAt) < now.getTime()) throw new PosAuthError("invalid_code", "That code isn't valid. Ask for a new one in Admin → Registers.", 422);
  await sellingStore(deps, d.storeCode);
  const credential = token();
  const saved = await deps.store.updateDevice(d.id, { status: "pending", pairingHash: d.pairingHash }, { ...d, status: "active", credentialHash: sha256(credential), pairingHash: null, pairingExpiresAt: null, enrolledAt: now.toISOString(), lastSeenAt: now.toISOString() });
  if (!saved) throw new PosAuthError("invalid_code", "That code was just used. Ask for a new one.", 422);
  return { device: saved, credential };
}

/** The register's device from its credential cookie (active, store still selling). */
export async function deviceFromCredential(deps: PosAuthDeps, credential: string | null): Promise<PosDevice> {
  assertPosEnabled();
  if (!credential || credential.length > 100) throw new PosAuthError("not_enrolled", "This register isn't enrolled.", 401);
  const d = await deps.store.deviceByCredential(sha256(credential));
  if (!d || d.status !== "active" || !d.credentialHash || !sameHash(d.credentialHash, sha256(credential))) throw new PosAuthError("not_enrolled", "This register isn't enrolled.", 401);
  await sellingStore(deps, d.storeCode);
  return d;
}

// ── Staff (POS-AUTH-02/05) ────────────────────────────────────────────────────────────────────────

function parseAssignments(v: unknown): StoreAssignment[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > 20) throw new PosAuthError("invalid_input", "Assign 1–20 stores.", 422);
  const out = new Map<string, StoreAssignment>();
  for (const raw of v) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const storeCode = typeof o.storeCode === "string" ? o.storeCode.trim().toUpperCase() : "";
    const role = (POS_ROLES as readonly string[]).includes(o.role as string) ? (o.role as StoreAssignment["role"]) : null;
    if (!/^[A-Z]{2,4}-\d{2}$/.test(storeCode) || !role) throw new PosAuthError("invalid_input", "Each store needs a role.", 422);
    if (out.has(storeCode)) throw new PosAuthError("invalid_input", `${storeCode} is listed twice.`, 422);
    out.set(storeCode, { storeCode, role });
  }
  return [...out.values()];
}

async function checkStores(deps: PosAuthDeps, a: StoreAssignment[]) {
  for (const x of a) await sellingStore(deps, x.storeCode);
}

/** Admin creates a POS staff member; the setup code (24 h, single use) is returned ONCE. */
export async function createPosStaff(deps: PosAuthDeps, input: { name: unknown; assignments: unknown }, now = new Date()): Promise<{ staff: PosStaff; setupCode: string }> {
  const name = cleanName(input.name, "Name");
  const assignments = parseAssignments(input.assignments);
  await checkStores(deps, assignments);
  const code = shortCode();
  const at = now.toISOString();
  const staff: PosStaff = { id: ID("pst"), name, status: "active", assignments, pinHash: null, pinSetAt: null, failedPins: 0, lockedAt: null, setupHash: sha256(code), setupExpiresAt: new Date(now.getTime() + POS_SETUP_TTL_MS).toISOString(), setupAttempts: 0, version: 1, createdAt: at, updatedAt: at };
  return { staff: await deps.store.createStaff(staff), setupCode: code };
}

type StaffAction = { action: "disable" } | { action: "enable" } | { action: "unlock" } | { action: "reset_pin" } | { action: "assign"; assignments: unknown };

/** Every admin change bumps `version` → the person's sessions end (POS-AUTH-05). Returns a setup code for reset_pin. */
export async function changePosStaff(deps: PosAuthDeps, id: string, change: StaffAction, now = new Date()): Promise<{ staff: PosStaff; setupCode?: string }> {
  const cur = await deps.store.getStaff(id);
  if (!cur) throw new PosAuthError("invalid_input", "Staff member not found.", 404);
  const at = now.toISOString();
  let next: PosStaff = { ...cur, version: cur.version + 1, updatedAt: at };
  let setupCode: string | undefined;
  if (change.action === "disable") next.status = "disabled";
  else if (change.action === "enable") next.status = "active";
  else if (change.action === "unlock") next = { ...next, failedPins: 0, lockedAt: null };
  else if (change.action === "reset_pin") {
    setupCode = shortCode();
    next = { ...next, pinHash: null, pinSetAt: null, failedPins: 0, lockedAt: null, setupHash: sha256(setupCode), setupExpiresAt: new Date(now.getTime() + POS_SETUP_TTL_MS).toISOString(), setupAttempts: 0 };
  } else if (change.action === "assign") {
    next.assignments = parseAssignments(change.assignments);
    await checkStores(deps, next.assignments);
  } else throw new PosAuthError("invalid_input", "Unknown action.", 422);
  const saved = await deps.store.updateStaff(id, cur, next);
  if (!saved) throw new PosAuthError("conflict", "Someone else changed this person. Reload.", 409);
  await deps.store.deleteSessionsFor({ staffId: id });
  return { staff: saved, setupCode };
}

/** What a register shows: people assigned to its store (active), first names, no hashes. */
export async function staffForDevice(deps: PosAuthDeps, device: PosDevice): Promise<PosStaffCard[]> {
  return (await deps.store.listStaff())
    .filter((s) => s.status === "active" && s.assignments.some((a) => a.storeCode === device.storeCode))
    .map((s) => ({ id: s.id, name: s.name, role: s.assignments.find((a) => a.storeCode === device.storeCode)!.role, needsPin: !s.pinHash, locked: !!s.lockedAt }));
}

async function staffAt(deps: PosAuthDeps, device: PosDevice, staffId: unknown): Promise<PosStaff> {
  const s = typeof staffId === "string" && POS_STAFF_ID_RE.test(staffId) ? await deps.store.getStaff(staffId) : null;
  // Same error for "unknown", "disabled" and "not at this store" (no probing of other stores' staff).
  if (!s || s.status !== "active" || !s.assignments.some((a) => a.storeCode === device.storeCode)) throw new PosAuthError("invalid_pin", "Wrong name or PIN.", 401);
  return s;
}

/** The person sets their own PIN with the setup code — on an enrolled register of their store. */
export async function setPin(deps: PosAuthDeps, device: PosDevice, input: { staffId: unknown; setupCode: unknown; pin: unknown }, now = new Date()): Promise<void> {
  const s = await staffAt(deps, device, input.staffId);
  const code = typeof input.setupCode === "string" ? input.setupCode.replace(/\D/g, "") : "";
  const ok = !!s.setupHash && !!s.setupExpiresAt && Date.parse(s.setupExpiresAt) >= now.getTime() && s.setupAttempts < POS_PIN_MAX_ATTEMPTS && /^\d{8}$/.test(code) && sameHash(s.setupHash, sha256(code));
  if (!ok) {
    // Count every wrong code, also in parallel (retry the conditional write on a fresh read).
    for (let cur: PosStaff | null = s, i = 0; cur?.setupHash && i < 20; i++) {
      const tries = cur.setupAttempts + 1;
      const saved = await deps.store.updateStaff(cur.id, cur, { ...cur, setupAttempts: tries, ...(tries >= POS_PIN_MAX_ATTEMPTS ? { setupHash: null, setupExpiresAt: null } : {}), updatedAt: new Date(now.getTime() + i + 1).toISOString() });
      if (saved) break;
      cur = await deps.store.getStaff(s.id);
    }
    throw new PosAuthError("invalid_code", "That setup code isn't valid. Ask the store lead or admin for a new one.", 422);
  }
  const problem = pinProblem(input.pin);
  if (problem) throw new PosAuthError("invalid_input", problem, 422);
  const at = now.toISOString();
  const saved = await deps.store.updateStaff(s.id, s, { ...s, pinHash: await hashPassword(input.pin as string), pinSetAt: at, failedPins: 0, lockedAt: null, setupHash: null, setupExpiresAt: null, setupAttempts: 0, version: s.version + 1, updatedAt: at });
  if (!saved) throw new PosAuthError("conflict", "Try again.", 409);
  await deps.store.deleteSessionsFor({ staffId: s.id });
}

// ── Sessions (POS-AUTH-01/03) ─────────────────────────────────────────────────────────────────────

/**
 * The ONE PIN check (sign-in and second-person approvals): person at this register's store, not locked, PIN set,
 * correct; every wrong PIN counts (also in parallel) and 5 lock it; same error + work for unknown people.
 */
async function checkPin(deps: PosAuthDeps, device: PosDevice, staffId: unknown, pin: unknown, now: Date): Promise<PosStaff> {
  const s = await staffAt(deps, device, staffId).catch(async (e) => {
    await verifyPassword(String(pin ?? ""), await dummyHash()); // same work either way (timing)
    throw e;
  });
  if (s.lockedAt) throw new PosAuthError("locked", "This PIN is locked after too many tries. Ask the store lead to unlock it.", 423);
  if (!s.pinHash) throw new PosAuthError("invalid_pin", "Set your PIN first with your setup code.", 401);
  const good = typeof pin === "string" && /^\d{6}$/.test(pin) && (await verifyPassword(pin, s.pinHash));
  if (!good) {
    // Every wrong PIN must count, even when guesses arrive in parallel: retry the conditional write on a fresh read.
    let failed = s.failedPins + 1;
    for (let cur: PosStaff | null = s, i = 0; cur && i < 20; i++) {
      failed = cur.failedPins + 1;
      const saved = await deps.store.updateStaff(cur.id, cur, { ...cur, failedPins: failed, lockedAt: cur.lockedAt ?? (failed >= POS_PIN_MAX_ATTEMPTS ? now.toISOString() : null), updatedAt: new Date(now.getTime() + i + 1).toISOString() });
      if (saved) break;
      cur = await deps.store.getStaff(s.id);
    }
    if (failed >= POS_PIN_MAX_ATTEMPTS) await deps.store.deleteSessionsFor({ staffId: s.id });
    throw new PosAuthError(failed >= POS_PIN_MAX_ATTEMPTS ? "locked" : "invalid_pin", failed >= POS_PIN_MAX_ATTEMPTS ? "Too many wrong tries — this PIN is locked. Ask the store lead to unlock it." : "Wrong name or PIN.", failed >= POS_PIN_MAX_ATTEMPTS ? 423 : 401);
  }
  if (pinExpired(s, now)) throw new PosAuthError("pin_expired", "Your PIN is older than 90 days. Ask for a setup code to choose a new one.", 401);
  if (s.failedPins) {
    const reset = await deps.store.updateStaff(s.id, s, { ...s, failedPins: 0, updatedAt: now.toISOString() });
    if (reset) return reset;
  }
  return s;
}

export async function signIn(deps: PosAuthDeps, device: PosDevice, input: { staffId: unknown; pin: unknown }, now = new Date()): Promise<{ token: string; staff: PosStaff }> {
  const current = await checkPin(deps, device, input.staffId, input.pin, now);
  const t = token();
  const at = now.toISOString();
  await deps.store.createSession({ tokenHash: sha256(t), deviceId: device.id, staffId: current.id, storeCode: device.storeCode, staffVersion: current.version, createdAt: at, lastSeenAt: at, expiresAt: new Date(now.getTime() + POS_SESSION_MAX_MS).toISOString() });
  return { token: t, staff: current };
}

/**
 * POS.md §1 second-person approval on the same screen: a store lead at THIS store types their PIN. Never the person
 * asking (no self-approval). Wrong PINs count towards the approver's lock like a sign-in. Returns the approver.
 */
export async function approve(deps: PosAuthDeps, device: PosDevice, requesterId: string, input: { approverId: unknown; pin: unknown }, now = new Date()): Promise<PosStaff> {
  if (input.approverId === requesterId) throw new PosAuthError("forbidden", "Someone else has to approve this.", 403);
  const approver = await checkPin(deps, device, input.approverId, input.pin, now);
  if (!canApprove({ id: approver.id, assignments: approver.assignments }, requesterId, device.storeCode)) throw new PosAuthError("forbidden", "Only a store lead of this store can approve.", 403);
  return approver;
}

export interface PosContext {
  device: PosDevice;
  staff: PosStaff;
  session: PosSession;
  storeCode: string;
}

/**
 * The guard for every `/api/pos/*` call after sign-in: enrolled device + live session on THAT device + the person
 * still active, still assigned to this store, same version (disable / store change / PIN reset end it), idle ≤ 15 min,
 * ≤ 12 h — and the permission at this store.
 */
export async function posContext(deps: PosAuthDeps, credential: string | null, sessionToken: string | null, permission: PosPermission, now = new Date()): Promise<PosContext> {
  const device = await deviceFromCredential(deps, credential);
  if (!sessionToken || sessionToken.length > 100) throw new PosAuthError("no_session", "Sign in with your PIN.", 401);
  const h = sha256(sessionToken);
  const session = await deps.store.getSession(h);
  const t = now.getTime();
  if (!session || session.deviceId !== device.id || Date.parse(session.expiresAt) < t || t - Date.parse(session.lastSeenAt) > POS_SESSION_IDLE_MS) {
    if (session) await deps.store.deleteSession(h);
    throw new PosAuthError("no_session", "Sign in with your PIN.", 401);
  }
  const staff = await deps.store.getStaff(session.staffId);
  if (!staff || staff.status !== "active" || staff.version !== session.staffVersion || !staff.assignments.some((a) => a.storeCode === device.storeCode)) {
    await deps.store.deleteSession(h);
    throw new PosAuthError("no_session", "Sign in with your PIN.", 401);
  }
  if (!posCan(staff.assignments, device.storeCode, permission)) throw new PosAuthError("forbidden", "Your role can't do this.", 403);
  await deps.store.touchSession(h, now.toISOString());
  return { device, staff, session, storeCode: device.storeCode };
}

export async function signOut(deps: PosAuthDeps, sessionToken: string | null) {
  if (sessionToken && sessionToken.length <= 100) await deps.store.deleteSession(sha256(sessionToken));
}
