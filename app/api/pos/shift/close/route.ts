import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, sessionCookie, shiftDeps } from "@/lib/pos/http";
import { closeShift } from "@/lib/pos/shifts";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-SHIFT-03 POST `{ counted: {notes, coins}, note?, approver? }` — blind close. The expected total is only in the
 * answer (the Z report). Variance above the limit without an approver → 409 `needs_approval`, nothing saved.
 * `pos.shift`; same-origin; 10 / min per register.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-shift-close", limit: 20, windowMs: 60_000, maxBytes: 1_024 });
  if (!g.ok) return g.response;
  try {
    const deps = shiftDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.shift");
    const rl = await rateLimiter.hit(`pos-shift-close:device:${ctx.device.id}`, 10, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["counted", "note", "approver"]);
    const { shift, z } = await closeShift(deps, ctx, { counted: body.counted, note: body.note, approver: body.approver });
    return Response.json({ shiftId: shift.id, z }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
