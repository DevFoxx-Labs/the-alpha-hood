import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { recordDeposit } from "@/lib/pos/deposits";
import { depositDeps, deviceCookie, posError, sessionCookie } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-SHIFT-04. GET → this store's recent bank deposits. POST `{ businessDate, depositedOn, amount, bank, slipNo, note? }`
 * → records a deposit (once per slip number per store). Store leads only (`pos.reports`); same-origin; 10 / min.
 */
export async function GET(request: Request) {
  const device = deviceCookie(request);
  const session = sessionCookie(request);
  try {
    const deps = depositDeps();
    const ctx = await posContext(deps.pos, device, session, "pos.reports");
    return Response.json({ deposits: await deps.deposits.list({ storeCode: ctx.storeCode, limit: 30 }) }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}

export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-deposit", limit: 20, windowMs: 60_000, maxBytes: 1_024 });
  if (!g.ok) return g.response;
  try {
    const deps = depositDeps();
    const ctx = await posContext(deps.pos, deviceCookie(request), sessionCookie(request), "pos.reports");
    const rl = await rateLimiter.hit(`pos-deposit:device:${ctx.device.id}`, 10, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["businessDate", "depositedOn", "amount", "bank", "slipNo", "note"]);
    const d = await recordDeposit(deps, ctx, { businessDate: body.businessDate, depositedOn: body.depositedOn, amount: body.amount, bank: body.bank, slipNo: body.slipNo, note: body.note });
    return Response.json({ deposit: d }, { status: 201, headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
