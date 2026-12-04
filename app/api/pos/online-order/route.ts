import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { findOnlineOrder } from "@/lib/pos/boris";
import { borisDeps, deviceCookie, posError, sessionCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-RET-05 POST `{ orderNumber, customer }` (attach token, after the customer's own code) → that customer's online
 * order with what can still come back and the refund options here. Other customers' orders → 404.
 * `pos.return_receipt`; same-origin; 30 / min per register.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-online-order", limit: 60, windowMs: 60_000, maxBytes: 600 });
  if (!g.ok) return g.response;
  try {
    const deps = borisDeps();
    const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.return_receipt");
    const rl = await rateLimiter.hit(`pos-online-order:device:${ctx.device.id}`, 30, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many lookups. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["orderNumber", "customer"]);
    return Response.json(await findOnlineOrder(deps, ctx, { orderNumber: body.orderNumber, customer: body.customer }), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
