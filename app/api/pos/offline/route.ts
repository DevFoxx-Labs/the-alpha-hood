import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { closePack, currentPack, preparePack, syncPack } from "@/lib/pos/offline";
import { deviceCookie, offlineDeps, posError, sessionCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-M7d offline selling (register side, cashier / lead: `pos.tender`).
 * - GET → this register's open pack (to resume after a reload) or null.
 * - POST `{ action: "prepare" }` → a new pack (prices + a block of bill numbers); 20 / hour per register.
 * - POST `{ action: "sync", packId, bills: [...], close?: { lastUsed } }` → records offline bills (idempotent per
 *   number), optionally closes the pack; 60 / 10 min per register.
 * - POST `{ action: "close", packId, lastUsed }`.
 * Same-origin; the register's own session.
 */
export async function GET(request: Request) {
  try {
    const deps = offlineDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.tender");
    return Response.json({ pack: await currentPack(deps, ctx) }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}

export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-offline", limit: 120, windowMs: 10 * 60_000, maxBytes: 256_000 });
  if (!g.ok) return g.response;
  try {
    const deps = offlineDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.tender");
    const body = asObject(g.body);
    if (body.action === "prepare") {
      rejectUnknownFields(body, ["action"]);
      const rl = await rateLimiter.hit(`pos-offline-prepare:device:${ctx.device.id}`, 20, 60 * 60_000);
      if (!rl.ok) return jsonError(429, "rate_limited", "Too many offline packs. Wait a while.", PRIVATE_NO_STORE);
      return Response.json({ pack: await preparePack(deps, ctx) }, { headers: PRIVATE_NO_STORE });
    }
    const rl = await rateLimiter.hit(`pos-offline-sync:device:${ctx.device.id}`, 60, 10 * 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.", PRIVATE_NO_STORE);
    if (body.action === "sync") {
      rejectUnknownFields(body, ["action", "packId", "bills", "close"]);
      return Response.json(await syncPack(deps, ctx, { packId: body.packId, bills: body.bills, close: body.close }), { headers: PRIVATE_NO_STORE });
    }
    if (body.action === "close") {
      rejectUnknownFields(body, ["action", "packId", "lastUsed"]);
      return Response.json(await closePack(deps, ctx, { packId: body.packId, lastUsed: body.lastUsed }), { headers: PRIVATE_NO_STORE });
    }
    return jsonError(422, "invalid_input", "Unknown action.", PRIVATE_NO_STORE);
  } catch (error) {
    return posError(error);
  }
}
