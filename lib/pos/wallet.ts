import { hmac, safeEqualHex } from "@/lib/auth/secrets";
import { OtpError, type OtpStore, sendOtp, verifyOtp } from "@/lib/auth/otp";
import type { CustomerStore } from "@/lib/customers/store";
import { type GiftCardStore, giftHash } from "@/lib/giftcards/store";
import { CLUB, coinsFor, tierFor } from "@/lib/loyalty/config";
import { sumCoins } from "@/lib/loyalty/service";
import type { LoyaltyStore } from "@/lib/loyalty/store";
import type { SmsAdapter } from "@/lib/notify/sms";
import { TENDER_RULES } from "@/lib/wallet/tenders";
import type { StoreCreditLedger } from "@/lib/wallet/store-credit";
import { PosAuthError, type PosContext } from "./auth";
import { maskMobile, readAttachToken } from "./customers";
import type { PosSale, SaleCustomer, Tender } from "./sale-types";
import { exchangeOwner } from "./return-types";
import type { PosReturnStore } from "./return-store";

/**
 * POS-M2c wallet at the counter (POS-PAY-05, POS-CUS-04, LOY-01). Hood Coins, store credit and gift cards are paid
 * from the SAME ledgers as online, as payment instruments (not discounts: GST stays on the full bill).
 *
 * - **Spending coins or store credit needs a fresh code to the customer's phone, for THIS bill**: the spend token is
 *   bound to the register, the customer and the sale key, and lives 10 minutes. Being attached (M2a) isn't enough —
 *   otherwise a cashier could spend the balance on the next bill too.
 * - **Gift cards are bearer cards**: the 16-character code is the proof; wrong codes are rate-limited per register and
 *   all failures give the same message (no code guessing).
 * - Debits happen just before the bill's transaction with unique references, and are put back if the bill isn't made
 *   (or a parallel retry made it). A void returns each amount to where it came from; an expired gift card → credit.
 * - Members earn coins on what they paid (not on coins), pending until the return window ends; a void takes them back.
 */
export interface WalletDeps {
  customers: CustomerStore;
  loyalty: LoyaltyStore;
  credit: StoreCreditLedger;
  giftCards: GiftCardStore;
  otp?: OtpStore;
  sms?: SmsAdapter;
  /** POS-M3b: exchange credit is looked up on its credit note. */
  returns?: PosReturnStore;
}

const SPEND_TTL_MS = 10 * 60_000;
const OTP_PURPOSE = "pos-spend";
const DAY = 86_400_000;
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

export function spendToken(customerId: string, deviceId: string, saleKey: string, now = new Date()): string {
  const payload = b64(JSON.stringify({ c: customerId, d: deviceId, k: saleKey, e: now.getTime() + SPEND_TTL_MS }));
  return `${payload}.${hmac("OTP_PEPPER", `pos-spend:${payload}`)}`;
}

export function readSpendToken(token: unknown, deviceId: string, saleKey: string, now = new Date()): string | null {
  if (typeof token !== "string" || token.length > 500) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !safeEqualHex(hmac("OTP_PEPPER", `pos-spend:${payload}`), sig)) return null;
  try {
    const o = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof o.c !== "string" || o.d !== deviceId || o.k !== saleKey || typeof o.e !== "number" || o.e < now.getTime()) return null;
    return o.c;
  } catch {
    return null;
  }
}

const otpError = (e: unknown): never => {
  if (e instanceof OtpError) throw new PosAuthError(e.code === "locked" || e.code === "limited" ? "locked" : e.code === "cooldown" ? "conflict" : "invalid_code", e.message, e.code === "cooldown" || e.code === "limited" ? 429 : e.code === "locked" ? 423 : 422);
  throw e;
};

async function attachedPhone(deps: WalletDeps, ctx: PosContext, attach: unknown, now: Date) {
  const id = readAttachToken(attach, ctx.device.id, now);
  const c = id ? await deps.customers.get(id) : null;
  if (!c || !c.phone || !c.phone.startsWith("+91")) throw new PosAuthError("invalid_input", "Add the customer first (their code).", 422);
  return { id: c.id, phone: c.phone };
}

/** What the attached customer can use (shown on the register): coins available / max for this bill, store credit. */
export async function walletFor(deps: WalletDeps, customerId: string, goodsTotal: number, now = new Date()) {
  const member = await deps.loyalty.getMember(customerId);
  const coinsAvailable = member ? sumCoins(await deps.loyalty.coins(customerId), now).available : 0;
  const coinsMax = Math.min(coinsAvailable, Math.floor((goodsTotal * TENDER_RULES.coinMaxPercent) / 100 / 100));
  return { member: Boolean(member), coinsAvailable, coinsMax, storeCredit: Math.max(0, await deps.credit.balance(customerId)) };
}

/** Step 1: a code to the customer's phone to approve spending on this bill. */
export async function startSpend(deps: WalletDeps, ctx: PosContext, input: { customer: unknown }, now = Date.now()) {
  const c = await attachedPhone(deps, ctx, input.customer, new Date(now));
  try {
    const sent = await sendOtp(c.phone, { store: deps.otp, sms: deps.sms, now, purpose: OTP_PURPOSE });
    return { challengeId: sent.challengeId, maskedPhone: maskMobile(c.phone), ...(sent.demoCode ? { demoCode: sent.demoCode } : {}) };
  } catch (e) {
    return otpError(e);
  }
}

/** Step 2: the customer reads out the code → a spend token for THIS register, customer and bill (sale key). */
export async function verifySpend(deps: WalletDeps, ctx: PosContext, input: { customer: unknown; challengeId: unknown; code: unknown; key: unknown }, now = new Date()) {
  const c = await attachedPhone(deps, ctx, input.customer, now);
  if (typeof input.key !== "string" || !/^[A-Za-z0-9-]{16,64}$/.test(input.key)) throw new PosAuthError("invalid_input", "Missing sale key. Reload the register.", 422);
  if (typeof input.challengeId !== "string" || input.challengeId.length > 64 || typeof input.code !== "string") throw new PosAuthError("invalid_code", "That code is incorrect or has expired.", 422);
  let phone: string;
  try {
    phone = await verifyOtp(input.challengeId, input.code, { store: deps.otp, now: now.getTime(), purpose: OTP_PURPOSE });
  } catch (e) {
    return otpError(e);
  }
  if (phone !== c.phone) throw new PosAuthError("invalid_code", "That code is incorrect or has expired.", 422);
  return { spendToken: spendToken(c.id, ctx.device.id, input.key, now) };
}

const refOf = (saleId: string, tender: string, kind: "hold" | "release" | "void") => `pos-sale:${saleId}:${tender}:${kind}`;

/**
 * Checks and fills in the wallet tenders of a bill (gift card hash + last 4), before anything is taken.
 * Same message for every unusable gift card.
 */
export async function prepareWallet(deps: WalletDeps, ctx: PosContext, input: { key: string; spendToken: unknown; customer: SaleCustomer | null; goodsTotal: number; giftCode: string | null }, tenders: Tender[], now = new Date()): Promise<Tender[]> {
  const needsSpend = tenders.some((t) => t.type === "coins" || t.type === "store_credit");
  if (needsSpend) {
    if (!input.customer) throw new PosAuthError("invalid_input", "Add the customer to use their Hood Coins or store credit.", 422);
    const who = readSpendToken(input.spendToken, ctx.device.id, input.key, now);
    if (who !== input.customer.id) throw new PosAuthError("needs_approval", "The customer must approve spending with the code sent to their phone.", 409);
    const w = await walletFor(deps, input.customer.id, input.goodsTotal, now);
    const coins = tenders.find((t) => t.type === "coins");
    if (coins && coins.type === "coins") {
      if (!w.member) throw new PosAuthError("invalid_input", "Hood Coins are for Alpha Club members.", 422);
      if (coins.coins > w.coinsMax) throw new PosAuthError("invalid_input", `At most ${w.coinsMax} Hood Coins on this bill (${TENDER_RULES.coinMaxPercent}% of the items).`, 422);
    }
    const credit = tenders.find((t) => t.type === "store_credit");
    if (credit && credit.amount > w.storeCredit) throw new PosAuthError("invalid_input", "That's more than the customer's store credit.", 422);
  }
  return Promise.all(
    tenders.map(async (t) => {
      if (t.type === "exchange") {
        // POS-RET-02: exchange credit of a credit note of THIS store, up to what's left on it.
        const ret = deps.returns ? await deps.returns.get(t.returnId) : null;
        if (!ret || ret.storeCode !== ctx.storeCode) throw new PosAuthError("invalid_input", "That exchange credit isn't from this store.", 422);
        if ((await deps.credit.balance(exchangeOwner(ret.id))) < t.amount) throw new PosAuthError("invalid_input", "That's more than is left of the exchange credit.", 422);
        return { ...t, returnNumber: ret.number };
      }
      if (t.type !== "gift_card") return t;
      const hash = input.giftCode ? giftHash(input.giftCode) : "";
      const card = hash ? await deps.giftCards.get(hash) : null;
      const balance = card ? await deps.giftCards.balance(hash) : 0;
      if (!card || card.disabled || Date.parse(card.expiresAt) <= now.getTime() || balance < t.amount) throw new PosAuthError("invalid_code", "This gift card can't be used for that amount.", 422);
      return { ...t, hash, last4: card.last4 };
    }),
  );
}

/** Takes every wallet tender (all or nothing). Returns the undo for when the bill isn't made. */
export async function takeWallet(deps: WalletDeps, sale: Pick<PosSale, "id" | "customer" | "tenders">, now = new Date()): Promise<() => Promise<void>> {
  const undo: (() => Promise<unknown>)[] = [];
  const customerId = sale.customer?.id ?? "";
  try {
    for (const t of sale.tenders) {
      if (t.type === "coins") {
        await deps.loyalty.addCoins({ customerId, coins: -t.coins, kind: "redeemed", reference: refOf(sale.id, "coins", "hold"), availableAt: now.toISOString(), expiresAt: null }, now);
        undo.push(() => deps.loyalty.addCoins({ customerId, coins: t.coins, kind: "redeem_release", reference: refOf(sale.id, "coins", "release"), availableAt: now.toISOString(), expiresAt: new Date(now.getTime() + CLUB.coinExpiryDays * DAY).toISOString() }, now));
      } else if (t.type === "store_credit") {
        await deps.credit.add({ customerId, amount: -t.amount, reason: "spent", reference: refOf(sale.id, "credit", "hold") }, now);
        undo.push(() => deps.credit.add({ customerId, amount: t.amount, reason: "released", reference: refOf(sale.id, "credit", "release") }, now));
      } else if (t.type === "gift_card") {
        await deps.giftCards.add({ hash: t.hash, amount: -t.amount, reference: refOf(sale.id, "gift", "hold") }, now);
        undo.push(() => deps.giftCards.add({ hash: t.hash, amount: t.amount, reference: refOf(sale.id, "gift", "release") }, now));
      } else if (t.type === "exchange") {
        await deps.credit.add({ customerId: exchangeOwner(t.returnId), amount: -t.amount, reason: "spent", reference: refOf(sale.id, "xchg", "hold") }, now);
        undo.push(() => deps.credit.add({ customerId: exchangeOwner(t.returnId), amount: t.amount, reason: "released", reference: refOf(sale.id, "xchg", "release") }, now));
      }
    }
  } catch {
    for (const u of undo.reverse()) await u().catch(() => undefined);
    throw new PosAuthError("conflict", "The customer's coins, store credit, gift card or exchange credit just changed. Check the payment again.", 409);
  }
  return async () => {
    for (const u of [...undo].reverse()) await u().catch(() => undefined);
  };
}

/** POS-BILL-07: a void returns each wallet amount to where it came from (expired / disabled gift card → store credit). */
export async function returnWallet(deps: WalletDeps, sale: PosSale, now = new Date()) {
  const customerId = sale.customer?.id ?? null;
  for (const t of sale.tenders) {
    if (t.type === "coins" && customerId) {
      await deps.loyalty.addCoins({ customerId, coins: t.coins, kind: "refund", reference: refOf(sale.id, "coins", "void"), availableAt: now.toISOString(), expiresAt: new Date(now.getTime() + CLUB.coinExpiryDays * DAY).toISOString() }, now);
    } else if (t.type === "store_credit" && customerId) {
      await deps.credit.add({ customerId, amount: t.amount, reason: "tender_refund", reference: refOf(sale.id, "credit", "void") }, now);
    } else if (t.type === "exchange") {
      await deps.credit.add({ customerId: exchangeOwner(t.returnId), amount: t.amount, reason: "tender_refund", reference: refOf(sale.id, "xchg", "void") }, now);
    } else if (t.type === "gift_card") {
      const card = await deps.giftCards.get(t.hash);
      if (card && !card.disabled && Date.parse(card.expiresAt) > now.getTime()) await deps.giftCards.add({ hash: t.hash, amount: t.amount, reference: refOf(sale.id, "gift", "void") }, now);
      else if (customerId) await deps.credit.add({ customerId, amount: t.amount, reason: "tender_refund", reference: refOf(sale.id, "gift", "void") }, now);
    }
  }
  // Coins earned on the bill go too (still pending — the return window hasn't ended).
  if (customerId) {
    const earn = await deps.loyalty.entry(`earn:${sale.id}`);
    if (earn) await deps.loyalty.addCoins({ customerId, coins: -earn.coins, kind: "earn_reversal", reference: `earn-reverse:${sale.id}:void`, availableAt: earn.availableAt, expiresAt: null }, now).catch(() => undefined);
  }
}

/**
 * LOY-01 at the counter: a member earns coins on what they paid, not on coins (no coin-on-coin loop), available after
 * the return window. Tier from the last 12 months of online orders (store bills join the tier with M5 reports).
 */
export async function earnOnSale(deps: WalletDeps, sale: PosSale, tierSpend: number, now = new Date()) {
  const id = sale.customer?.id;
  if (!id || !(await deps.loyalty.getMember(id))) return 0;
  const paidWithCoins = sale.tenders.reduce((n, t) => n + (t.type === "coins" ? t.amount : 0), 0);
  const coins = coinsFor(Math.max(0, sale.totals.total - paidWithCoins), CLUB.earnPercent[tierFor(tierSpend)]);
  if (coins <= 0) return 0;
  const availableAt = new Date(now.getTime() + CLUB.memberReturnWindowDays * DAY).toISOString();
  await deps.loyalty.addCoins({ customerId: id, coins, kind: "earn", reference: `earn:${sale.id}`, availableAt, expiresAt: new Date(Date.parse(availableAt) + CLUB.coinExpiryDays * DAY).toISOString() }, now);
  return coins;
}
