import { audit, requireStaff } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { createDevice } from "@/lib/pos/auth";
import { posDeps, posError } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-DEV-07 registers. GET (`pos.manage`): every register (no hashes). POST (`pos.manage`, audited)
 * `{ storeCode, name }` → a pending register + its one-time pairing code (shown once, 10 minutes).
 */
const view = (d: { id: string; storeCode: string; name: string; status: string; createdAt: string; enrolledAt: string | null; lastSeenAt: string | null; pairingExpiresAt: string | null }) => ({
  id: d.id,
  storeCode: d.storeCode,
  name: d.name,
  status: d.status,
  createdAt: d.createdAt,
  enrolledAt: d.enrolledAt,
  pairingExpiresAt: d.status === "pending" ? d.pairingExpiresAt : null,
});

export async function GET(request: Request) {
  const auth = await requireStaff(request, "pos.manage");
  if (!auth.ok) return auth.response;
  try {
    return privateJson({ devices: (await posDeps().store.listDevices()).map(view) });
  } catch (error) {
    return posError(error);
  }
}

export async function POST(request: Request) {
  const w = await adminWrite(request, "pos.manage", "pos-devices", 512);
  if (!w.ok) return w.response;
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["storeCode", "name"]);
    const { device, pairingCode } = await createDevice(posDeps(), { storeCode: body.storeCode, name: body.name });
    await audit(w, "pos.device_create", `pos-device:${device.id}`, { store: device.storeCode, name: device.name });
    return privateJson({ device: view(device), pairingCode }, { status: 201 });
  } catch (error) {
    return posError(error);
  }
}
