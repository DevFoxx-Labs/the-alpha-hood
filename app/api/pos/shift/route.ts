import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, sessionCookie, shiftDeps } from "@/lib/pos/http";
import { shiftView } from "@/lib/pos/shift-types";
import { currentShift, openShift } from "@/lib/pos/shifts";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-SHIFT-01. GET → this register's open shift (cashier view: no expected total). POST `{ float: {notes, coins} }`
 * → opens a shift with the counted float (one open shift per register, enforced by the database).
 * Signed-in staff with `pos.shift` at this store; same-origin; 10 / min per register.
 */
export async function GET(request: Request) {
  const device = deviceCookie(request);
  const session = sessionCookie(request);
  try {
    const deps = shiftDeps();
    const ctx = await posContext(deps, device, session, "pos.shift");
    const s = await currentShift(deps, ctx);
    return Response.json({ shift: s ? shiftView(s, new Date()) : null }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}

export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-shift-open", limit: 20, windowMs: 60_000, maxBytes: 512 });
  if (!g.ok) return g.response;
  try {
    const deps = shiftDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.shift");
    const rl = await rateLimiter.hit(`pos-shift:device:${ctx.device.id}`, 10, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["float"]);
    const s = await openShift(deps, ctx, { float: body.float });
    return Response.json({ shift: shiftView(s, new Date()) }, { status: 201, headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
