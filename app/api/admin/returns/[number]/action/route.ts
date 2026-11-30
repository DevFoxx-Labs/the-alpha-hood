import { returnDeps } from "@/lib/account/service";
import { audit } from "@/lib/admin/auth";
import { adminError, adminWrite, privateJson } from "@/lib/admin/http";
import { commerce } from "@/lib/commerce";
import { describeMismatch, MatchInputError, matchScans, returnScanRequired } from "@/lib/codes/match";
import { codeIndexFor } from "@/lib/codes/resolve";
import { dbStores } from "@/lib/db";
import { jsonError } from "@/lib/http/guard";
import { resolveOrders } from "@/lib/orders/store";
import { advanceReturn, resolveReturns } from "@/lib/returns/service";
import { asObject, rejectUnknownFields } from "@/lib/validation";

const STEPS = ["picked_up", "qc_passed", "qc_failed"] as const;

/**
 * ADM-04 / RET-04 POST `{ to, scanned? }` — pickup and quality check. QC pass settles the return (refund / credit /
 * exchange). CODE-43: with `scanned` (raw scans) the pieces must match the return's items exactly — a wrong item is
 * refused (422), recorded as `return.item_mismatch`, and nothing is refunded. With RETURN_SCAN_REQUIRED on, QC pass
 * needs the scans.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/admin/returns/[number]/action">) {
  const w = await adminWrite(request, "returns.qc", "return-action", 32_768);
  if (!w.ok) return w.response;
  const { number } = await params;
  if (!/^RT[0-9A-F]{10}$/.test(number)) return jsonError(404, "not_found", "Return not found.");
  try {
    const input = asObject(w.body);
    rejectUnknownFields(input, ["to", "scanned"]);
    const to = STEPS.find((s) => s === input.to);
    if (!to) return jsonError(422, "invalid_input", "Unknown step.");
    const r = await resolveReturns().get(number);
    if (!r) return jsonError(404, "not_found", "Return not found.");
    const order = await resolveOrders().get(r.orderNumber);

    let scanned = 0;
    if (to === "qc_passed") {
      if (input.scanned !== undefined) {
        const expected = r.items.flatMap((it) => {
          const l = order?.lines.find((x) => x.lineId === it.lineId);
          return l ? [{ lineId: it.lineId, productId: l.productId, size: l.size, quantity: it.quantity }] : [];
        });
        const db = dbStores();
        const m = await matchScans(codeIndexFor(process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null, commerce), expected, input.scanned);
        if (!m.ok) {
          await audit(w, "return.item_mismatch", number, { order: r.orderNumber, missing: m.missing.length, wrong: m.extra.length });
          const title = (id: string) => {
            const l = order?.lines.find((x) => x.lineId === id);
            return l ? `${l.title} ${l.colour} ${l.size}` : id;
          };
          return jsonError(422, "item_mismatch", `Item mismatch — ${describeMismatch(m, title)}. Nothing was refunded; check the parcel, or fail QC.`);
        }
        scanned = expected.reduce((n, e) => n + e.quantity, 0);
      } else if (returnScanRequired()) {
        return jsonError(422, "scan_required", "Scan the returned pieces before passing QC.");
      }
    } else if (input.scanned !== undefined) {
      return jsonError(422, "invalid_input", "Scans are only for the QC pass.");
    }

    const updated = await advanceReturn(await returnDeps(order?.lines.map((l) => l.productId) ?? []), number, to);
    await audit(w, `return.${to}`, number, { order: r.orderNumber, payable: r.amounts.payable, ...(scanned ? { scanned } : {}) });
    return privateJson({ status: updated?.status });
  } catch (error) {
    if (error instanceof MatchInputError) return jsonError(422, "invalid_input", error.message);
    return adminError(error);
  }
}
