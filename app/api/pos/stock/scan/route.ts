import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, inventoryDeps, posError, sessionCookie } from "@/lib/pos/http";
import { storeStockChange } from "@/lib/pos/inventory";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-STK-03/05 POST `{ reason: "found" | "damage", scanned, note, requestId }` — pieces found (incl. "sold but not in
 * the system") or damaged at THIS store, by scan. Idempotent per requestId. Store lead (`pos.stock`); same-origin.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-stock-scan", limit: 60, windowMs: 60_000, maxBytes: 65_536 });
  if (!g.ok) return g.response;
  try {
    const deps = inventoryDeps();
    const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.stock");
    const rl = await rateLimiter.hit(`pos-stock-scan:device:${ctx.device.id}`, 30, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["reason", "scanned", "note", "requestId"]);
    return Response.json(await storeStockChange(deps, ctx, { reason: body.reason, scanned: body.scanned, note: body.note, requestId: body.requestId }), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
