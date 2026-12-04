import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { returnOnlineOrder } from "@/lib/pos/boris";
import { borisDeps, deviceCookie, posError, sessionCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-RET-05 POST `{ key, orderNumber, customer, items: [{ lineId, quantity, condition }], reason, refundTo, upiId? }` →
 * the online order's return, checked at the counter and settled at once (COD → store credit unless the admin allows
 * UPI / cash). The same key repeats safely. `pos.return_receipt`; same-origin; 20 / min per register.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-online-return", limit: 40, windowMs: 60_000, maxBytes: 4_096 });
  if (!g.ok) return g.response;
  try {
    const deps = borisDeps();
    const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.return_receipt");
    const rl = await rateLimiter.hit(`pos-online-return:device:${ctx.device.id}`, 20, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["key", "orderNumber", "customer", "items", "reason", "refundTo", "upiId"]);
    const r = await returnOnlineOrder(deps, ctx, { key: body.key, orderNumber: body.orderNumber, customer: body.customer, items: body.items, reason: body.reason, refundTo: body.refundTo, upiId: body.upiId });
    return Response.json(r, { status: r.replay ? 200 : 201, headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
