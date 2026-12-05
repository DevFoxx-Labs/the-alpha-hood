import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { listDisplays, pairDisplay, publishDisplay, revokeDisplay } from "@/lib/pos/display";
import { deviceCookie, displayDeps, posError, sessionCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-M7a customer screens of THIS register (register side).
 * - GET → the paired / pending tablets (any POS role).
 * - POST `{ action: "pair", name? }` → a one-time pairing code (store lead, `pos.devices`).
 * - POST `{ action: "unpair", id }` → the tablet stops at once (`pos.devices`).
 * - POST `{ action: "show", state }` → what the customer sees (`pos.bag`); 240 / min per register.
 * Same-origin; the register's own session.
 */
export async function GET(request: Request) {
  try {
    const deps = displayDeps();
    const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.lookup");
    return Response.json({ screens: await listDisplays(deps, ctx) }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}

export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-display", limit: 300, windowMs: 60_000, maxBytes: 16_384 });
  if (!g.ok) return g.response;
  try {
    const body = asObject(g.body);
    const deps = displayDeps();
    if (body.action === "show") {
      rejectUnknownFields(body, ["action", "state"]);
      const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.bag");
      const rl = await rateLimiter.hit(`pos-display-show:device:${ctx.device.id}`, 240, 60_000);
      if (!rl.ok) return jsonError(429, "rate_limited", "Too many updates.", PRIVATE_NO_STORE);
      return Response.json(await publishDisplay(deps, ctx, body.state), { headers: PRIVATE_NO_STORE });
    }
    if (body.action === "pair") {
      rejectUnknownFields(body, ["action", "name"]);
      const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.devices");
      const rl = await rateLimiter.hit(`pos-display-pair:device:${ctx.device.id}`, 10, 60 * 60_000);
      if (!rl.ok) return jsonError(429, "rate_limited", "Too many pairing codes. Wait a while.", PRIVATE_NO_STORE);
      return Response.json(await pairDisplay(deps, ctx, { name: body.name }), { headers: PRIVATE_NO_STORE });
    }
    if (body.action === "unpair") {
      rejectUnknownFields(body, ["action", "id"]);
      const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.devices");
      return Response.json({ screen: await revokeDisplay(deps, ctx, body.id) }, { headers: PRIVATE_NO_STORE });
    }
    return jsonError(422, "invalid_input", "Unknown action.", PRIVATE_NO_STORE);
  } catch (error) {
    return posError(error);
  }
}
