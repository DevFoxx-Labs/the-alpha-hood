import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, saleDeps, sessionCookie } from "@/lib/pos/http";
import { verifySpend } from "@/lib/pos/wallet";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-CUS-04 POST `{ customer, challengeId, code, key }` — the customer read out their code → a spend token for THIS
 * register, customer and bill (sale key), 10 minutes. 30 tries / 10 min per register (each code allows 5).
 * `pos.tender`; same-origin.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-wallet-verify", limit: 30, windowMs: 10 * 60_000, maxBytes: 800 });
  if (!g.ok) return g.response;
  try {
    const deps = saleDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.tender");
    const rl = await rateLimiter.hit(`pos-wallet-verify:device:${ctx.device.id}`, 30, 10 * 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a while.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["customer", "challengeId", "code", "key"]);
    return Response.json(await verifySpend({ ...deps.wallet!, customers: deps.customers }, ctx, { customer: body.customer, challengeId: body.challengeId, code: body.code, key: body.key }), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
