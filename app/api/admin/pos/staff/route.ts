import { audit, requireStaff } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { createPosStaff } from "@/lib/pos/auth";
import { posDeps, posError, posStaffView } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS staff (separate from admin accounts). GET (`pos.manage`): people with their stores and PIN state (never the
 * hash). POST (`pos.manage`, audited) `{ name, assignments: [{ storeCode, role }] }` → the person + a one-time
 * setup code (shown once, 24 h) they use on a register to choose their own PIN.
 */

export async function GET(request: Request) {
  const auth = await requireStaff(request, "pos.manage");
  if (!auth.ok) return auth.response;
  try {
    return privateJson({ staff: (await posDeps().store.listStaff()).map(posStaffView) });
  } catch (error) {
    return posError(error);
  }
}

export async function POST(request: Request) {
  const w = await adminWrite(request, "pos.manage", "pos-staff", 2_048);
  if (!w.ok) return w.response;
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["name", "assignments"]);
    const { staff, setupCode } = await createPosStaff(posDeps(), { name: body.name, assignments: body.assignments });
    await audit(w, "pos.staff_create", `pos-staff:${staff.id}`, { stores: staff.assignments.map((a) => `${a.storeCode}:${a.role}`).join(",") });
    return privateJson({ staff: posStaffView(staff), setupCode }, { status: 201 });
  } catch (error) {
    return posError(error);
  }
}
