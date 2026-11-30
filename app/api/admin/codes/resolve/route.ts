import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { can } from "@/lib/admin/permissions";
import { dbStores } from "@/lib/db";
import { commerce } from "@/lib/commerce";
import { codeIndexFor, resolveCode } from "@/lib/codes/resolve";
import { jsonError } from "@/lib/http/guard";
import { rateLimiter } from "@/lib/http/rate-limit";
import { resolveLocations } from "@/lib/locations/store";
import { resolveStockLedger } from "@/lib/stock/ledger";
import { stockMatrix } from "@/lib/stock/service";
import { resolveTransfers } from "@/lib/stock/transfers";

/**
 * CODE-12 exact code lookup: GET `?code=` (`catalog.read` or `inventory.read`), rate-limited per staff member.
 * Returns what the code is (unit / colour / retired / unknown) with the product, size and stock per location.
 * The raw input is never echoed back or logged beyond the cleaned 64-character code.
 */
export async function GET(request: Request) {
  const auth = await requireStaff(request, "dashboard");
  if (!auth.ok) return auth.response;
  if (!can(auth.staff.role, "catalog.read") && !can(auth.staff.role, "inventory.read")) return jsonError(403, "forbidden", "You don't have access to this.");
  const rl = await rateLimiter.hit(`codes:staff:${auth.staff.id}`, 120, 60_000);
  if (!rl.ok) return jsonError(429, "rate_limited", "Too many lookups. Wait a moment.");
  const raw = new URL(request.url).searchParams.get("code") ?? "";
  const db = dbStores();
  const r = await resolveCode(codeIndexFor(process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null, commerce), raw.slice(0, 256));
  if (r.kind === "unknown") return privateJson({ result: r });
  const product = await commerce.getProductById(r.productId);
  const base = { result: r, product: product ? { id: product.id, title: product.title, sku: product.sku, colour: product.colour.name, handle: product.handle, sizes: product.sizes.map((s) => s.label), image: product.images[0]?.url ?? null } : null };
  if (!can(auth.staff.role, "inventory.read") || !product) return privateJson(base);
  const m = await stockMatrix({ commerce, locations: resolveLocations(), ledger: resolveStockLedger(), transfers: resolveTransfers(process.env, commerce.inventory) }, { search: product.id });
  const row = m.rows.find((x) => x.productId === product.id) ?? null;
  return privateJson({ ...base, stock: row ? { locations: m.locations, cells: row.cells, onlineAvailable: row.onlineAvailable, inTransit: row.inTransit } : null });
}
