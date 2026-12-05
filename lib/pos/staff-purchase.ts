import type { Env } from "@/lib/mock-guard";
import { approve, PosAuthError, type PosAuthDeps, type PosContext } from "./auth";
import type { PosStaff } from "./auth-types";
import type { Adjustment } from "./discounts";
import type { SaleStore } from "./sale-store";

/**
 * POS-SALE-12 staff purchase: a staff member buys for themself with the staff discount, up to a monthly limit, and a
 * store lead approves at the counter — never the buyer and never the cashier (no self-approval). The discount is set
 * by the owner (Settings → Warehouse checks); 0 % = staff purchases are switched off (fail closed). It can't be
 * combined with other hand discounts on the same bill.
 */
export function staffDiscountPercent(env: Env = process.env): number {
  const n = Number(env.POS_STAFF_DISCOUNT_PCT);
  return Number.isInteger(n) && n >= 0 && n <= 50 ? n : 0;
}

/** Monthly limit per staff member (paise, by bill total). Unset = ₹10,000. 0 = no limit check (owner's choice). */
export function staffMonthlyLimit(env: Env = process.env): number {
  const raw = env.POS_STAFF_PURCHASE_LIMIT_INR;
  if (raw === undefined || raw === "") return 10_000_00;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 10_00_000 ? n * 100 : 10_000_00;
}

const monthStart = (now: Date) => `${new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 7)}-01`;

export interface StaffPurchase {
  buyer: PosStaff;
  adjustment: Adjustment;
  percent: number;
}

/** Checks the buyer and builds the staff-discount adjustment (the approval comes with the payment, see `approveStaffPurchase`). */
export async function prepareStaffPurchase(deps: PosAuthDeps, ctx: PosContext, raw: unknown, env: Env = process.env): Promise<StaffPurchase | null> {
  if (raw === undefined || raw === null) return null;
  const percent = staffDiscountPercent(env);
  if (percent === 0) throw new PosAuthError("not_ready", "Staff purchases are switched off (Settings → Warehouse checks → staff discount).", 409);
  const o = (typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const buyer = typeof o.staffId === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(o.staffId) ? await deps.store.getStaff(o.staffId) : null;
  if (!buyer || buyer.status !== "active") throw new PosAuthError("invalid_input", "Choose the staff member who is buying.", 422);
  return { buyer, percent, adjustment: { scope: "bag", kind: "percent", value: percent * 100, reason: "staff" } };
}

/** The store lead's PIN: not the cashier, not the buyer; and the buyer's month stays within the limit. */
export async function approveStaffPurchase(deps: PosAuthDeps & { sales: SaleStore }, ctx: PosContext, sp: StaffPurchase, billTotal: number, approver: unknown, now = new Date(), env: Env = process.env): Promise<PosStaff> {
  const limit = staffMonthlyLimit(env);
  if (limit > 0) {
    const spent = (await deps.sales.list({ from: monthStart(now), limit: 1000 })).filter((s) => s.status === "completed" && s.staffPurchase?.buyerId === sp.buyer.id).reduce((n, s) => n + s.totals.payable, 0);
    if (spent + billTotal > limit) throw new PosAuthError("forbidden", `This would take ${sp.buyer.name} over the monthly staff-purchase limit (₹${limit / 100}).`, 403);
  }
  if (!approver) throw new PosAuthError("needs_approval", "A store lead must approve a staff purchase (their PIN).", 409);
  const a = (typeof approver === "object" ? approver : {}) as Record<string, unknown>;
  if (a.staffId === sp.buyer.id) throw new PosAuthError("forbidden", "The buyer can't approve their own purchase.", 403);
  return approve(deps, ctx.device, ctx.staff.id, { approverId: a.staffId, pin: a.pin }, now);
}
