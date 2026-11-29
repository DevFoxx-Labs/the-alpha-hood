import { requireStaff } from "@/lib/admin/auth";
import { privateJson } from "@/lib/admin/http";
import { jsonError } from "@/lib/http/guard";
import { resolveStockLedger } from "@/lib/stock/ledger";
import { stockError } from "@/lib/stock/http";

/** GET `?location=MUM-01&productId=&size=` (`inventory.read`): the movement ledger of one cell, newest first. */
export async function GET(request: Request) {
  const auth = await requireStaff(request, "inventory.read");
  if (!auth.ok) return auth.response;
  const p = new URL(request.url).searchParams;
  const location = p.get("location") ?? "";
  const productId = p.get("productId") ?? "";
  const size = p.get("size") ?? "";
  if (!/^[A-Z]{2,4}-\d{2}$/.test(location) || !/^[A-Za-z0-9_-]{1,64}$/.test(productId) || !/^[A-Za-z0-9 ./-]{1,16}$/.test(size)) return jsonError(422, "invalid_input", "Choose a location, product and size.");
  try {
    return privateJson({ movements: await resolveStockLedger().history(location, productId, size, 100) });
  } catch (error) {
    return stockError(error);
  }
}
