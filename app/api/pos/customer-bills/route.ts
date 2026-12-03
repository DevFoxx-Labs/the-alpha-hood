import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, returnDeps, sessionCookie } from "@/lib/pos/http";
import { billsForCustomer } from "@/lib/pos/returns";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-RET-07 POST `{ customer }` (attach token, after the customer's own code) → their bills at THIS store that can
 * still take a return. No token, no list. `pos.return_receipt`; same-origin; 30 / min per register.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-customer-bills", limit: 60, windowMs: 60_000, maxBytes: 600 });
  if (!g.ok) return g.response;
  try {
    const deps = returnDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.return_receipt");
    const rl = await rateLimiter.hit(`pos-customer-bills:device:${ctx.device.id}`, 30, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many lookups. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["customer"]);
    return Response.json(await billsForCustomer(deps, ctx, body.customer), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
