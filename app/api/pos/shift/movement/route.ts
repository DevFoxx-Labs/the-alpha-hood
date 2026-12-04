import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, sessionCookie, shiftDeps } from "@/lib/pos/http";
import { shiftView } from "@/lib/pos/shift-types";
import { moveCash } from "@/lib/pos/shifts";
import { alertLater } from "@/lib/pos/alerts";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-SHIFT-02 POST `{ type, amount, reason, approver? }` — paid in / paid out / cash drop / no sale on the open
 * shift. A drop needs `approver: { staffId, pin }` of a store lead (not the cashier). `pos.shift`; same-origin;
 * 30 / min per register (an approver's wrong PINs also count towards their lock).
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-shift-move", limit: 30, windowMs: 60_000, maxBytes: 512 });
  if (!g.ok) return g.response;
  try {
    const deps = shiftDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.shift");
    const rl = await rateLimiter.hit(`pos-shift:device:${ctx.device.id}`, 30, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["type", "amount", "reason", "approver"]);
    const s = await moveCash(deps, ctx, { type: body.type, amount: body.amount, reason: body.reason, approver: body.approver });
    if (body.type === "no_sale") alertLater("no_sale", ctx.storeCode, { id: ctx.staff.id, name: ctx.staff.name });
    return Response.json({ shift: shiftView(s, new Date()) }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
