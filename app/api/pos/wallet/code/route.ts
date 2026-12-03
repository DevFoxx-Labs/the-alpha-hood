import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, saleDeps, sessionCookie } from "@/lib/pos/http";
import { startSpend } from "@/lib/pos/wallet";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-CUS-04 POST `{ customer }` — a code to the attached customer's own phone to approve spending their Hood Coins /
 * store credit on this bill. SMS costs money: 10 per 10 min and 60 per day per register, plus the per-phone caps.
 * `pos.tender`; same-origin.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-wallet-code", limit: 20, windowMs: 10 * 60_000, maxBytes: 600 });
  if (!g.ok) return g.response;
  try {
    const deps = saleDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.tender");
    const rl = await rateLimiter.hit(`pos-wallet-code:device:${ctx.device.id}`, 10, 10 * 60_000);
    const day = await rateLimiter.hit(`pos-wallet-code-day:device:${ctx.device.id}`, 60, 86_400_000);
    if (!rl.ok || !day.ok) return jsonError(429, "rate_limited", "Too many codes from this register. Wait a while.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["customer"]);
    return Response.json(await startSpend({ ...deps.wallet!, customers: deps.customers }, ctx, { customer: body.customer }), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
