import { after } from "next/server";
import { resolveStaffStore } from "@/lib/admin/staff";
import { rateLimiter } from "@/lib/http/rate-limit";
import type { Env } from "@/lib/mock-guard";
import { resolveEmail } from "@/lib/notify/email";
import { securityEvent } from "@/lib/security/log";
import { resolvePosReturns } from "./return-store";
import { resolveSales } from "./sale-store";
import { resolveShifts } from "./shift-store";

/**
 * POS-RPT-04 loss-prevention alerts: when one person crosses a daily threshold at a store (voids, hand discounts,
 * drawer opened without a sale, returns), the owners get ONE email for that person, kind and day. Thresholds are
 * admin settings (0 = off); unset = the defaults below. Never blocks or fails the register action: it runs after the
 * response, errors are swallowed and logged. No customer data in the email.
 */
export type AlertKind = "void" | "discount" | "no_sale" | "return";

export const ALERT_DEFAULTS = { void: 3, discount: 2_000, no_sale: 5, return: 5 } as const;
const ENV_KEY: Record<AlertKind, string> = { void: "POS_ALERT_VOIDS_PER_DAY", discount: "POS_ALERT_DISCOUNT_INR_PER_DAY", no_sale: "POS_ALERT_NO_SALE_PER_DAY", return: "POS_ALERT_RETURNS_PER_DAY" };

/** The threshold of a kind: a whole number ≥ 0 (0 = off). Discounts are rupees per day. */
export function alertThreshold(kind: AlertKind, env: Env = process.env): number {
  const raw = env[ENV_KEY[kind]];
  if (raw === undefined || raw === "") return ALERT_DEFAULTS[kind];
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : ALERT_DEFAULTS[kind];
}

const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** Today's count (or discount rupees) of one person at one store for a kind. */
export async function todayFor(kind: AlertKind, storeCode: string, staffId: string, now = new Date()) {
  const day = istDay(now);
  if (kind === "no_sale") {
    const shifts = await resolveShifts().list({ storeCode, from: day, to: day, limit: 200 });
    return shifts.reduce((n, s) => n + s.movements.filter((m) => m.type === "no_sale" && m.staffId === staffId && istDay(new Date(m.at)) === day).length, 0);
  }
  if (kind === "return") return (await resolvePosReturns().list({ storeCode, from: day, to: day, limit: 1000 })).filter((r) => r.staffId === staffId).length;
  const sales = await resolveSales().list({ storeCode, from: day, to: day, limit: 1000 });
  if (kind === "void") return sales.filter((s) => s.status === "voided" && s.void?.by === staffId).length;
  return Math.floor(sales.filter((s) => s.status === "completed" && s.manual?.byId === staffId).reduce((n, s) => n + (s.manual?.total ?? 0), 0) / 100);
}

/** Decides and sends (deduplicated per person, kind, store and day). Returns whether an alert went out. */
export async function checkAlert(kind: AlertKind, storeCode: string, staff: { id: string; name: string }, now = new Date(), env: Env = process.env): Promise<boolean> {
  const limit = alertThreshold(kind, env);
  if (limit === 0) return false;
  const value = await todayFor(kind, storeCode, staff.id, now);
  if (value <= limit) return false;
  // Once per person, kind, store and day (the shared rate limiter is the dedupe: 1 hit per 24 h).
  const once = await rateLimiter.hit(`pos-alert:${kind}:${storeCode}:${staff.id}:${istDay(now)}`, 1, 86_400_000);
  if (!once.ok) return false;
  securityEvent("pos_exception_threshold", { kind, store: storeCode, staff: staff.id, value, limit });
  const mailer = resolveEmail();
  if (!mailer.enabled) return true;
  const owners = (await resolveStaffStore().list()).filter((s) => s.role === "owner" && !s.disabled);
  const what = kind === "void" ? `${value} voided bills` : kind === "discount" ? `₹${value} of hand discounts` : kind === "no_sale" ? `${value} drawer opens without a sale` : `${value} returns`;
  for (const o of owners) {
    await mailer.send({
      to: o.email,
      subject: `Store ${storeCode}: ${staff.name} — ${what} today`,
      text: [`${staff.name} at store ${storeCode} has ${what} today (your alert level: ${kind === "discount" ? `₹${limit}` : limit}).`, "", "Check Admin → Store reports → Exceptions for the details and times (match them with the CCTV).", "Alert levels: Admin → Settings → Warehouse checks."].join("\n"),
    });
  }
  return true;
}

/** Fire-and-forget after the response (never slows down or fails the register). */
export function alertLater(kind: AlertKind, storeCode: string, staff: { id: string; name: string }) {
  const task = () => checkAlert(kind, storeCode, staff).catch(() => false);
  try {
    after(task);
  } catch {
    void task();
  }
}
