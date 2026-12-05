import { isReservedKey } from "@/lib/pos/sale-types";
import { guardPublicWrite, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, saleDeps, sessionCookie } from "@/lib/pos/http";
import { completeSale } from "@/lib/pos/sale";
import { alertLater } from "@/lib/pos/alerts";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-PAY-01/03/04/06/07 + POS-BILL-01/02 POST `{ key, lines, tenders }` → completes the sale: priced again on the
 * server, tenders must cover it exactly, then stock + bill number + drawer in one transaction. The same `key`
 * returns the same bill (200, `replay: true`) — a network retry never makes a second bill.
 * `pos.tender` at this store; same-origin; 30 / min per register.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-sale", limit: 60, windowMs: 60_000, maxBytes: 8_192 });
  if (!g.ok) return g.response;
  try {
    const deps = saleDeps();
    const ctx = await posContext(deps, deviceCookie(request), sessionCookie(request), "pos.tender");
    const rl = await rateLimiter.hit(`pos-sale:device:${ctx.device.id}`, 30, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries. Wait a moment.");
    const body = asObject(g.body);
    rejectUnknownFields(body, ["key", "lines", "tenders", "customer", "buyer", "coupon", "adjustments", "approver", "spendToken", "staffPurchase"]);
    // Gift cards are bearer codes: limit tries per register (stops code guessing at the counter).
    if (Array.isArray(body.tenders) && body.tenders.some((t) => t && typeof t === "object" && (t as { type?: unknown }).type === "gift_card")) {
      const gift = await rateLimiter.hit(`pos-gift:device:${ctx.device.id}`, 20, 60 * 60_000);
      if (!gift.ok) return jsonError(429, "rate_limited", "Too many gift card tries on this register. Wait an hour.");
    }
    // M7e: server-made keys (exchange documents) can't be sent by the register.
    if (isReservedKey(body.key)) return jsonError(422, "invalid_input", "Missing key. Reload the register.", PRIVATE_NO_STORE);
    const { sale, replay } = await completeSale(deps, ctx, { key: body.key, lines: body.lines, tenders: body.tenders, customer: body.customer, buyer: body.buyer, coupon: body.coupon, adjustments: body.adjustments, approver: body.approver, spendToken: body.spendToken, staffPurchase: body.staffPurchase });
    if (!replay && sale.manual) alertLater("discount", ctx.storeCode, { id: ctx.staff.id, name: ctx.staff.name });
    return Response.json({ sale, replay }, { status: replay ? 200 : 201, headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
