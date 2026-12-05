import { randomBytes } from "node:crypto";
import { PosAuthError, type PosContext } from "./auth";
import { AlreadyClockedInError, type Attendance, type AttendanceStore } from "./records-store";

/**
 * POS-AUTH-06 clock-in / out at the register (attendance; commission periods). A person clocks in once (any store; a
 * second clock-in while open is refused by the database) and out from any register of the store they clocked in at.
 * Times are the server's. Staff data — covered by the employee notice (owner task), not the customer Privacy Notice.
 */
const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

export async function myAttendance(store: AttendanceStore, ctx: PosContext) {
  return { open: await store.openFor(ctx.staff.id) };
}

export async function clockIn(store: AttendanceStore, ctx: PosContext, now = new Date()): Promise<Attendance> {
  try {
    return await store.clockIn({ id: `att_${randomBytes(10).toString("hex")}`, staffId: ctx.staff.id, staffName: ctx.staff.name, storeCode: ctx.storeCode, deviceId: ctx.device.id, inAt: now.toISOString(), outAt: null, day: istDay(now), version: 1 });
  } catch (e) {
    if (e instanceof AlreadyClockedInError) throw new PosAuthError("conflict", "You're already clocked in.", 409);
    throw e;
  }
}

export async function clockOut(store: AttendanceStore, ctx: PosContext, now = new Date()): Promise<Attendance> {
  const open = await store.openFor(ctx.staff.id);
  if (!open) throw new PosAuthError("conflict", "You're not clocked in.", 409);
  if (open.storeCode !== ctx.storeCode) throw new PosAuthError("forbidden", `Clock out at ${open.storeCode}, where you clocked in.`, 403);
  const done = await store.clockOut(open.id, now.toISOString());
  if (!done) throw new PosAuthError("conflict", "You're already clocked out.", 409);
  return done;
}

/** Hours per person in a period (closed rows only; an open row counts until now). */
export function attendanceSummary(rows: Attendance[], now = new Date()) {
  const m = new Map<string, { staffId: string; name: string; days: Set<string>; minutes: number; open: boolean }>();
  for (const r of rows) {
    const x = m.get(r.staffId) ?? { staffId: r.staffId, name: r.staffName, days: new Set<string>(), minutes: 0, open: false };
    x.days.add(r.day);
    x.minutes += Math.max(0, Math.round(((r.outAt ? Date.parse(r.outAt) : now.getTime()) - Date.parse(r.inAt)) / 60_000));
    if (!r.outAt) x.open = true;
    m.set(r.staffId, x);
  }
  return [...m.values()].map((x) => ({ staffId: x.staffId, name: x.name, days: x.days.size, hours: Math.round((x.minutes / 60) * 10) / 10, clockedInNow: x.open })).sort((a, b) => b.hours - a.hours);
}
