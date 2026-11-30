import { audit } from "@/lib/admin/auth";
import { adminError, adminWrite, privateJson } from "@/lib/admin/http";
import { OpsError, setHold } from "@/lib/admin/ops";
import { can, type Permission } from "@/lib/admin/permissions";
import { ORDER_NUMBER_RE } from "@/lib/checkout/parse";
import { defaultDeps } from "@/lib/checkout/service";
import { jsonError } from "@/lib/http/guard";
import { advanceFulfilment, cancelOrder } from "@/lib/orders/lifecycle";
import { asObject, cleanText, rejectUnknownFields } from "@/lib/validation";
import { commerce } from "@/lib/commerce";
import { codeIndexFor } from "@/lib/codes/resolve";
import { describeMismatch, MatchInputError, matchScans, packScanRequired } from "@/lib/codes/match";
import { dbStores } from "@/lib/db";
import { resolveOrders } from "@/lib/orders/store";

const ACTIONS: Record<string, Permission> = {
  hold: "orders.write",
  release: "orders.write",
  cancel: "orders.write",
  packed: "orders.ship",
  shipped: "orders.ship",
  out_for_delivery: "orders.ship",
  delivered: "orders.ship",
  rto: "orders.ship",
};

/**
 * ADM-03 POST `{ action, reason?, scanned?, override? }` — each action needs its own permission; every call is audited.
 * CODE-41 pack check: `packed` with `scanned` (raw scans) is re-resolved on the server and must match the order lines
 * exactly (wrong piece / missing piece → 422). With PACK_SCAN_REQUIRED on, packing without scans needs
 * `orders.pack_override` and an `override` reason.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/admin/orders/[number]/action">) {
  const w = await adminWrite(request, "orders.read", "order-action", 32_768);
  if (!w.ok) return w.response;
  const { number } = await params;
  if (!ORDER_NUMBER_RE.test(number)) return jsonError(404, "not_found", "Order not found.");
  try {
    const input = asObject(w.body);
    rejectUnknownFields(input, ["action", "reason", "scanned", "override"]);
    const action = typeof input.action === "string" ? input.action : "";
    const permission = ACTIONS[action];
    if (!permission) return jsonError(422, "invalid_input", "Unknown action.");
    if (!can(w.staff.role, permission)) return jsonError(403, "forbidden", "You don't have access to this.");
    const needsReason = action === "hold" || action === "cancel";
    const reason = needsReason ? cleanText(input.reason, "Reason", { min: 3, max: 200 }) : "";

    // CODE-41: the pack check (before anything changes).
    const pack: Record<string, string | number | boolean> = {};
    if (action === "packed") {
      const order = await resolveOrders().get(number);
      if (!order) return jsonError(404, "not_found", "Order not found.");
      if (input.scanned !== undefined) {
        const db = dbStores();
        const index = codeIndexFor(process.env.COMMERCE_PROVIDER === "own" && db ? db.catalog : null, commerce);
        const m = await matchScans(index, order.lines.map((l) => ({ lineId: l.lineId, productId: l.productId, size: l.size, quantity: l.quantity })), input.scanned);
        if (!m.ok) {
          await audit(w, "order.pack_mismatch", number, { missing: m.missing.length, wrong: m.extra.length });
          const title = (id: string) => {
            const l = order.lines.find((x) => x.lineId === id);
            return l ? `${l.title} ${l.colour} ${l.size}` : id;
          };
          return jsonError(422, "pack_mismatch", `The scanned pieces don't match this order — ${describeMismatch(m, title)}.`);
        }
        pack.scanned = order.lines.reduce((n, l) => n + l.quantity, 0);
      } else if (packScanRequired()) {
        if (!can(w.staff.role, "orders.pack_override")) return jsonError(422, "scan_required", "Scan every piece before packing.");
        pack.override = cleanText(input.override, "Override reason", { min: 5, max: 200 });
      }
    } else if (input.scanned !== undefined || input.override !== undefined) {
      return jsonError(422, "invalid_input", "Scans are only for packing.");
    }

    let result: unknown;
    if (action === "hold" || action === "release") {
      result = (await setHold(number, action === "hold", w.staff.email, reason))?.hold ?? null;
    } else if (action === "cancel") {
      const o = await cancelOrder(defaultDeps(), null, number, new Date(), { staff: w.staff.id, reason });
      result = o.fulfilment;
    } else {
      const o = await advanceFulfilment(defaultDeps(), number, action as "packed");
      result = o.fulfilment;
    }
    await audit(w, `order.${action}`, number, { ...(reason ? { reason } : {}), ...pack });
    return privateJson({ ok: true, result });
  } catch (error) {
    if (error instanceof OpsError) return jsonError(error.status, error.code, error.message);
    if (error instanceof MatchInputError) return jsonError(422, "invalid_input", error.message);
    return adminError(error);
  }
}
