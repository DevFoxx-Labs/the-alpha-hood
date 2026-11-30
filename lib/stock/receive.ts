import type { CommerceAdapter } from "@/lib/commerce/types";
import { type CodeIndex, resolveCode } from "@/lib/codes/resolve";
import { MAX_SCANS } from "@/lib/codes/match";
import { StockError } from "./ledger";

/**
 * CODE-42: receiving new stock into the online warehouse WH-01 by scan. The scans of one batch are counted per unit
 * and posted through the **checkout inventory** (WH-01 never changes through the store ledger, INV-01) — one
 * `receive` movement per unit with the ref `receive:<batch>:<product>:<size>`, so a retried or double-clicked Post
 * applies each line once. Unknown / colour / retired codes refuse the whole batch before anything moves.
 */
export interface ReceiveLine {
  productId: string;
  size: string;
  qty: number;
  onHand: number;
}

export async function receiveAtWarehouse(
  deps: { commerce: CommerceAdapter; index: CodeIndex },
  input: { codes: unknown; note: unknown; requestId: unknown },
  actor: string,
): Promise<{ lines: ReceiveLine[]; total: number }> {
  if (typeof input.requestId !== "string" || !/^[0-9a-f-]{36}$/.test(input.requestId)) throw new StockError("invalid_input", "Reload and try again.");
  const note = typeof input.note === "string" ? input.note.replace(/[\u0000-\u001f\u007f]/g, " ").trim() : "";
  if (note.length < 3 || note.length > 200) throw new StockError("invalid_input", "Add a note (3–200 characters): supplier and delivery challan / invoice no.");
  if (!Array.isArray(input.codes) || input.codes.length === 0) throw new StockError("invalid_input", "Scan at least one piece.");
  if (input.codes.length > MAX_SCANS) throw new StockError("invalid_input", `Up to ${MAX_SCANS} pieces per batch — post this one and start another.`);

  const counts = new Map<string, { productId: string; size: string; qty: number }>();
  const bad: string[] = [];
  for (const raw of input.codes) {
    const r = await resolveCode(deps.index, raw);
    if (r.kind !== "unit") {
      bad.push(r.code ?? "?");
      continue;
    }
    const k = `${r.productId}::${r.size}`;
    counts.set(k, { productId: r.productId, size: r.size, qty: (counts.get(k)?.qty ?? 0) + 1 });
  }
  if (bad.length) throw new StockError("invalid_input", `Not a size label: ${[...new Set(bad)].slice(0, 5).join(", ")}${bad.length > 5 ? "…" : ""}. Remove them and post again.`);

  const lines: ReceiveLine[] = [];
  for (const c of [...counts.values()].sort((a, b) => `${a.productId}::${a.size}`.localeCompare(`${b.productId}::${b.size}`))) {
    const onHand = await deps.commerce.inventory.adjust(c.productId, c.size, c.qty, { actor, note, ref: `receive:${input.requestId}:${c.productId}:${c.size}`, reason: "receive" });
    lines.push({ ...c, onHand });
  }
  return { lines, total: lines.reduce((n, l) => n + l.qty, 0) };
}
