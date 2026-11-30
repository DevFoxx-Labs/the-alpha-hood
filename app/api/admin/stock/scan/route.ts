import { audit } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { commerce } from "@/lib/commerce";
import { codeIndexFor } from "@/lib/codes/resolve";
import { dbStores } from "@/lib/db";
import { resolveLocations } from "@/lib/locations/store";
import { stockError } from "@/lib/stock/http";
import { resolveStockLedger } from "@/lib/stock/ledger";
import { scanStoreChange } from "@/lib/stock/scan-ops";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * CODE-51 POST `{ locationId, reason: receive | found | damage, scanned, note, requestId }` (`inventory.write`,
 * audited): stock change at a location by scan. Stores → the store ledger; WH-01 → only "receive", through the
 * checkout inventory. Idempotent per requestId.
 */
export async function POST(request: Request) {
  const w = await adminWrite(request, "inventory.write", "stock-scan", 65_536);
  if (!w.ok) return w.response;
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["locationId", "reason", "scanned", "note", "requestId"]);
    const db = dbStores();
    const deps = { commerce, locations: resolveLocations(), ledger: resolveStockLedger(), index: codeIndexFor(process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null, commerce) };
    const r = await scanStoreChange(deps, body as never, w.staff.id);
    if (r.applied) await audit(w, "stock.scan", `stock:${r.location}`, { reason: String(body.reason), units: r.units, total: r.total });
    return privateJson(r);
  } catch (error) {
    return stockError(error);
  }
}
