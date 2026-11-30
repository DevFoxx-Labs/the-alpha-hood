import { commerce } from "@/lib/commerce";
import { codeIndexFor } from "@/lib/codes/resolve";
import { dbStores } from "@/lib/db";
import { jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { resolveLocations } from "@/lib/locations/store";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posDeps, posError, sessionCookie } from "@/lib/pos/http";
import { posLookup } from "@/lib/pos/lookup";
import { resolveStockLedger } from "@/lib/stock/ledger";
import { resolveTransfers } from "@/lib/stock/transfers";

/**
 * CODE-53 / POS-SALE-01 GET `?code=` — a scanned tag at THIS register's store: the unit, price (display only) and
 * stock here / other stores / online. Signed-in POS staff with `pos.lookup` (store-scoped); 240 / min per register.
 */
export async function GET(request: Request) {
  // Read the request outside try: Next's "dynamic" signal from request.headers must not be caught as an error.
  const device = deviceCookie(request);
  const session = sessionCookie(request);
  const raw = (new URL(request.url).searchParams.get("code") ?? "").slice(0, 256);
  try {
    const ctx = await posContext(posDeps(), device, session, "pos.lookup");
    const rl = await rateLimiter.hit(`pos-lookup:device:${ctx.device.id}`, 240, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many lookups. Wait a moment.");
    const db = dbStores();
    const index = codeIndexFor(process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null, commerce);
    const result = await posLookup({ commerce, locations: resolveLocations(), ledger: resolveStockLedger(), transfers: resolveTransfers(process.env, commerce.inventory), index }, ctx.storeCode, raw);
    return Response.json({ result }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
