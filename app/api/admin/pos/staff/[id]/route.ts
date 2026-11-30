import { audit } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { jsonError } from "@/lib/http/guard";
import { changePosStaff, POS_STAFF_ID_RE } from "@/lib/pos/auth";
import { posDeps, posError, posStaffView } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POST `{ action: "disable" | "enable" | "unlock" | "reset_pin" | "assign", assignments? }` (`pos.manage`, audited).
 * Every change ends the person's register sessions at once (POS-AUTH-05). reset_pin returns a new one-time setup
 * code (shown once).
 */
const ACTIONS = ["disable", "enable", "unlock", "reset_pin", "assign"] as const;

export async function POST(request: Request, { params }: RouteContext<"/api/admin/pos/staff/[id]">) {
  const w = await adminWrite(request, "pos.manage", "pos-staff", 2_048);
  if (!w.ok) return w.response;
  const { id } = await params;
  if (!POS_STAFF_ID_RE.test(id)) return jsonError(404, "not_found", "Staff member not found.");
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["action", "assignments"]);
    const action = ACTIONS.find((a) => a === body.action);
    if (!action) return jsonError(422, "invalid_input", "Unknown action.");
    const r = await changePosStaff(posDeps(), id, action === "assign" ? { action, assignments: body.assignments } : { action });
    await audit(w, `pos.staff_${action}`, `pos-staff:${id}`, action === "assign" ? { stores: r.staff.assignments.map((a) => `${a.storeCode}:${a.role}`).join(",") } : {});
    return privateJson({ staff: posStaffView(r.staff), ...(r.setupCode ? { setupCode: r.setupCode } : {}) });
  } catch (error) {
    return posError(error);
  }
}
