import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { attachedCustomer } from "@/lib/pos/customers";
import { deviceCookie, posError, saleDeps, sessionCookie } from "@/lib/pos/http";
import { quoteBag } from "@/lib/pos/sale";
import { walletFor } from "@/lib/pos/wallet";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-PAY-05 POST `{ customer, lines, coupon?, adjustments? }` — what the attached customer can use on this bill:
 * Hood Coins available / at most for this bill, store credit. The bill is priced on the server for the coin cap.
 * Amounts only — no history. `pos.tender`; same-origin; 60 / min per register.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-wallet", limit: 120, windowMs: 60_000, maxBytes: 8_192 });
  if (!g.ok) return g.response;
  try {
    const deps = saleDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.tender");
    const rl = await rateLimiter.hit(`pos-wallet:device:${ctx.device.id}`, 60, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many requests. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["customer", "lines", "coupon", "adjustments"]);
    const customer = await attachedCustomer(deps, ctx.device.id, body.customer);
    if (!customer) return jsonError(422, "invalid_input", "Add the customer again (the link expired).", PRIVATE_NO_STORE);
    const q = await quoteBag(deps, ctx, { lines: body.lines, coupon: body.coupon, adjustments: body.adjustments, customer: body.customer });
    const w = await walletFor({ ...deps.wallet!, customers: deps.customers }, customer.id, q.totals.total);
    return Response.json({ wallet: w }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
