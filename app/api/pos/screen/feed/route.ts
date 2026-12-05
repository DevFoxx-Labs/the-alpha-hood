import { NextResponse } from "next/server";
import { clientIp, jsonError, PRIVATE_NO_STORE } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { PosAuthError } from "@/lib/pos/auth";
import { displayFeed, displayFromCredential } from "@/lib/pos/display";
import { clearDisplayCookie, displayCookie, displayDeps, posError } from "@/lib/pos/http";

/**
 * POS-M7a GET `?since=<version>` — the tablet's poll: what to show (only when it changed) and an open consent
 * question. Screen cookie only; 150 / min per screen and 300 / min per IP. An unpaired screen gets 401 and its
 * cookie is cleared.
 */
export async function GET(request: Request) {
  const ip = await rateLimiter.hit(`pos-screen-feed:ip:${clientIp(request)}`, 300, 60_000);
  if (!ip.ok) return jsonError(429, "rate_limited", "Too many requests.", PRIVATE_NO_STORE);
  try {
    const deps = displayDeps();
    const d = await displayFromCredential(deps, displayCookie(request));
    const rl = await rateLimiter.hit(`pos-screen-feed:screen:${d.id}`, 150, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many requests.", PRIVATE_NO_STORE);
    return Response.json(await displayFeed(deps, d, new URL(request.url).searchParams.get("since")), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    if (error instanceof PosAuthError && error.code === "not_enrolled") {
      const res = NextResponse.json({ error: { code: error.code, message: error.message } }, { status: 401, headers: PRIVATE_NO_STORE });
      clearDisplayCookie(res);
      return res;
    }
    return posError(error);
  }
}
