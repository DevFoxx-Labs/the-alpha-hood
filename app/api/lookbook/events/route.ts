import { CONSENT_COOKIE, parseChoice, readCookie } from "@/lib/consent/cookie";
import { guardPublicWrite } from "@/lib/http/guard";
import { NOTICES } from "@/lib/legal";
import { parseLookbookEvent, recordLookbookEvent } from "@/lib/cms/lookbook-stats";

/**
 * POST /api/lookbook/events `{ layout, look, kind }` — LB-D4 runway lookbook counts (view / piece / add / share /
 * save). Same-origin, rate-limited, tiny body. Counted only when the visitor's `ah_consent` cookie says yes to
 * analytics under the current Cookie Policy — the browser checks first, the server checks again. Always 204: the
 * caller learns nothing about what was kept. No personal data is stored (lib/cms/lookbook-stats.ts).
 */
export async function POST(request: Request) {
  const guard = await guardPublicWrite(request, { name: "lookbook-events", limit: 120, windowMs: 10 * 60_000, maxBytes: 160 });
  if (!guard.ok) return guard.response;
  const choice = parseChoice(readCookie(request.headers.get("cookie"), CONSENT_COOKIE), NOTICES.cookies.version);
  if (choice?.analytics === true) {
    const event = parseLookbookEvent(guard.body);
    if (event) await recordLookbookEvent(event);
  }
  return new Response(null, { status: 204 });
}
