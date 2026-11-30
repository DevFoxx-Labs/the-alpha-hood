import { audit } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { resolveAlerts, sweepAlerts } from "@/lib/alerts/service";
import { commerce } from "@/lib/commerce";
import { codeIndexFor } from "@/lib/codes/resolve";
import { dbStores } from "@/lib/db";
import { stockError } from "@/lib/stock/http";
import { receiveAtWarehouse } from "@/lib/stock/receive";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * CODE-42 POST `{ codes: string[], note, requestId }` (`inventory.write`, audited): receive scanned pieces into WH-01.
 * Idempotent per `requestId` (one per batch on the screen). "Notify me" alerts are swept for restocked products.
 */
export async function POST(request: Request) {
  const w = await adminWrite(request, "inventory.write", "receive", 32_768);
  if (!w.ok) return w.response;
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["codes", "note", "requestId"]);
    const db = dbStores();
    const index = codeIndexFor(process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null, commerce);
    const r = await receiveAtWarehouse({ commerce, index }, { codes: body.codes, note: body.note, requestId: body.requestId }, w.staff.id);
    await audit(w, "inventory.receive", `receive:${String(body.requestId).slice(0, 36)}`, { units: r.total, lines: r.lines.length });
    for (const pid of new Set(r.lines.map((l) => l.productId))) await sweepAlerts({ commerce, alerts: resolveAlerts() }, pid).catch(() => 0);
    return privateJson(r);
  } catch (error) {
    return stockError(error);
  }
}
