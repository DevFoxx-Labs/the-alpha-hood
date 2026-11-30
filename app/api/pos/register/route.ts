import { clientIp, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { deviceFromCredential, staffForDevice } from "@/lib/pos/auth";
import { deviceCookie, posDeps, posError } from "@/lib/pos/http";

/**
 * GET — this register (store, name) and the people who can sign in on it (first names + role; no hashes, nobody from
 * other stores). Needs the device cookie; 60 / min per IP.
 */
export async function GET(request: Request) {
  const rl = await rateLimiter.hit(`pos-register:ip:${clientIp(request)}`, 60, 60_000);
  if (!rl.ok) return jsonError(429, "rate_limited", "Too many requests.");
  const credential = deviceCookie(request);
  try {
    const deps = posDeps();
    const device = await deviceFromCredential(deps, credential);
    return Response.json({ register: { name: device.name, storeCode: device.storeCode }, staff: await staffForDevice(deps, device) }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
