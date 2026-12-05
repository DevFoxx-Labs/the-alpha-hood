import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, saleDeps, sessionCookie } from "@/lib/pos/http";
import { quoteBag } from "@/lib/pos/sale";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-SALE-01…03 POST `{ lines: [{ productId, size, qty }] }` → the bag priced on the server (catalogue +
 * `priceCart` channel "pos", GST in the store's state) and the stock here. Nothing is saved.
 * `pos.bag` at this store; same-origin; 120 / min per register.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-bag", limit: 240, windowMs: 60_000, maxBytes: 8_192 });
  if (!g.ok) return g.response;
  try {
    const deps = saleDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.bag");
    const rl = await rateLimiter.hit(`pos-bag:device:${ctx.device.id}`, 120, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many updates. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["lines", "coupon", "adjustments", "customer", "staffPurchase"]);
    return Response.json({ bag: await quoteBag(deps, ctx, { lines: body.lines, coupon: body.coupon, adjustments: body.adjustments, customer: body.customer, staffPurchase: body.staffPurchase }) }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
