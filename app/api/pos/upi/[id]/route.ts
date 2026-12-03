import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, sessionCookie, upiDeps } from "@/lib/pos/http";
import { cancelUpiQr, checkUpiQr, paymentView } from "@/lib/pos/upi";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-PAY-02 POST `{ action: "check" | "cancel" }` on this register's UPI QR. Check asks the gateway; paid → the bill
 * is made (or the money refunded if it can't be). Cancel stops waiting (a payment that already went through is still
 * billed). `pos.tender`; same-origin; 40 checks / min per register (the screen polls every 3 s).
 */
export async function POST(request: Request, { params }: RouteContext<"/api/pos/upi/[id]">) {
  const g = await guardPublicWrite(request, { name: "pos-upi-check", limit: 120, windowMs: 60_000, maxBytes: 64 });
  if (!g.ok) return g.response;
  const { id } = await params;
  try {
    const deps = upiDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.tender");
    const rl = await rateLimiter.hit(`pos-upi-check:device:${ctx.device.id}`, 40, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Checking too often. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["action"]);
    if (body.action !== "check" && body.action !== "cancel") return jsonError(422, "invalid_input", "Unknown action.", PRIVATE_NO_STORE);
    const p = body.action === "check" ? await checkUpiQr(deps, ctx, id) : await cancelUpiQr(deps, ctx, id);
    const sale = p.saleId ? await deps.sales.get(p.saleId) : null;
    return Response.json({ payment: paymentView(p), sale }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
