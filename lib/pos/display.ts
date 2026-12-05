import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { getPreferences, setPreferences } from "@/lib/account/service";
import type { ConsentLedger } from "@/lib/consent/ledger";
import type { CustomerStore } from "@/lib/customers/store";
import { joinClub } from "@/lib/loyalty/service";
import type { LoyaltyStore } from "@/lib/loyalty/store";
import { assertPosEnabled, type PosAuthDeps, PosAuthError, type PosContext, sha256 } from "./auth";
import { attachedCustomer } from "./customers";
import type { ConsentAsk, DisplayStore, PosDisplay } from "./display-store";
import { DISPLAY_CONSENT_PURPOSES, type DisplayConsentPurpose, type DisplayConsentView, type DisplayState, parseDisplayState } from "./display-types";

/**
 * POS-M7a — a tablet as the customer screen (POS-DEV-05) and consent on it (POS-CUS-03, POS-NFR-04).
 *
 * - **Pairing:** a store lead at a register asks for a pairing code (8 digits, 10 min, single use, max 2 screens per
 *   register). The tablet opens `/pos/display`, types it and gets its own credential cookie (`ah_pos_disp`). That
 *   credential can ONLY read this register's screen and answer a consent question shown on it — it can't sell,
 *   look anything up or see a phone number. Unpair at the register (or revoke the register) and it stops at once.
 * - **What it shows:** the register publishes the same four shapes as the same-PC monitor (bag, UPI QR, done, idle),
 *   checked by `parseDisplayState`. The tablet polls `feed` ("anything newer than version N?").
 * - **Consent:** with a customer attached (OTP-verified, the register's attach token), the cashier taps "Ask on the
 *   customer screen". The tablet shows the customer's first name and each optional purpose with its current state —
 *   nothing pre-ticked by us. Only the tablet's answer is recorded: ledger rows `source: "pos"`,
 *   `method: "customer_display"`, with the tablet's IP and browser. The cashier sees "saved", not the choices.
 *   Alpha Club can be joined here, never left (leaving forfeits coins — that's done in the account).
 */
export const DISPLAY_PAIRING_TTL_MS = 10 * 60_000;
export const DISPLAY_ASK_TTL_MS = 3 * 60_000;
export const MAX_DISPLAYS_PER_REGISTER = 2;
export const DISPLAY_ID_RE = /^pds_[a-f0-9]{20}$/;
const ASK_ID_RE = /^pca_[a-f0-9]{20}$/;
const SEEN_EVERY_MS = 60_000;

export interface DisplayDeps {
  displays: DisplayStore;
  pos: PosAuthDeps;
  customers: Pick<CustomerStore, "get">;
  ledger: ConsentLedger;
  loyalty: LoyaltyStore;
}

const ID = (p: string) => `${p}_${randomBytes(10).toString("hex")}`;
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const cleanName = (v: unknown) => {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim() : "";
  return s.length >= 2 && s.length <= 40 ? s : null;
};

/** What the register sees about a screen (never a hash, never the consent's customer). */
export const displayView = (d: PosDisplay) => ({ id: d.id, name: d.name, status: d.status, pairedAt: d.pairedAt, lastSeenAt: d.lastSeenAt, pairingExpiresAt: d.status === "pending" ? d.pairingExpiresAt : null });

/** Retry a conditional write on a fresh read (two publishes / an answer and a publish can race). */
async function change(deps: DisplayDeps, id: string, fn: (cur: PosDisplay) => PosDisplay | null): Promise<PosDisplay | null> {
  for (let i = 0; i < 8; i++) {
    const cur = await deps.displays.get(id);
    if (!cur) return null;
    const next = fn(cur);
    if (!next) return null;
    const saved = await deps.displays.update(id, cur.version, { ...next, version: cur.version + 1 });
    if (saved) return saved;
  }
  throw new PosAuthError("conflict", "The customer screen is busy. Try again.", 409);
}

const live = (d: PosDisplay) => d.status === "active";

// ── Pairing ───────────────────────────────────────────────────────────────────────────────────────

export async function listDisplays(deps: DisplayDeps, ctx: PosContext) {
  return (await deps.displays.listForDevice(ctx.device.id)).filter((d) => d.status !== "revoked").map(displayView);
}

/** A store lead asks for a pairing code for a new tablet; the code is returned ONCE (only its hash is kept). */
export async function pairDisplay(deps: DisplayDeps, ctx: PosContext, input: { name: unknown }, now = new Date()) {
  const name = cleanName(input.name) ?? "Customer screen";
  const mine = (await deps.displays.listForDevice(ctx.device.id)).filter((d) => d.status === "active" || (d.status === "pending" && d.pairingExpiresAt && Date.parse(d.pairingExpiresAt) >= now.getTime()));
  if (mine.length >= MAX_DISPLAYS_PER_REGISTER) throw new PosAuthError("conflict", `A register can have ${MAX_DISPLAYS_PER_REGISTER} customer screens. Unpair one first.`, 409);
  const code = String(randomInt(0, 100_000_000)).padStart(8, "0");
  const at = now.toISOString();
  const d: PosDisplay = { id: ID("pds"), deviceId: ctx.device.id, storeCode: ctx.storeCode, name, status: "pending", credentialHash: null, pairingHash: sha256(code), pairingExpiresAt: new Date(now.getTime() + DISPLAY_PAIRING_TTL_MS).toISOString(), pairingAttempts: 0, state: { kind: "idle" }, stateVersion: 1, consent: null, version: 1, createdAt: at, pairedAt: null, lastSeenAt: null };
  return { display: displayView(await deps.displays.create(d)), pairingCode: code };
}

/** The register this screen follows must still be an active register of a selling store. */
async function registerOk(deps: DisplayDeps, d: PosDisplay) {
  const reg = await deps.pos.store.getDevice(d.deviceId);
  return !!reg && reg.status === "active" && reg.storeCode === d.storeCode;
}

/** The tablet types the code (route throttles per IP) → its own credential. Single use, 10 minutes. */
export async function enrolDisplay(deps: DisplayDeps, input: { code: unknown }, now = new Date()): Promise<{ display: PosDisplay; credential: string }> {
  assertPosEnabled();
  const code = typeof input.code === "string" ? input.code.replace(/\D/g, "") : "";
  const d = /^\d{8}$/.test(code) ? await deps.displays.byPairing(sha256(code)) : null;
  if (!d || d.status !== "pending" || !d.pairingExpiresAt || Date.parse(d.pairingExpiresAt) < now.getTime() || !(await registerOk(deps, d))) {
    throw new PosAuthError("invalid_code", "That code isn't valid. Ask the store lead for a new one at the register.", 422);
  }
  const credential = randomBytes(32).toString("base64url");
  const at = now.toISOString();
  const saved = await deps.displays.update(d.id, d.version, { ...d, status: "active", credentialHash: sha256(credential), pairingHash: null, pairingExpiresAt: null, pairedAt: at, lastSeenAt: at, version: d.version + 1 });
  if (!saved) throw new PosAuthError("invalid_code", "That code was just used. Ask for a new one.", 422);
  return { display: saved, credential };
}

/** The tablet's screen from its cookie: active, and its register still active. */
export async function displayFromCredential(deps: DisplayDeps, credential: string | null): Promise<PosDisplay> {
  assertPosEnabled();
  if (!credential || credential.length > 100) throw new PosAuthError("not_enrolled", "This screen isn't paired.", 401);
  const d = await deps.displays.byCredential(sha256(credential));
  if (!d || !live(d) || !d.credentialHash || !sameHash(d.credentialHash, sha256(credential)) || !(await registerOk(deps, d))) throw new PosAuthError("not_enrolled", "This screen isn't paired.", 401);
  return d;
}

/** Unpair (lost tablet, new tablet): only a screen of THIS register. */
export async function revokeDisplay(deps: DisplayDeps, ctx: PosContext, id: unknown) {
  const d = typeof id === "string" && DISPLAY_ID_RE.test(id) ? await deps.displays.get(id) : null;
  if (!d || d.deviceId !== ctx.device.id) throw new PosAuthError("invalid_input", "Customer screen not found.", 404);
  const saved = await change(deps, d.id, (cur) => ({ ...cur, status: "revoked", credentialHash: null, pairingHash: null, pairingExpiresAt: null, consent: cur.consent && cur.consent.status === "pending" ? { ...cur.consent, status: "cancelled" } : cur.consent }));
  return saved ? displayView(saved) : null;
}

// ── What the screen shows ─────────────────────────────────────────────────────────────────────────

/** The register sends what the customer should see; stored on each paired tablet of this register. */
export async function publishDisplay(deps: DisplayDeps, ctx: PosContext, raw: unknown) {
  const state = parseDisplayState(raw);
  if (!state) throw new PosAuthError("invalid_input", "Unknown screen content.", 422);
  const targets = (await deps.displays.listForDevice(ctx.device.id)).filter(live);
  for (const t of targets) await change(deps, t.id, (cur) => (live(cur) ? { ...cur, state, stateVersion: cur.stateVersion + 1 } : null));
  return { screens: targets.length };
}

const consentView = (a: ConsentAsk): DisplayConsentView => ({ id: a.id, firstName: a.firstName, purposes: a.purposes, expiresAt: a.expiresAt });
const askOpen = (a: ConsentAsk | null, now: Date): a is ConsentAsk => !!a && a.status === "pending" && Date.parse(a.expiresAt) >= now.getTime();

/** The tablet polls: the state when it changed since `since`, and an open consent question. */
export async function displayFeed(deps: DisplayDeps, d: PosDisplay, since: unknown, now = new Date()): Promise<{ stateVersion: number; state?: DisplayState; consent: DisplayConsentView | null; name: string }> {
  if (!d.lastSeenAt || now.getTime() - Date.parse(d.lastSeenAt) > SEEN_EVERY_MS) {
    await deps.displays.update(d.id, d.version, { ...d, lastSeenAt: now.toISOString(), version: d.version + 1 }).catch(() => null);
  }
  const v = typeof since === "string" && /^\d{1,12}$/.test(since) ? Number(since) : -1;
  return { stateVersion: d.stateVersion, ...(v !== d.stateVersion ? { state: d.state } : {}), consent: askOpen(d.consent, now) ? consentView(d.consent) : null, name: d.name };
}

// ── Consent on the screen ─────────────────────────────────────────────────────────────────────────

async function currentChoices(deps: DisplayDeps, customerId: string) {
  const prefs = await getPreferences(customerId, deps.ledger);
  const member = !!(await deps.loyalty.getMember(customerId));
  return DISPLAY_CONSENT_PURPOSES.map((purpose) => ({ purpose, on: purpose === "alpha_club" ? member : prefs[purpose] }));
}

/** Cashier: "ask on the customer screen" for the customer attached to this register (from the attach token). */
export async function askConsent(deps: DisplayDeps, ctx: PosContext, input: { customer: unknown }, now = new Date()) {
  const c = await attachedCustomer({ customers: deps.customers as CustomerStore }, ctx.device.id, input.customer, now);
  if (!c) throw new PosAuthError("invalid_input", "Add the customer again (their code has expired).", 422);
  const targets = (await deps.displays.listForDevice(ctx.device.id)).filter(live);
  if (!targets.length) throw new PosAuthError("not_ready", "Pair a customer screen (tablet) with this register first.", 409);
  const ask: ConsentAsk = { id: ID("pca"), customerId: c.id, firstName: c.firstName, purposes: await currentChoices(deps, c.id), status: "pending", askedBy: ctx.staff.id, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + DISPLAY_ASK_TTL_MS).toISOString(), answeredAt: null };
  for (const t of targets) await change(deps, t.id, (cur) => (live(cur) ? { ...cur, consent: ask } : null));
  return { askId: ask.id, expiresAt: ask.expiresAt };
}

/** Register: has the customer answered? ("pending" | "answered" | "cancelled" | "expired"). Never the choices. */
export async function consentStatus(deps: DisplayDeps, ctx: PosContext, askId: unknown, now = new Date()) {
  if (typeof askId !== "string" || !ASK_ID_RE.test(askId)) throw new PosAuthError("invalid_input", "Unknown question.", 404);
  const all = (await deps.displays.listForDevice(ctx.device.id)).map((d) => d.consent).filter((a): a is ConsentAsk => !!a && a.id === askId);
  if (!all.length) throw new PosAuthError("invalid_input", "Unknown question.", 404);
  if (all.some((a) => a.status === "answered")) return { status: "answered" as const };
  if (all.every((a) => a.status === "cancelled")) return { status: "cancelled" as const };
  return { status: all.some((a) => askOpen(a, now)) ? ("pending" as const) : ("expired" as const) };
}

export async function cancelConsent(deps: DisplayDeps, ctx: PosContext, askId: unknown) {
  if (typeof askId !== "string" || !ASK_ID_RE.test(askId)) throw new PosAuthError("invalid_input", "Unknown question.", 404);
  for (const t of await deps.displays.listForDevice(ctx.device.id)) {
    if (t.consent?.id === askId && t.consent.status === "pending") await change(deps, t.id, (cur) => (cur.consent?.id === askId && cur.consent.status === "pending" ? { ...cur, consent: { ...cur.consent, status: "cancelled" } } : null));
  }
  return { status: "cancelled" as const };
}

/** Strict: an object of offered purposes → true / false. */
function parseChoices(raw: unknown, offered: DisplayConsentPurpose[]): Partial<Record<DisplayConsentPurpose, boolean>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new PosAuthError("invalid_input", "Choose yes or no.", 422);
  const out: Partial<Record<DisplayConsentPurpose, boolean>> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!offered.includes(k as DisplayConsentPurpose) || typeof v !== "boolean") throw new PosAuthError("invalid_input", "Choose yes or no.", 422);
    out[k as DisplayConsentPurpose] = v;
  }
  return out;
}

/**
 * The customer taps "Save" on the tablet. The question is claimed first (conditional write: one answer, even if
 * tapped twice or on two screens), then the ledger rows are written; if that fails the question is reopened.
 */
export async function answerConsent(deps: DisplayDeps, d: PosDisplay, input: { askId: unknown; choices: unknown }, meta: { ip: string; userAgent: string }, now = new Date()) {
  const ask = d.consent;
  if (!askOpen(ask, now) || input.askId !== ask.id) throw new PosAuthError("conflict", "This question has closed. Ask the cashier to show it again.", 409);
  const choices = parseChoices(input.choices, ask.purposes.map((p) => p.purpose));
  const at = now.toISOString();
  const claimed = await deps.displays.update(d.id, d.version, { ...d, consent: { ...ask, status: "answered", answeredAt: at }, version: d.version + 1 });
  if (!claimed) throw new PosAuthError("conflict", "This question has closed. Ask the cashier to show it again.", 409);
  // The other screen of this register (if any) closes the same question.
  for (const o of await deps.displays.listForDevice(d.deviceId)) {
    if (o.id !== d.id && o.consent?.id === ask.id && o.consent.status === "pending") await change(deps, o.id, (cur) => (cur.consent?.id === ask.id && cur.consent.status === "pending" ? { ...cur, consent: { ...cur.consent, status: "answered", answeredAt: at } } : null)).catch(() => null);
  }
  try {
    const customer = await deps.customers.get(ask.customerId);
    if (!customer || !customer.phone || customer.phone.startsWith("erased:")) throw new PosAuthError("invalid_input", "This customer can't be found any more.", 410);
    const ctx = { ip: meta.ip, userAgent: meta.userAgent, source: "pos" as const, method: "customer_display" as const };
    const { alpha_club: club, ...marketing } = choices;
    if (Object.keys(marketing).length) await setPreferences(ask.customerId, marketing, ctx, deps.ledger, now);
    // Join only — leaving the club forfeits coins and is done from the account, never on a shop-floor screen.
    if (club === true && !(await deps.loyalty.getMember(ask.customerId))) await joinClub(ask.customerId, true, ctx, deps.loyalty, deps.ledger, now);
  } catch (e) {
    await change(deps, d.id, (cur) => (cur.consent?.id === ask.id && cur.consent.status === "answered" ? { ...cur, consent: { ...cur.consent, status: "pending", answeredAt: null } } : null)).catch(() => null);
    throw e;
  }
  return { saved: true };
}
