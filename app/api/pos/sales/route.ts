import { PRIVATE_NO_STORE } from "@/lib/http/guard";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, saleDeps, sessionCookie } from "@/lib/pos/http";
import { shiftSales } from "@/lib/pos/sale";

/** POS-BILL-05/07 GET — bills of this register's open shift (for reprint / void). `pos.tender` at this store. */
export async function GET(request: Request) {
  const device = deviceCookie(request);
  const session = sessionCookie(request);
  try {
    const deps = saleDeps();
    const ctx = await posContext(deps, device, session, "pos.tender");
    return Response.json({ sales: await shiftSales(deps, ctx) }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
