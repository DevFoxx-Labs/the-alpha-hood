import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { clockIn, clockOut, myAttendance } from "@/lib/pos/attendance";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posDeps, posError, sessionCookie } from "@/lib/pos/http";
import { resolveAttendance } from "@/lib/pos/records-store";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-AUTH-06. GET → am I clocked in. POST `{ action: "in" | "out" }` → clock in / out (the signed-in person only,
 * at this register's store). Any POS role (`pos.lookup`); same-origin; 10 / min per register.
 */
export async function GET(request: Request) {
  const device = deviceCookie(request);
  const session = sessionCookie(request);
  try {
    const ctx = await posContext(posDeps(), device, session, "pos.lookup");
    return Response.json(await myAttendance(resolveAttendance(), ctx), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}

export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-attendance", limit: 30, windowMs: 60_000, maxBytes: 64 });
  if (!g.ok) return g.response;
  try {
    const ctx = await posContext(posDeps(), deviceCookie(request), sessionCookie(request), "pos.lookup");
    const rl = await rateLimiter.hit(`pos-attendance:device:${ctx.device.id}`, 10, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["action"]);
    if (body.action !== "in" && body.action !== "out") return jsonError(422, "invalid_input", "Clock in or out?", PRIVATE_NO_STORE);
    const store = resolveAttendance();
    const row = body.action === "in" ? await clockIn(store, ctx) : await clockOut(store, ctx);
    return Response.json({ attendance: row }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
