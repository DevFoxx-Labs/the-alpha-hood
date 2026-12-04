import { PRIVATE_NO_STORE } from "@/lib/http/guard";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, inventoryDeps, posError, sessionCookie } from "@/lib/pos/http";
import { lowStockHere, storeTransfers } from "@/lib/pos/inventory";

/** POS-STK-04/07 GET — this store's transfers (in / out) and low stock with refill suggestions. Store lead (`pos.stock`). */
export async function GET(request: Request) {
  const device = deviceCookie(request);
  const session = sessionCookie(request);
  try {
    const deps = inventoryDeps();
    const ctx = await posContext(deps.pos, device, session, "pos.stock");
    const [transfers, low] = await Promise.all([storeTransfers(deps, ctx), lowStockHere(deps, ctx)]);
    return Response.json({ transfers, low }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
