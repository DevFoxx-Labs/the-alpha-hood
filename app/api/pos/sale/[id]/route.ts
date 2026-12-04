import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, saleDeps, sessionCookie } from "@/lib/pos/http";
import { reprintSale, voidSale } from "@/lib/pos/sale";
import { alertLater } from "@/lib/pos/alerts";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POST `{ action: "reprint" }` — POS-BILL-05: the bill again as "DUPLICATE COPY"; every reprint is recorded.
 * POST `{ action: "void", reason, approver?, machineVoided? }` — POS-BILL-07: same register + open shift, ≤ 60 min,
 * a store lead (or a lead's PIN); stock back + cash out in one transaction; the number stays, marked VOID.
 * `pos.tender` at this store; same-origin; 20 / min per register.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/pos/sale/[id]">) {
  const g = await guardPublicWrite(request, { name: "pos-sale-action", limit: 40, windowMs: 60_000, maxBytes: 1_024 });
  if (!g.ok) return g.response;
  const { id } = await params;
  try {
    const deps = saleDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.tender");
    const rl = await rateLimiter.hit(`pos-sale-action:device:${ctx.device.id}`, 20, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["action", "reason", "approver", "machineVoided"]);
    if (body.action === "reprint") return Response.json({ sale: await reprintSale(deps, ctx, id), duplicate: true }, { headers: PRIVATE_NO_STORE });
    if (body.action === "void") {
      const sale = await voidSale(deps, ctx, { id, reason: body.reason, approver: body.approver, machineVoided: body.machineVoided });
      alertLater("void", ctx.storeCode, { id: ctx.staff.id, name: ctx.staff.name });
      return Response.json({ sale }, { headers: PRIVATE_NO_STORE });
    }
    return jsonError(422, "invalid_input", "Unknown action.", PRIVATE_NO_STORE);
  } catch (error) {
    return posError(error);
  }
}
