import { PRIVATE_NO_STORE } from "@/lib/http/guard";
import { posContext } from "@/lib/pos/auth";
import { deviceCookie, posError, sessionCookie, shiftDeps } from "@/lib/pos/http";
import { shiftX } from "@/lib/pos/shifts";

/**
 * POS-SHIFT-03 GET — X report of this register's open shift (expected cash included). Store leads only
 * (`pos.reports`): a cashier who saw the expected total could "count" to it.
 */
export async function GET(request: Request) {
  const device = deviceCookie(request);
  const session = sessionCookie(request);
  try {
    const deps = shiftDeps();
    const ctx = await posContext(deps, device, session, "pos.reports");
    return Response.json({ x: await shiftX(deps, ctx) }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
