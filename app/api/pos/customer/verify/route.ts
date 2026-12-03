import { guardPublicWrite, jsonError, PRIVATE_NO_STORE, userAgent } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { verifyAttach } from "@/lib/pos/customers";
import { customerDeps, deviceCookie, posError, sessionCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-CUS-02 POST `{ challengeId, code, name? }` — the customer read out their code. Returns a register-bound attach
 * token (30 min) and what the counter may see (first name, masked number). A new number becomes an account here, with
 * the Terms + Privacy consent recorded (`source: "pos"`, `method: "counter_otp"`). 30 tries / 10 min per register
 * (each code also allows only 5). `pos.customer`; same-origin.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-customer-verify", limit: 30, windowMs: 10 * 60_000, maxBytes: 512 });
  if (!g.ok) return g.response;
  const ua = userAgent(request);
  try {
    const deps = customerDeps();
    const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.customer");
    const rl = await rateLimiter.hit(`pos-customer-verify:device:${ctx.device.id}`, 30, 10 * 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a while.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["challengeId", "code", "name"]);
    const r = await verifyAttach(deps, ctx, { challengeId: body.challengeId, code: body.code, name: body.name }, { ip: g.ip, userAgent: ua });
    return Response.json(r, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
