import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { startAttach } from "@/lib/pos/customers";
import { customerDeps, deviceCookie, posError, sessionCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-CUS-01/02 POST `{ phone }` → a code to the customer's OWN phone (they read it out to attach / sign up). Same
 * answer whether or not the number has an account. SMS costs money: 10 per 10 min and 60 per day per register, plus
 * the per-phone caps in lib/auth/otp.ts. `pos.customer` at this store; same-origin.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-customer", limit: 20, windowMs: 10 * 60_000, maxBytes: 256 });
  if (!g.ok) return g.response;
  try {
    const deps = customerDeps();
    const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.customer");
    const rl = await rateLimiter.hit(`pos-customer:device:${ctx.device.id}`, 10, 10 * 60_000);
    const day = await rateLimiter.hit(`pos-customer-day:device:${ctx.device.id}`, 60, 86_400_000);
    if (!rl.ok || !day.ok) return jsonError(429, "rate_limited", "Too many codes from this register. Wait a while.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["phone"]);
    return Response.json(await startAttach(deps, ctx, { phone: body.phone }), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
