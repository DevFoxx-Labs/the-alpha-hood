import { jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, returnDeps, sessionCookie } from "@/lib/pos/http";
import { findBill } from "@/lib/pos/returns";

/**
 * POS-RET-01 GET `?number=` — a bill of THIS store (scanned from the receipt barcode or typed) with what can still
 * come back. `pos.return_receipt`; 60 / min per register (no bill-number guessing across stores: other stores → 404).
 */
export async function GET(request: Request) {
  const device = deviceCookie(request);
  const session = sessionCookie(request);
  const number = (new URL(request.url).searchParams.get("number") ?? "").slice(0, 20);
  try {
    const deps = returnDeps();
    const ctx = await posContext(deps, device, session, "pos.return_receipt");
    const rl = await rateLimiter.hit(`pos-bill:device:${ctx.device.id}`, 60, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many lookups. Wait a moment.");
    return Response.json(await findBill(deps, ctx, number), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
