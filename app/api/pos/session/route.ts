import { NextResponse } from "next/server";
import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { deviceFromCredential, posContext, signIn, signOut } from "@/lib/pos/auth";
import { clearSessionCookie, deviceCookie, posDeps, posError, sessionCookie, setSessionCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-AUTH-01/03. POST `{ staffId, pin }` → signs this person in on this register (session cookie). Same-origin,
 * 20 / min per IP and 30 / min per register, plus the 5-wrong-PINs lock per person.
 * GET → who is signed in here. DELETE → lock / sign out (the next person signs in).
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-session", limit: 20, windowMs: 60_000, maxBytes: 256 });
  if (!g.ok) return g.response;
  try {
    const deps = posDeps();
    const device = await deviceFromCredential(deps, deviceCookie(request));
    const rl = await rateLimiter.hit(`pos-session:device:${device.id}`, 30, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many sign-in tries on this register. Wait a minute.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["staffId", "pin"]);
    const { token, staff } = await signIn(deps, device, { staffId: body.staffId, pin: body.pin });
    const res = NextResponse.json({ ok: true, staff: { name: staff.name, role: staff.assignments.find((a) => a.storeCode === device.storeCode)?.role } }, { headers: PRIVATE_NO_STORE });
    setSessionCookie(res, token);
    return res;
  } catch (error) {
    return posError(error);
  }
}

export async function GET(request: Request) {
  // Read the request outside try: Next's "dynamic" signal from request.headers must not be caught as an error.
  const device = deviceCookie(request);
  const session = sessionCookie(request);
  try {
    const ctx = await posContext(posDeps(), device, session, "pos.lookup");
    return Response.json(
      { staff: { id: ctx.staff.id, name: ctx.staff.name, role: ctx.staff.assignments.find((a) => a.storeCode === ctx.storeCode)?.role }, register: { name: ctx.device.name, storeCode: ctx.storeCode } },
      { headers: PRIVATE_NO_STORE },
    );
  } catch (error) {
    return posError(error);
  }
}

export async function DELETE(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-signout", limit: 60, windowMs: 60_000, maxBytes: 64 });
  if (!g.ok) return g.response;
  await signOut(posDeps(), sessionCookie(request)).catch(() => undefined);
  const res = NextResponse.json({ ok: true }, { headers: PRIVATE_NO_STORE });
  clearSessionCookie(res);
  return res;
}
