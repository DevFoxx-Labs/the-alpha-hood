import { audit } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { jsonError } from "@/lib/http/guard";
import { adminClosePack } from "@/lib/pos/offline";
import { resolveOffline } from "@/lib/pos/offline-store";
import { posError } from "@/lib/pos/http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-M7d POST `{ action: "close" }` (`pos.manage`, audited): closes a lost / broken register's open offline pack.
 * Every number of the block that wasn't received is listed as missing (it may exist on paper) — never reissued.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/admin/pos/offline/[id]">) {
  const w = await adminWrite(request, "pos.manage", "pos-offline", 128);
  if (!w.ok) return w.response;
  const { id } = await params;
  if (!/^opk_[a-f0-9]{20}$/.test(id)) return jsonError(404, "not_found", "Offline pack not found.");
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["action"]);
    if (body.action !== "close") return jsonError(422, "invalid_input", "Unknown action.");
    const r = await adminClosePack({ offline: resolveOffline() }, id, w.staff.id);
    await audit(w, "pos.offline_pack_close", `pos-offline:${id}`, { missing: r.missing.length });
    return privateJson(r);
  } catch (error) {
    return posError(error);
  }
}
