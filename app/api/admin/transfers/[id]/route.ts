import { audit, requireStaff } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { resolveAlerts, sweepAlerts } from "@/lib/alerts/service";
import { commerce } from "@/lib/commerce";
import { jsonError } from "@/lib/http/guard";
import { DEFAULT_WAREHOUSE_CODE } from "@/lib/locations/types";
import { resolveLocations } from "@/lib/locations/store";
import { stockError } from "@/lib/stock/http";
import { cancelTransfer, dispatchTransfer, receiveTransfer, resolveTransfers, TRANSFER_ID_RE } from "@/lib/stock/transfers";
import { asObject, rejectUnknownFields } from "@/lib/validation";
import { codeIndexFor } from "@/lib/codes/resolve";
import { dbStores } from "@/lib/db";

/**
 * One transfer. GET (`inventory.read`). POST (`inventory.write`, audited)
 * `{ action: "dispatch" | "receive" | "cancel", version, received?, note }` — `version` is the one on screen;
 * already done / changed by someone else → 409 (reload).
 */
const deps = () => {
  const db = dbStores();
  return { commerce, locations: resolveLocations(), transfers: resolveTransfers(process.env, commerce.inventory), index: codeIndexFor(process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null, commerce) };
};

export async function GET(request: Request, { params }: RouteContext<"/api/admin/transfers/[id]">) {
  const auth = await requireStaff(request, "inventory.read");
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!TRANSFER_ID_RE.test(id)) return jsonError(404, "not_found", "Transfer not found.");
  try {
    const t = await deps().transfers.get(id);
    if (!t) return jsonError(404, "not_found", "Transfer not found.");
    const titles: Record<string, string> = {};
    for (const pid of new Set(t.lines.map((l) => l.productId))) titles[pid] = (await commerce.getProductById(pid))?.title ?? pid;
    return privateJson({ transfer: t, titles });
  } catch (error) {
    return stockError(error);
  }
}

export async function POST(request: Request, { params }: RouteContext<"/api/admin/transfers/[id]">) {
  const w = await adminWrite(request, "inventory.write", "transfers", 32_768);
  if (!w.ok) return w.response;
  const { id } = await params;
  if (!TRANSFER_ID_RE.test(id)) return jsonError(404, "not_found", "Transfer not found.");
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["action", "version", "received", "note", "scanned"]);
    const input = { id, version: body.version, note: body.note, ...(body.scanned !== undefined ? { scanned: body.scanned } : {}) };
    const t =
      body.action === "dispatch"
        ? await dispatchTransfer(deps(), input, w.staff.id)
        : body.action === "receive"
          ? await receiveTransfer(deps(), { ...input, ...(body.received !== undefined ? { received: body.received } : {}) }, w.staff.id)
          : body.action === "cancel"
            ? await cancelTransfer(deps(), input, w.staff.id)
            : undefined;
    if (t === undefined) return jsonError(422, "invalid_input", "Unknown action.");
    if (t === null) return jsonError(409, "stale", "This transfer was already updated. Reload to see where it is.");
    await audit(w, `transfer.${String(body.action)}`, `transfer:${id}`, {
      number: t.number,
      from: t.fromCode,
      to: t.toCode,
      ...(body.action === "receive" ? { short: t.lines.reduce((n, l) => n + l.qty - (l.received ?? 0), 0) } : {}),
    });
    // PDP-10: stock arriving in the online warehouse may make "notify me" alerts due (each fires once).
    if (body.action === "receive" && t.toCode === DEFAULT_WAREHOUSE_CODE) {
      for (const pid of new Set(t.lines.filter((l) => (l.received ?? 0) > 0).map((l) => l.productId))) await sweepAlerts({ commerce, alerts: resolveAlerts() }, pid).catch(() => 0);
    }
    return privateJson({ transfer: t });
  } catch (error) {
    return stockError(error);
  }
}
