import { audit } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { jsonError } from "@/lib/http/guard";
import { DepositReviewError, reviewDeposit } from "@/lib/pos/deposits";
import { posError } from "@/lib/pos/http";
import { resolveDeposits } from "@/lib/pos/records-store";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * POS-SHIFT-04 POST `{ outcome: "reconciled" | "disputed", note? }` — finance / owner checks a store's bank deposit
 * against the bank statement (`pos.deposits`, audited). Once per deposit.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/admin/pos/deposits/[id]">) {
  const w = await adminWrite(request, "pos.deposits", "pos-deposits", 512);
  if (!w.ok) return w.response;
  const { id } = await params;
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["outcome", "note"]);
    const d = await reviewDeposit({ deposits: resolveDeposits() }, { id, outcome: body.outcome, note: body.note, by: w.staff.id });
    await audit(w, `pos.deposit_${d.status}`, `pos-deposit:${d.id}`, { store: d.storeCode, amount: d.amount, slip: d.slipNo });
    return privateJson({ deposit: d });
  } catch (error) {
    if (error instanceof DepositReviewError) return jsonError(error.status, error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "invalid_input", error.message);
    return posError(error);
  }
}
