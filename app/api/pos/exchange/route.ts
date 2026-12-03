import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, returnDeps, sessionCookie } from "@/lib/pos/http";
import { exchange } from "@/lib/pos/returns";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-RET-02 POST `{ saleId, key, lines, reason, newLines, tenders?, customer?, approver?, machineRefunded? }` →
 * credit note (exchange credit) + the new bill paid with it (and `tenders` for any difference). The same key repeats
 * safely. `pos.return_receipt` + the sale itself needs `pos.tender`; same-origin; 20 / min per register.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-exchange", limit: 40, windowMs: 60_000, maxBytes: 8_192 });
  if (!g.ok) return g.response;
  try {
    const deps = returnDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.return_receipt");
    await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.tender");
    const rl = await rateLimiter.hit(`pos-exchange:device:${ctx.device.id}`, 20, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["saleId", "key", "lines", "reason", "newLines", "tenders", "customer", "approver", "machineRefunded"]);
    const r = await exchange(deps, ctx, { saleId: body.saleId, key: body.key, lines: body.lines, reason: body.reason, newLines: body.newLines, tenders: body.tenders, customer: body.customer, approver: body.approver, machineRefunded: body.machineRefunded });
    return Response.json(r, { status: r.replay ? 200 : 201, headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
