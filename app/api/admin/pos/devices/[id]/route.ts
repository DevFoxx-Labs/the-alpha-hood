import { audit } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { jsonError } from "@/lib/http/guard";
import { newPairingCode, POS_DEVICE_ID_RE, revokeDevice } from "@/lib/pos/auth";
import { posDeps, posError } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POST `{ action: "revoke" | "new_code" }` (`pos.manage`, audited). Revoke: the register stops working and every
 * session on it ends (lost / stolen). New code: re-enrol a register (its old credential stops working).
 */
export async function POST(request: Request, { params }: RouteContext<"/api/admin/pos/devices/[id]">) {
  const w = await adminWrite(request, "pos.manage", "pos-devices", 256);
  if (!w.ok) return w.response;
  const { id } = await params;
  if (!POS_DEVICE_ID_RE.test(id)) return jsonError(404, "not_found", "Register not found.");
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["action"]);
    if (body.action === "revoke") {
      const d = await revokeDevice(posDeps(), id);
      await audit(w, "pos.device_revoke", `pos-device:${id}`, { store: d.storeCode });
      return privateJson({ ok: true });
    }
    if (body.action === "new_code") {
      const { device, pairingCode } = await newPairingCode(posDeps(), id);
      await audit(w, "pos.device_new_code", `pos-device:${id}`, { store: device.storeCode });
      return privateJson({ pairingCode, pairingExpiresAt: device.pairingExpiresAt });
    }
    return jsonError(422, "invalid_input", "Unknown action.");
  } catch (error) {
    return posError(error);
  }
}
