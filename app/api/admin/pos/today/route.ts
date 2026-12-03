import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { storeDay } from "@/lib/pos/deposits";
import { posError, upiDeps } from "@/lib/pos/http";
import { resolveDeposits } from "@/lib/pos/records-store";
import { resolvePosReturns } from "@/lib/pos/return-store";

/**
 * POS-RPT-01 GET `?store=&date=` — the store day: sales, bills, average bill, units per bill, cash in drawers, tenders,
 * and the work queue (stale shifts, UPI to refund, deposits to reconcile, voids). `reports.read`.
 */
const CODE_RE = /^[A-Z]{2,4}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  const auth = await requireStaff(request, "reports.read");
  if (!auth.ok) return auth.response;
  const q = new URL(request.url).searchParams;
  const store = q.get("store") ?? "";
  const date = q.get("date") ?? "";
  try {
    const d = upiDeps();
    return privateJson(await storeDay({ sales: d.sales, shifts: d.shifts, payments: d.payments, deposits: resolveDeposits(), returns: resolvePosReturns() }, { storeCode: CODE_RE.test(store) ? store : undefined, date: DATE_RE.test(date) ? date : undefined }));
  } catch (error) {
    return posError(error);
  }
}
