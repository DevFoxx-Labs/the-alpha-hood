import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { askConsent, cancelConsent, consentStatus } from "@/lib/pos/display";
import { deviceCookie, displayDeps, posError, sessionCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-CUS-03 on the customer screen (register side, `pos.customer`).
 * - POST `{ action: "ask", customer }` (the attach token) → the tablet shows the optional purposes; 10 / 10 min.
 * - POST `{ action: "cancel", id }`.
 * - GET `?id=` → pending / answered / cancelled / expired — never what the customer chose.
 */
export async function GET(request: Request) {
  try {
    const deps = displayDeps();
    const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.customer");
    return Response.json(await consentStatus(deps, ctx, new URL(request.url).searchParams.get("id")), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}

export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-display-consent", limit: 30, windowMs: 60_000, maxBytes: 1024 });
  if (!g.ok) return g.response;
  try {
    const deps = displayDeps();
    const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.customer");
    const body = asObject(g.body);
    if (body.action === "ask") {
      rejectUnknownFields(body, ["action", "customer"]);
      const rl = await rateLimiter.hit(`pos-display-ask:device:${ctx.device.id}`, 10, 10 * 60_000);
      if (!rl.ok) return jsonError(429, "rate_limited", "Too many questions. Wait a while.", PRIVATE_NO_STORE);
      return Response.json(await askConsent(deps, ctx, { customer: body.customer }), { headers: PRIVATE_NO_STORE });
    }
    if (body.action === "cancel") {
      rejectUnknownFields(body, ["action", "id"]);
      return Response.json(await cancelConsent(deps, ctx, body.id), { headers: PRIVATE_NO_STORE });
    }
    return jsonError(422, "invalid_input", "Unknown action.", PRIVATE_NO_STORE);
  } catch (error) {
    return posError(error);
  }
}
