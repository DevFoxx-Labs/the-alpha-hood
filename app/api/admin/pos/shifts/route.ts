import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { posError, shiftDeps } from "@/lib/pos/http";
import { expectedCash, shiftIsStale } from "@/lib/pos/shift-types";

/**
 * POS-SHIFT-04 GET `?store=&status=&from=&to=` — shift / Z history for the owner and finance (`reports.read`):
 * float, cash movements, expected vs counted, variance, who opened / closed / approved, stale shifts flagged.
 */
const CODE_RE = /^[A-Z]{2,4}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  const auth = await requireStaff(request, "reports.read");
  if (!auth.ok) return auth.response;
  const q = new URL(request.url).searchParams;
  const store = q.get("store") ?? "";
  const status = q.get("status") ?? "";
  const from = q.get("from") ?? "";
  const to = q.get("to") ?? "";
  try {
    const deps = shiftDeps();
    const [shifts, staff] = await Promise.all([
      deps.shifts.list({
        storeCode: CODE_RE.test(store) ? store : undefined,
        status: status === "open" || status === "closed" ? status : undefined,
        from: DATE_RE.test(from) ? from : undefined,
        to: DATE_RE.test(to) ? to : undefined,
        limit: 300,
      }),
      deps.store.listStaff(),
    ]);
    const name = new Map(staff.map((s) => [s.id, s.name]));
    const who = (id: string | null | undefined) => (id ? (name.get(id) ?? "Removed person") : null);
    const now = new Date();
    return privateJson({
      shifts: shifts.map((s) => ({
        id: s.id,
        storeCode: s.storeCode,
        deviceId: s.deviceId,
        status: s.status,
        stale: shiftIsStale(s, now),
        businessDate: s.businessDate,
        openedAt: s.openedAt,
        openedBy: who(s.openedBy),
        float: s.floatTotal,
        floatDifference: s.floatDifference,
        movements: s.movements.map((m) => ({ type: m.type, amount: m.amount, reason: m.reason, at: m.at, by: who(m.staffId), approvedBy: who(m.approverId) })),
        cashSales: s.cashSales,
        expected: s.close ? s.close.expected : expectedCash(s),
        counted: s.close?.countedTotal ?? null,
        variance: s.close?.variance ?? null,
        note: s.close?.note ?? null,
        closedAt: s.close?.at ?? null,
        closedBy: who(s.close?.closedBy),
        approvedBy: who(s.close?.approverId),
      })),
    });
  } catch (error) {
    return posError(error);
  }
}
