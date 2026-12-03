import { clientIp, jsonError } from "@/lib/http/guard";
import { commerceErrorResponse, privateJson, requireAccount } from "@/lib/http/commerce-http";
import { rateLimiter } from "@/lib/http/rate-limit";
import { resolveSales } from "@/lib/pos/sale-store";

/**
 * GET /api/account/store-bills — POS-BILL-04 / DPDP access: the signed-in customer's own bills from our stores
 * (bills where they proved their number at the counter). Only their own: the customer id comes from the session.
 */
export async function GET(request: Request) {
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const rl = await rateLimiter.hit(`store-bills:ip:${clientIp(request)}`, 60, 60_000);
  if (!rl.ok) return jsonError(429, "rate_limited", "Too many requests.");
  try {
    const bills = await resolveSales().list({ customerId: auth.customerId, limit: 200 });
    // The customer's view: the bill as printed, without register / shift / staff ids or the sale key.
    return privateJson({
      bills: bills.map((b) => ({ number: b.number, createdAt: b.createdAt, status: b.status, seller: b.seller, placeOfSupply: b.placeOfSupply, lines: b.lines, totals: b.totals, tenders: b.tenders.map((t) => ({ type: t.type, amount: t.amount })), cashierName: b.cashierName, buyer: b.buyer ?? null })),
    });
  } catch (error) {
    return commerceErrorResponse(error);
  }
}
