import type { StoreAssignment } from "./permissions";

/**
 * POS sign-in model (POS.md POS-DEV-07, POS-AUTH-01…05). Pure types + PIN policy.
 *
 * Two factors: **something the store has** (an enrolled register's device credential, an httpOnly cookie) +
 * **something the person knows** (a 6-digit PIN). A PIN alone never works on a non-enrolled device, and a device
 * only signs in people assigned to its store.
 *
 * - Registers are enrolled from Admin with a one-time pairing code (10 min, hashed). Revoking a register ends every
 *   session on it.
 * - POS staff are separate from admin accounts. An admin creates them with store assignments and gets a one-time
 *   setup code (24 h) for the person to set their own PIN on a register — the admin never sees the PIN.
 * - PIN: scrypt-hashed; no repeated / sequential / common patterns; 5 wrong tries lock it (an admin or store lead
 *   unlocks); it must be changed every 90 days.
 * - Disabling a person or changing their stores bumps their version: every POS request re-checks it, so their
 *   sessions end at once (POS-AUTH-05).
 */
export const POS_PIN_MAX_ATTEMPTS = 5;
export const POS_PIN_MAX_AGE_DAYS = 90;
export const POS_PAIRING_TTL_MS = 10 * 60_000;
export const POS_SETUP_TTL_MS = 24 * 3600_000;
export const POS_SESSION_IDLE_MS = 15 * 60_000;
export const POS_SESSION_MAX_MS = 12 * 3600_000;
/** The register locks its screen after this long without input (the session stays; the next person signs in). */
export const POS_SCREEN_LOCK_MS = 2 * 60_000;

export type PosStaffStatus = "active" | "disabled";

export interface PosStaff {
  id: string;
  name: string;
  status: PosStaffStatus;
  assignments: StoreAssignment[];
  /** scrypt hash of the PIN; null until the person sets it with the setup code. */
  pinHash: string | null;
  pinSetAt: string | null;
  failedPins: number;
  lockedAt: string | null;
  /** SHA-256 of the one-time setup code; cleared once used. */
  setupHash: string | null;
  setupExpiresAt: string | null;
  setupAttempts: number;
  /** Bumped on disable / store change / PIN reset — sessions carrying an older version are refused. */
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type PosDeviceStatus = "pending" | "active" | "revoked";

export interface PosDevice {
  id: string;
  storeCode: string;
  name: string;
  status: PosDeviceStatus;
  /** SHA-256 of the long-lived device credential (the register's cookie). */
  credentialHash: string | null;
  pairingHash: string | null;
  pairingExpiresAt: string | null;
  pairingAttempts: number;
  createdAt: string;
  enrolledAt: string | null;
  lastSeenAt: string | null;
}

export interface PosSession {
  /** SHA-256 of the session token (the token itself is only in the register's cookie). */
  tokenHash: string;
  deviceId: string;
  staffId: string;
  storeCode: string;
  staffVersion: number;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
}

export const POS_PIN_RE = /^\d{6}$/;

/** A PIN people can't guess from the register: no 111111, 123456, 654321, 121212, 112233, dates like 199001… */
export function pinProblem(pin: unknown): string | null {
  if (typeof pin !== "string" || !POS_PIN_RE.test(pin)) return "The PIN is 6 digits.";
  const d = [...pin].map(Number);
  if (new Set(d).size <= 2) return "Too easy to guess — use more different digits.";
  const step = d[1] - d[0];
  if ((step === 1 || step === -1) && d.every((x, i) => i === 0 || x - d[i - 1] === step)) return "No counting sequences like 123456.";
  if (pin.slice(0, 3) === pin.slice(3) || pin.slice(0, 2).repeat(3) === pin) return "No repeating patterns.";
  if (/^(19|20)\d{2}(0[1-9]|1[0-2])$/.test(pin) || /^(0[1-9]|[12]\d|3[01])(0[1-9]|1[0-2])(19|20)$/.test(pin)) return "Don't use a date.";
  return null;
}

export const pinExpired = (s: Pick<PosStaff, "pinSetAt">, now: Date) => !s.pinSetAt || now.getTime() - Date.parse(s.pinSetAt) > POS_PIN_MAX_AGE_DAYS * 86_400_000;

/** What a register may show about a person (no hashes, no other stores' data). */
export interface PosStaffCard {
  id: string;
  name: string;
  role: StoreAssignment["role"];
  needsPin: boolean;
  locked: boolean;
}
