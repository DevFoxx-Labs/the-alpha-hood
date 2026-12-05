import { isReservedKey } from "@/lib/pos/sale-types";
import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, sessionCookie, upiDeps } from "@/lib/pos/http";
import { paymentView, startUpiQr } from "@/lib/pos/upi";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-PAY-02 POST `{ key, lines, tenders }` → a single-use UPI QR for what's left after any card / UPI-on-machine
 * tenders (10 minutes). The same key returns the same QR. The bill is made only when the gateway confirms.
 * `pos.tender` at this store; same-origin; 10 / min per register (each QR is a gateway call).
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-upi", limit: 20, windowMs: 60_000, maxBytes: 8_192 });
  if (!g.ok) return g.response;
  try {
    const deps = upiDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.tender");
    const rl = await rateLimiter.hit(`pos-upi:device:${ctx.device.id}`, 10, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many QR codes. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["key", "lines", "tenders", "customer", "buyer", "coupon", "adjustments", "approver"]);
    // M7e: server-made keys (exchange documents) can't be sent by the register.
    if (isReservedKey(body.key)) return jsonError(422, "invalid_input", "Missing key. Reload the register.", PRIVATE_NO_STORE);
    const p = await startUpiQr(deps, ctx, { key: body.key, lines: body.lines, tenders: body.tenders, customer: body.customer, buyer: body.buyer, coupon: body.coupon, adjustments: body.adjustments, approver: body.approver });
    return Response.json({ payment: paymentView(p) }, { status: 201, headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
