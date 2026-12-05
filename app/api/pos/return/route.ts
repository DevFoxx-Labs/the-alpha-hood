import { isReservedKey } from "@/lib/pos/sale-types";
import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, returnDeps, sessionCookie } from "@/lib/pos/http";
import { createReturn } from "@/lib/pos/returns";
import { alertLater } from "@/lib/pos/alerts";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-RET-01/03/04/06 POST `{ saleId, key, lines: [{ line, qty, condition }], reason, to, approver?, machineRefunded? }`
 * → the return + GST credit note. The same key returns the same credit note. `pos.return_receipt`; same-origin;
 * 20 / min per register.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-return", limit: 40, windowMs: 60_000, maxBytes: 4_096 });
  if (!g.ok) return g.response;
  try {
    const deps = returnDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.return_receipt");
    const rl = await rateLimiter.hit(`pos-return:device:${ctx.device.id}`, 20, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["saleId", "key", "lines", "reason", "to", "approver", "machineRefunded"]);
    // M7e: server-made keys (exchange documents) can't be sent by the register.
    if (isReservedKey(body.key)) return jsonError(422, "invalid_input", "Missing key. Reload the register.", PRIVATE_NO_STORE);
    const { ret, replay } = await createReturn(deps, ctx, { saleId: body.saleId, key: body.key, lines: body.lines, reason: body.reason, to: body.to, approver: body.approver, machineRefunded: body.machineRefunded });
    if (!replay) alertLater("return", ctx.storeCode, { id: ctx.staff.id, name: ctx.staff.name });
    return Response.json({ ret, replay }, { status: replay ? 200 : 201, headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
