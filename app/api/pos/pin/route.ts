import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { deviceFromCredential, setPin } from "@/lib/pos/auth";
import { deviceCookie, posDeps, posError } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-AUTH-02 POST `{ staffId, setupCode, pin }` — a person sets their own PIN with the one-time setup code, on an
 * enrolled register of their store. Same-origin, 10 / 10 min per IP and per register; the code allows 5 tries.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-pin", limit: 10, windowMs: 10 * 60_000, maxBytes: 256 });
  if (!g.ok) return g.response;
  try {
    const deps = posDeps();
    const device = await deviceFromCredential(deps, deviceCookie(request));
    const rl = await rateLimiter.hit(`pos-pin:device:${device.id}`, 10, 10 * 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries on this register. Wait a few minutes.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["staffId", "setupCode", "pin"]);
    await setPin(deps, device, { staffId: body.staffId, setupCode: body.setupCode, pin: body.pin });
    return Response.json({ ok: true }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
