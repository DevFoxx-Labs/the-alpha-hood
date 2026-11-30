import { NextResponse } from "next/server";
import { commerce } from "@/lib/commerce";
import { resolveProductLink } from "@/lib/codes/public-link";
import { codeIndexFor } from "@/lib/codes/resolve";
import { dbStores } from "@/lib/db";
import { clientIp } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";

/**
 * GET /q/{code} — CODE-60 short product link from a tag's QR (colour SKU or size SKU). Public: rate-limited per IP,
 * no cookies, no tracking (the product page's own consent rules apply after the redirect), `noindex`.
 * Only paths on this site are returned (no open redirect). The QR holds no personal data.
 */
const HEADERS = {
  "X-Robots-Tag": "noindex",
  // Short shared cache; browsers revalidate (a 308 is otherwise kept forever, and the target can change).
  "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=3600",
  "Referrer-Policy": "no-referrer",
};

const lost = () =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Link not found · The Alpha Hood</title><style>body{font-family:Inter,Arial,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;text-align:center;color:#111}a{display:inline-block;margin:6px;padding:12px 20px;border:1px solid #111;color:#111;text-decoration:none;font-weight:700;letter-spacing:.08em;text-transform:uppercase;font-size:12px}a.p{background:#111;color:#fff}</style></head><body><main><h1>THIS TAG'S LINK ISN'T ACTIVE</h1><p>The piece may have sold out or moved. Find it in the store.</p><a class="p" href="/">Shop the store</a><a href="/search">Search</a></main></body></html>`,
    { status: 404, headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=0, s-maxage=60" } },
  );

export async function GET(request: Request, ctx: RouteContext<"/q/[code]">) {
  const rl = await rateLimiter.hit(`q:ip:${clientIp(request)}`, 60, 60_000);
  if (!rl.ok) return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60", "X-Robots-Tag": "noindex", "Cache-Control": "no-store" } });
  const { code } = await ctx.params;
  if (code.length > 128) return lost();
  const db = dbStores();
  const own = process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null;
  try {
    const r = await resolveProductLink({ commerce, index: codeIndexFor(own, commerce), catalog: own }, code);
    if (r.status === 404) return lost();
    return NextResponse.redirect(new URL(r.location, new URL(request.url).origin), { status: r.status, headers: HEADERS });
  } catch {
    // The store isn't available (no backend): send the shopper home rather than an error page.
    return NextResponse.redirect(new URL("/", new URL(request.url).origin), { status: 302, headers: { ...HEADERS, "Cache-Control": "no-store" } });
  }
}
