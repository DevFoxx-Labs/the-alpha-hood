import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, inventoryDeps, posError, sessionCookie } from "@/lib/pos/http";
import { postStoreCount, previewStoreCount } from "@/lib/pos/inventory";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-STK-05 POST `{ scanned, zeroUnscanned?, preview: true }` → system vs counted at THIS store (nothing moves);
 * `{ scanned, zeroUnscanned?, note, requestId }` → posts the count (idempotent per requestId). Store lead (`pos.stock`).
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-stock-count", limit: 60, windowMs: 60_000, maxBytes: 131_072 });
  if (!g.ok) return g.response;
  try {
    const deps = inventoryDeps();
    const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.stock");
    const rl = await rateLimiter.hit(`pos-stock-count:device:${ctx.device.id}`, 30, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["scanned", "zeroUnscanned", "preview", "note", "requestId"]);
    const r = body.preview === true ? await previewStoreCount(deps, ctx, { scanned: body.scanned, zeroUnscanned: body.zeroUnscanned }) : await postStoreCount(deps, ctx, { scanned: body.scanned, zeroUnscanned: body.zeroUnscanned, note: body.note, requestId: body.requestId });
    return Response.json(r, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
