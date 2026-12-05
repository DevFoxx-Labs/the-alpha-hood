import { guardPublicWrite, jsonError, PRIVATE_NO_STORE, userAgent } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { answerConsent, displayFromCredential } from "@/lib/pos/display";
import { displayCookie, displayDeps, posError } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-CUS-03 POST `{ askId, choices: { marketing_sms: true, … } }` — the customer's own answer on the tablet.
 * Screen cookie only; only the question currently open on THIS screen; 10 / min per screen. Ledger rows are written
 * with `source: "pos"`, `method: "customer_display"` and the tablet's IP / browser.
 */
export async function POST(request: Request) {
  const g = await guardPublicWrite(request, { name: "pos-screen-answer", limit: 20, windowMs: 60_000, maxBytes: 512 });
  if (!g.ok) return g.response;
  try {
    const deps = displayDeps();
    const d = await displayFromCredential(deps, displayCookie(request));
    const rl = await rateLimiter.hit(`pos-screen-answer:screen:${d.id}`, 10, 60_000);
    if (!rl.ok) return jsonError(429, "rate_limited", "Too many tries.", PRIVATE_NO_STORE);
    const body = asObject(g.body);
    rejectUnknownFields(body, ["askId", "choices"]);
    return Response.json(await answerConsent(deps, d, { askId: body.askId, choices: body.choices }, { ip: g.ip, userAgent: userAgent(request) }), { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return posError(error);
  }
}
