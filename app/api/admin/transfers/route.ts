import { audit, requireStaff } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { commerce } from "@/lib/commerce";
import { resolveLocations } from "@/lib/locations/store";
import { stockError } from "@/lib/stock/http";
import { createTransfer, resolveTransfers } from "@/lib/stock/transfers";
import { TRANSFER_STATUSES, type TransferStatus } from "@/lib/stock/types";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * Stock transfers (INV-05). GET `?status=&location=` (`inventory.read`), newest first.
 * POST (`inventory.write`, audited) `{ fromId, toId, lines: [{ productId, size, qty }], note }` → a request
 * (nothing moves until it is dispatched).
 */
export async function GET(request: Request) {
  const auth = await requireStaff(request, "inventory.read");
  if (!auth.ok) return auth.response;
  const p = new URL(request.url).searchParams;
  const status = (TRANSFER_STATUSES as readonly string[]).includes(p.get("status") ?? "") ? (p.get("status") as TransferStatus) : undefined;
  const location = /^[A-Z]{2,4}-\d{2}$/.test(p.get("location") ?? "") ? p.get("location")! : undefined;
  try {
    return privateJson({ transfers: await resolveTransfers(process.env, commerce.inventory).list({ status, location, limit: 200 }) });
  } catch (error) {
    return stockError(error);
  }
}

export async function POST(request: Request) {
  const w = await adminWrite(request, "inventory.write", "transfers", 16_384);
  if (!w.ok) return w.response;
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["fromId", "toId", "lines", "note"]);
    const t = await createTransfer({ commerce, locations: resolveLocations(), transfers: resolveTransfers(process.env, commerce.inventory) }, body as never, w.staff.id);
    await audit(w, "transfer.request", `transfer:${t.id}`, { number: t.number, from: t.fromCode, to: t.toCode, units: t.lines.reduce((n, l) => n + l.qty, 0) });
    return privateJson({ transfer: t }, { status: 201 });
  } catch (error) {
    return stockError(error);
  }
}
