import { randomBytes } from "node:crypto";
import type { OfflineStore } from "./offline-store";
import type { Env } from "@/lib/mock-guard";
import { approve, type PosAuthDeps, PosAuthError, type PosContext } from "./auth";
import { type CashMovement, type CashMovementType, CashCountError, countTotal, expectedCash, istDate, parseCount, type Shift, shiftIsStale, xReport } from "./shift-types";
import { ShiftConflictError, type ShiftStore } from "./shift-store";

/**
 * POS-M1b shifts & cash (POS-SHIFT-01…05): the one service the register and the admin call. Every change is a
 * conditional write on (status, version) — two taps or two people can't apply the same step twice.
 */
export interface ShiftDeps extends PosAuthDeps {
  shifts: ShiftStore;
  /** POS-M7d: a shift can't close while the register holds an open offline pack (absent = not checked). */
  offline?: Pick<OfflineStore, "openFor">;
}

const ID = () => `shf_${randomBytes(10).toString("hex")}`;
export const SHIFT_ID_RE = /^shf_[a-f0-9]{20}$/;

/** A cash variance above this (paise) needs a store lead + note. Admin → Settings → Warehouse checks (default ₹100). */
export function varianceLimit(env: Env = process.env): number {
  const v = Number(env.POS_VARIANCE_LIMIT_INR);
  return Number.isInteger(v) && v >= 0 && v <= 100_000 ? v * 100 : 10_000;
}

const reasonOf = (v: unknown, min = 3) => {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim() : "";
  if (s.length < min || s.length > 200) throw new PosAuthError("invalid_input", `Add a reason (${min}–200 characters).`, 422);
  return s;
};
const count = (raw: unknown) => {
  try {
    return parseCount(raw);
  } catch (e) {
    if (e instanceof CashCountError) throw new PosAuthError("invalid_input", e.message, 422);
    throw e;
  }
};

async function save(deps: ShiftDeps, s: Shift, next: Shift): Promise<Shift> {
  const saved = await deps.shifts.update(s.id, s, { ...next, version: s.version + 1 });
  if (!saved) throw new PosAuthError("conflict", "The shift just changed on another screen. Reload.", 409);
  return saved;
}

/** The register's open shift (or null). */
export async function currentShift(deps: ShiftDeps, ctx: PosContext): Promise<Shift | null> {
  return deps.shifts.openFor(ctx.device.id);
}

async function openShiftOr409(deps: ShiftDeps, ctx: PosContext, now: Date, allowStale = false): Promise<Shift> {
  const s = await deps.shifts.openFor(ctx.device.id);
  if (!s) throw new PosAuthError("conflict", "Open a shift first.", 409);
  if (!allowStale && shiftIsStale(s, now)) throw new PosAuthError("conflict", `This shift is from ${s.businessDate}. Close it before anything else.`, 409);
  return s;
}

/** POS-SHIFT-01: one open shift per register (database rule); float counted by denomination; vs last close flagged. */
export async function openShift(deps: ShiftDeps, ctx: PosContext, input: { float: unknown }, now = new Date()): Promise<Shift> {
  const float = count(input.float);
  const floatTotal = countTotal(float);
  const last = await deps.shifts.lastClosedFor(ctx.device.id);
  const s: Shift = {
    id: ID(),
    storeCode: ctx.storeCode,
    deviceId: ctx.device.id,
    status: "open",
    businessDate: istDate(now),
    openedBy: ctx.staff.id,
    openedAt: now.toISOString(),
    float,
    floatTotal,
    floatDifference: last?.close ? floatTotal - last.close.countedTotal : null,
    movements: [],
    cashSales: 0,
    cashRefunds: 0,
    sales: 0,
    close: null,
    version: 1,
  };
  try {
    return await deps.shifts.create(s);
  } catch (e) {
    if (e instanceof ShiftConflictError) throw new PosAuthError("conflict", "This register already has an open shift.", 409);
    throw e;
  }
}

/**
 * POS-SHIFT-02 cash movements. Paid in / out need a reason; a **cash drop** needs a store lead's PIN (witness);
 * "no sale" (drawer opened without a sale) needs a reason and is reported.
 */
export async function moveCash(deps: ShiftDeps, ctx: PosContext, input: { type: unknown; amount: unknown; reason: unknown; approver?: unknown }, now = new Date()): Promise<Shift> {
  const type = (["paid_in", "paid_out", "drop", "no_sale"] as const).find((t) => t === input.type) as CashMovementType | undefined;
  if (!type) throw new PosAuthError("invalid_input", "Choose paid in, paid out, cash drop or no sale.", 422);
  const reason = reasonOf(input.reason);
  const amount = type === "no_sale" ? 0 : input.amount;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0 || amount > 10_000_000 || (type !== "no_sale" && (amount <= 0 || amount % 100 !== 0))) {
    throw new PosAuthError("invalid_input", "Amount: whole rupees, more than ₹0.", 422);
  }
  const s = await openShiftOr409(deps, ctx, now);
  let approverId: string | null = null;
  if (type === "drop") {
    if (!input.approver) throw new PosAuthError("needs_approval", "A cash drop needs a store lead's PIN (witness).", 409);
    const a = (input.approver && typeof input.approver === "object" ? input.approver : {}) as Record<string, unknown>;
    approverId = (await approve(deps, ctx.device, ctx.staff.id, { approverId: a.staffId, pin: a.pin }, now)).id;
  }
  if ((type === "paid_out" || type === "drop") && amount > expectedCash(s)) throw new PosAuthError("invalid_input", "That's more cash than the drawer should hold.", 422);
  const m: CashMovement = { id: `cm_${randomBytes(8).toString("hex")}`, type, amount, reason, staffId: ctx.staff.id, approverId, at: now.toISOString() };
  return save(deps, s, { ...s, movements: [...s.movements, m] });
}

/** POS-SHIFT-03 X report (store lead only — `pos.reports`): mid-shift snapshot, no reset. */
export async function shiftX(deps: ShiftDeps, ctx: PosContext, now = new Date()) {
  return xReport(await openShiftOr409(deps, ctx, now, true));
}

/**
 * POS-SHIFT-03 Z / close with a **blind count**: the count is submitted first; the expected amount is only in the
 * answer. A variance above the limit needs a store lead's PIN + a note (else 409 `needs_approval`, nothing saved).
 * A closed shift can't take sales or cash movements. A stale shift can still be closed (POS-SHIFT-05).
 */
export async function closeShift(deps: ShiftDeps, ctx: PosContext, input: { counted: unknown; note?: unknown; approver?: unknown }, now = new Date(), env: Env = process.env): Promise<{ shift: Shift; z: ReturnType<typeof xReport> & { counted: number; variance: number } }> {
  const counted = count(input.counted);
  const s = await openShiftOr409(deps, ctx, now, true);
  if (deps.offline && (await deps.offline.openFor(ctx.device.id))) throw new PosAuthError("conflict", "Send the offline bills and close the offline pack first (it happens automatically when the register is online).", 409);
  const countedTotal = countTotal(counted);
  const expected = expectedCash(s);
  const variance = countedTotal - expected;
  let approverId: string | null = null;
  let note = typeof input.note === "string" ? input.note.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200) : "";
  if (Math.abs(variance) > varianceLimit(env)) {
    if (!input.approver) throw new PosAuthError("needs_approval", "The count doesn't match closely enough. A store lead must approve the close (their PIN + a note).", 409);
    note = reasonOf(input.note);
    const a = (typeof input.approver === "object" ? input.approver : {}) as Record<string, unknown>;
    approverId = (await approve(deps, ctx.device, ctx.staff.id, { approverId: a.staffId, pin: a.pin }, now)).id;
  }
  const shift = await save(deps, s, { ...s, status: "closed", close: { counted, countedTotal, expected, variance, note, closedBy: ctx.staff.id, approverId, at: now.toISOString() } });
  return { shift, z: { ...xReport(shift), counted: countedTotal, variance } };
}
