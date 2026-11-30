import { audit } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { commerce } from "@/lib/commerce";
import { codeIndexFor } from "@/lib/codes/resolve";
import { dbStores } from "@/lib/db";
import { resolveLocations } from "@/lib/locations/store";
import { stockError } from "@/lib/stock/http";
import { resolveStockLedger } from "@/lib/stock/ledger";
import { postCount, previewCount } from "@/lib/stock/scan-ops";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * CODE-52 stock count by scan (`inventory.write`). POST `{ locationId, scanned, zeroUnscanned?, preview: true }` →
 * system vs counted (nothing moves). POST `{ …, note, requestId }` → posts `count` movements for every changed unit
 * (audited; idempotent per requestId). Rack labels (`MUM-01/R03`) in the scans group the count.
 */
export async function POST(request: Request) {
  const w = await adminWrite(request, "inventory.write", "stock-count", 131_072);
  if (!w.ok) return w.response;
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["locationId", "scanned", "zeroUnscanned", "preview", "note", "requestId"]);
    const db = dbStores();
    const deps = { commerce, locations: resolveLocations(), ledger: resolveStockLedger(), index: codeIndexFor(process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null, commerce) };
    if (body.preview === true) return privateJson(await previewCount(deps, body as never));
    const r = await postCount(deps, body as never, w.staff.id);
    if (r.applied) await audit(w, "stock.count", `stock:${r.location}`, { changed: r.changed, counted: r.lines.reduce((n, l) => n + l.counted, 0), variance: r.lines.reduce((n, l) => n + (l.counted - l.system), 0) });
    return privateJson(r);
  } catch (error) {
    return stockError(error);
  }
}
