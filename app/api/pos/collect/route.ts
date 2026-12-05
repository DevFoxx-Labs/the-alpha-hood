import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { completeHandover, findPickup, markReady, pickupQueue, startHandover } from "@/lib/pos/collect";
import { collectDeps, deviceCookie, posDeps, posError, sessionCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-SALE-10 click & collect at this register's store.
 * - GET → the store's open collect orders (any POS role).
 * - POST `{ action: "find", number }` (any role) · `{ action: "ready", number }` (`pos.bag`) ·
 *   `{ action: "handover", number }` → code to the order's phone (`pos.tender`, 10 / 10 min per register) ·
 *   `{ action: "verify", number, challengeId, code }` → collected (`pos.tender`, 30 / 10 min per register).
 * Same-origin; only orders of THIS store (others answer 404).
 */
export async function GET(request: Request) {
  try {
    const ctx = await posContext(posDeps(), deviceCookie(request), sessionCookie(request), "pos.lookup");
    return Response.json({ orders: await pickupQueue(collectDeps(), ctx) }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}

const PERMISSION = { find: "pos.lookup", ready: "pos.bag", handover: "pos.tender", verify: "pos.tender" } as const;

export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-collect", limit: 60, windowMs: 60_000, maxBytes: 512 });
  if (!g.ok) return g.response;
  try {
    const body = asObject(g.body);
    const action = body.action as keyof typeof PERMISSION;
    if (!Object.hasOwn(PERMISSION, action)) return jsonError(422, "invalid_input", "Unknown action.", PRIVATE_NO_STORE);
    rejectUnknownFields(body, action === "verify" ? ["action", "number", "challengeId", "code"] : ["action", "number"]);
    const ctx = await posContext(posDeps(), deviceCookie(request), sessionCookie(request), PERMISSION[action]);
    const deps = collectDeps();
    if (action === "find") {
      const rl = await rateLimiter.hit(`pos-collect-find:device:${ctx.device.id}`, 30, 60_000);
      if (!rl.ok) return jsonError(429, "rate_limited", "Too many lookups. Wait a moment.", PRIVATE_NO_STORE);
      return Response.json({ order: await findPickup(deps, ctx, body.number) }, { headers: PRIVATE_NO_STORE });
    }
    if (action === "ready") return Response.json({ order: await markReady(deps, ctx, body.number) }, { headers: PRIVATE_NO_STORE });
    if (action === "handover") {
      const rl = await rateLimiter.hit(`pos-collect-code:device:${ctx.device.id}`, 10, 10 * 60_000);
      if (!rl.ok) return jsonError(429, "rate_limited", "Too many codes. Wait a while.", PRIVATE_NO_STORE);
      return Response.json(await startHandover(deps, ctx, body.number), { headers: PRIVATE_NO_STORE });
    }
    const rl = await rateLimiter.hit(`pos-collect-verify:device:${ctx.device.id}`, 30, 10 * 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a while.", PRIVATE_NO_STORE);
    return Response.json(await completeHandover(deps, ctx, { number: body.number, challengeId: body.challengeId, code: body.code }), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
