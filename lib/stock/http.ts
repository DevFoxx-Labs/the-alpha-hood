import { adminError } from "@/lib/admin/http";
import { jsonError } from "@/lib/http/guard";
import { StockError } from "./ledger";

/** Stock errors → 409 (not enough units) / 422 (bad input); everything else as usual. */
export function stockError(error: unknown): Response {
  if (error instanceof StockError) return jsonError(error.code === "below_zero" ? 409 : 422, error.code, error.message);
  return adminError(error);
}
