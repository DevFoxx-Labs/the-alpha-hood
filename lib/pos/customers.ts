import { hmac, safeEqualHex } from "@/lib/auth/secrets";
import { OtpError, type OtpStore, sendOtp, verifyOtp } from "@/lib/auth/otp";
import type { SmsAdapter } from "@/lib/notify/sms";
import type { ConsentLedger } from "@/lib/consent/ledger";
import { recordAccountConsent } from "@/lib/consent/service";
import type { CustomerStore } from "@/lib/customers/store";
import { normaliseIndianMobile } from "@/lib/validation";
import { PosAuthError, type PosContext } from "./auth";
import { GST_STATE_CODES } from "./sale-types";

/**
 * POS-M2a customers at the counter (POS-CUS-01/02/05/06, POS-NFR-04).
 *
 * - **Attach = the customer proves the number is theirs**: a code goes to their phone and they read it out. Without
 *   it a cashier could type any number and learn whose it is. The same code creates an account for a new number;
 *   the register first shows the Terms + Privacy notice, and the ledger records `terms_privacy` with
 *   `source: "pos"`, `method: "counter_otp"`. The cashier never ticks a consent for anyone.
 * - **Optional purposes** (marketing, Alpha Club) are never granted at the counter — only by the customer
 *   themselves later (account / e-receipt link).
 * - The counter sees only a first name and a masked number. The attachment is a signed token bound to this
 *   register, valid 30 minutes; the bill takes the customer from the token, never from a client-sent id.
 * - **B2B bill** (POS-CUS-05): the buyer's GSTIN (format + checksum), legal name and address. Over the counter
 *   the place of supply stays the store's state.
 */
export interface CustomerDeps {
  customers: CustomerStore;
  ledger: ConsentLedger;
  otp?: OtpStore;
  sms?: SmsAdapter;
}

export const ATTACH_TTL_MS = 30 * 60_000;
const OTP_PURPOSE = "pos-attach";

export interface CounterCustomer {
  firstName: string | null;
  maskedPhone: string;
  isNew: boolean;
}

/** `+919876543210` → `98XXXXXX10` (POS-BILL-03). */
export const maskMobile = (phone: string) => {
  const d = phone.replace(/\D/g, "").slice(-10);
  return d.length === 10 ? `${d.slice(0, 2)}XXXXXX${d.slice(-2)}` : "XXXXXXXXXX";
};
export const firstNameOf = (name: string | null | undefined) => (name ? name.trim().split(/\s+/)[0].slice(0, 30) || null : null);

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const unb64 = (s: string) => Buffer.from(s, "base64url").toString("utf8");

/** Signed, register-bound, short-lived: `<payload>.<hmac>`. No table; can't be moved to another register. */
export function attachToken(customerId: string, deviceId: string, now = new Date()): string {
  const payload = b64(JSON.stringify({ c: customerId, d: deviceId, e: now.getTime() + ATTACH_TTL_MS }));
  return `${payload}.${hmac("OTP_PEPPER", `pos-attach:${payload}`)}`;
}

export function readAttachToken(token: unknown, deviceId: string, now = new Date()): string | null {
  if (typeof token !== "string" || token.length > 400) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !safeEqualHex(hmac("OTP_PEPPER", `pos-attach:${payload}`), sig)) return null;
  try {
    const o = JSON.parse(unb64(payload)) as { c?: unknown; d?: unknown; e?: unknown };
    if (typeof o.c !== "string" || o.d !== deviceId || typeof o.e !== "number" || o.e < now.getTime()) return null;
    return o.c;
  } catch {
    return null;
  }
}

const otpError = (e: unknown): never => {
  if (e instanceof OtpError) throw new PosAuthError(e.code === "locked" || e.code === "limited" ? "locked" : e.code === "cooldown" ? "conflict" : "invalid_code", e.message, e.code === "cooldown" || e.code === "limited" ? 429 : e.code === "locked" ? 423 : 422);
  throw e;
};

/** Step 1: a code to the customer's own phone. Same answer whether or not the number has an account. */
export async function startAttach(deps: CustomerDeps, ctx: PosContext, input: { phone: unknown }, now = Date.now()) {
  void ctx;
  const phone = normaliseIndianMobile(input.phone);
  if (!phone) throw new PosAuthError("invalid_input", "Enter a valid 10-digit mobile number.", 422);
  try {
    const sent = await sendOtp(phone, { store: deps.otp, sms: deps.sms, now, purpose: OTP_PURPOSE });
    return { challengeId: sent.challengeId, expiresInSeconds: sent.expiresInSeconds, maskedPhone: maskMobile(phone), ...(sent.demoCode ? { demoCode: sent.demoCode } : {}) };
  } catch (e) {
    return otpError(e);
  }
}

/**
 * Step 2: the customer reads out the code. A new number gets an account here, with the Terms + Privacy consent
 * recorded (`source: "pos"`). `name` is only used for a new account without a name.
 */
export async function verifyAttach(deps: CustomerDeps, ctx: PosContext, input: { challengeId: unknown; code: unknown; name?: unknown }, meta: { ip: string; userAgent: string }, now = new Date()): Promise<{ token: string; customer: CounterCustomer }> {
  if (typeof input.challengeId !== "string" || input.challengeId.length > 64 || typeof input.code !== "string") throw new PosAuthError("invalid_code", "That code is incorrect or has expired.", 422);
  let phone: string;
  try {
    phone = await verifyOtp(input.challengeId, input.code, { store: deps.otp, now: now.getTime(), purpose: OTP_PURPOSE });
  } catch (e) {
    return otpError(e);
  }
  const { customer, created } = await deps.customers.findOrCreateByPhone(phone, now);
  if (created) {
    await recordAccountConsent(deps.ledger, { userId: customer.id, visitorId: null, ctx: { ip: meta.ip, userAgent: meta.userAgent, source: "pos" }, method: "counter_otp", now });
  }
  const name = typeof input.name === "string" ? input.name.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) : "";
  let current = customer.name;
  if (created && !customer.name && name.length >= 2) {
    await deps.customers.setName(customer.id, name);
    current = name;
  }
  return { token: attachToken(customer.id, ctx.device.id, now), customer: { firstName: firstNameOf(current), maskedPhone: maskMobile(phone), isNew: created } };
}

/** The customer of an attach token on THIS register (or null: expired, another register, tampered, erased). */
export async function attachedCustomer(deps: Pick<CustomerDeps, "customers">, deviceId: string, token: unknown, now = new Date()) {
  const id = readAttachToken(token, deviceId, now);
  if (!id) return null;
  const c = await deps.customers.get(id);
  if (!c || !c.phone || c.phone.startsWith("erased:") || c.phone.startsWith("none:")) return null;
  return { id: c.id, firstName: firstNameOf(c.name), maskedPhone: maskMobile(c.phone) };
}

// ── B2B buyer (POS-CUS-05) ────────────────────────────────────────────────────────────────────────

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** The GSTIN check character (15th) per the GSTN algorithm. */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GSTIN_CHARS.indexOf(first14[i]);
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

export const validGstin = (g: string) => GSTIN_RE.test(g) && gstinCheckChar(g.slice(0, 14)) === g[14];
export const stateOfGstin = (g: string) => Object.entries(GST_STATE_CODES).find(([, codes]) => codes.includes(g.slice(0, 2)))?.[0] ?? null;

export interface B2bBuyer {
  gstin: string;
  legalName: string;
  address: string;
  state: string;
}

export function parseBuyer(raw: unknown): B2bBuyer | null {
  if (raw === undefined || raw === null) return null;
  const o = (typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const s = (k: string, max: number) => (typeof o[k] === "string" ? (o[k] as string).replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
  const gstin = s("gstin", 15).toUpperCase();
  if (!validGstin(gstin)) throw new PosAuthError("invalid_input", "That GSTIN isn't valid — check the 15 characters.", 422);
  const state = stateOfGstin(gstin);
  if (!state) throw new PosAuthError("invalid_input", "That GSTIN's state code isn't known.", 422);
  const legalName = s("legalName", 150);
  const address = s("address", 300);
  if (legalName.length < 2) throw new PosAuthError("invalid_input", "The buyer's legal name (as on the GST certificate).", 422);
  if (address.length < 5) throw new PosAuthError("invalid_input", "The buyer's address.", 422);
  return { gstin, legalName, address, state };
}
