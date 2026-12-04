import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, inventoryDeps, posError, sessionCookie } from "@/lib/pos/http";
import { cancelStockRequest, receiveStock, requestStock, sendStock } from "@/lib/pos/inventory";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-STK-04 POST `{ action: "request" | "send" | "receive" | "cancel", … }` — transfers of THIS store only (request
 * stock for here; send / scan out from here; receive / scan in to here; cancel a request). Store lead (`pos.stock`);
 * same-origin; 30 / min per register.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-stock-transfer", limit: 60, windowMs: 60_000, maxBytes: 131_072 });
  if (!g.ok) return g.response;
  try {
    const deps = inventoryDeps();
    const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.stock");
    const rl = await rateLimiter.hit(`pos-stock:device:${ctx.device.id}`, 30, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["action", "id", "version", "fromCode", "lines", "scanned", "note"]);
    const t =
      body.action === "request"
        ? await requestStock(deps, ctx, { fromCode: body.fromCode, lines: body.lines, note: body.note })
        : body.action === "send"
          ? await sendStock(deps, ctx, { id: body.id, version: body.version, scanned: body.scanned, note: body.note })
          : body.action === "receive"
            ? await receiveStock(deps, ctx, { id: body.id, version: body.version, scanned: body.scanned, note: body.note })
            : body.action === "cancel"
              ? await cancelStockRequest(deps, ctx, { id: body.id, version: body.version, note: body.note })
              : null;
    if (!t) return jsonError(422, "invalid_input", "Unknown action.", PRIVATE_NO_STORE);
    return Response.json({ transfer: t }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
