import { audit, requireStaff } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { commerce } from "@/lib/commerce";
import { resolveLocations } from "@/lib/locations/store";
import { stockError } from "@/lib/stock/http";
import { codeIndexFor, resolveCode } from "@/lib/codes/resolve";
import { dbStores } from "@/lib/db";
import { resolveStockLedger } from "@/lib/stock/ledger";
import { resolveTransfers } from "@/lib/stock/transfers";
import { changeStoreStock, stockMatrix } from "@/lib/stock/service";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * Stock by location (INV-01/02, HQ-12).
 * GET `?q=&location=&low=1` (`inventory.read`): product × size × location, totals, what the website can sell.
 * POST (`inventory.write`, audited) `{ locationId, productId, reason, quantities, note, requestId }`: receive /
 * count / damage / found at a store or outlet. WH-01 is refused here (Admin → Inventory, through checkout's rules).
 */
const deps = () => ({ commerce, locations: resolveLocations(), ledger: resolveStockLedger(), transfers: resolveTransfers(process.env, commerce.inventory) });

export async function GET(request: Request) {
  const auth = await requireStaff(request, "inventory.read");
  if (!auth.ok) return auth.response;
  const p = new URL(request.url).searchParams;
  const location = p.get("location") ?? "";
  try {
    // CODE-44: a scanned / typed code jumps straight to its product (exact); anything else is a text search.
    let search = (p.get("q") ?? "").slice(0, 80);
    if (search) {
      const db = dbStores();
      const r = await resolveCode(codeIndexFor(process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null, commerce), search);
      if (r.kind === "unit" || r.kind === "colour" || r.kind === "retired") search = r.productId;
    }
    return privateJson(await stockMatrix(deps(), { search, location: /^[A-Z]{2,4}-\d{2}$/.test(location) ? location : undefined, lowOnly: p.get("low") === "1" }));
  } catch (error) {
    return stockError(error);
  }
}

export async function POST(request: Request) {
  const w = await adminWrite(request, "inventory.write", "stock", 4_096);
  if (!w.ok) return w.response;
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["locationId", "productId", "reason", "quantities", "note", "requestId"]);
    const r = await changeStoreStock(deps(), body as never, w.staff.id);
    if (r.applied) {
      await audit(w, "stock.change", `stock:${r.location}:${String(body.productId).slice(0, 64)}`, {
        reason: String(body.reason),
        lines: r.lines.map((l) => `${l.size}${l.delta > 0 ? "+" : ""}${l.delta}`).join(",").slice(0, 300),
      });
    }
    return privateJson({ ok: true, applied: r.applied });
  } catch (error) {
    return stockError(error);
  }
}
