import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { attendanceSummary } from "@/lib/pos/attendance";
import { posError } from "@/lib/pos/http";
import { resolveAttendance } from "@/lib/pos/records-store";
import { parsePeriod } from "@/lib/pos/reports";

/** POS-AUTH-06 GET `?store=&from=&to=` — clock-ins and hours per person (`reports.read`). Read-only. */
export async function GET(request: Request) {
  const auth = await requireStaff(request, "reports.read");
  if (!auth.ok) return auth.response;
  const q = new URL(request.url).searchParams;
  const p = parsePeriod({ store: q.get("store"), from: q.get("from"), to: q.get("to") });
  try {
    const rows = await resolveAttendance().list({ storeCode: p.storeCode, from: p.from, to: p.to, limit: 2000 });
    return privateJson({ period: p, rows, staffHours: attendanceSummary(rows) });
  } catch (error) {
    return posError(error);
  }
}
