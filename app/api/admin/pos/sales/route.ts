import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { posError } from "@/lib/pos/http";
import { resolveSales } from "@/lib/pos/sale-store";

/**
 * POS-RPT-01 / POS-BILL-07 GET `?store=&from=&to=` — counter bills for the owner and finance (`reports.read`), newest
 * first, with day totals by tender. Read-only: a completed bill is never edited or deleted.
 */
const CODE_RE = /^[A-Z]{2,4}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  const auth = await requireStaff(request, "reports.read");
  if (!auth.ok) return auth.response;
  const q = new URL(request.url).searchParams;
  const store = q.get("store") ?? "";
  const from = q.get("from") ?? "";
  const to = q.get("to") ?? "";
  try {
    const sales = await resolveSales().list({ storeCode: CODE_RE.test(store) ? store : undefined, from: DATE_RE.test(from) ? from : undefined, to: DATE_RE.test(to) ? to : undefined, limit: 500 });
    const sum = (f: (s: (typeof sales)[number]) => number) => sales.reduce((n, s) => n + f(s), 0);
    const byTender = (t: string) => sum((s) => s.tenders.filter((x) => x.type === t).reduce((n, x) => n + x.amount, 0));
    return privateJson({
      sales,
      totals: { bills: sales.length, items: sum((s) => s.totals.items), payable: sum((s) => s.totals.payable), taxable: sum((s) => s.totals.taxable), gst: sum((s) => s.totals.cgst + s.totals.sgst), cash: byTender("cash"), card: byTender("card"), upi: byTender("upi_edc") },
    });
  } catch (error) {
    return posError(error);
  }
}
