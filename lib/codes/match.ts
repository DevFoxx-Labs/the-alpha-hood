import type { Env } from "@/lib/mock-guard";
import { type CodeIndex, resolveCode } from "./resolve";

/**
 * CODE-41 / CODE-43: "do the scanned pieces match these lines?" — the ONE check for the pack check (order lines) and
 * returns QC (return items). The client sends raw scans only; every scan is re-resolved here, on the server.
 */
export interface ExpectedLine {
  lineId: string;
  productId: string;
  size: string;
  quantity: number;
}

export interface MatchResult {
  ok: boolean;
  /** Units scanned per line. */
  scanned: Record<string, number>;
  /** Lines with fewer units scanned than expected. */
  missing: { lineId: string; expected: number; scanned: number }[];
  /** Scans that are not on any line, or more units than the line has (wrong colour / size / extra piece). */
  extra: { code: string; reason: "unknown" | "colour_code" | "retired" | "not_on_order" | "too_many" }[];
}

export const MAX_SCANS = 500;

export async function matchScans(index: CodeIndex, lines: ExpectedLine[], scans: unknown, env: Env = process.env): Promise<MatchResult> {
  const list = Array.isArray(scans) ? scans.slice(0, MAX_SCANS + 1) : [];
  if (list.length > MAX_SCANS) throw new MatchInputError(`Up to ${MAX_SCANS} scans at a time.`);
  const scanned: Record<string, number> = Object.fromEntries(lines.map((l) => [l.lineId, 0]));
  const extra: MatchResult["extra"] = [];
  for (const raw of list) {
    const r = await resolveCode(index, raw, env);
    const code = r.code ?? "?";
    if (r.kind === "unknown") {
      extra.push({ code, reason: "unknown" });
      continue;
    }
    if (r.kind === "colour") {
      extra.push({ code, reason: "colour_code" });
      continue;
    }
    if (r.kind === "retired") {
      extra.push({ code, reason: "retired" });
      continue;
    }
    // The first line of this unit that still has room (an order can hold the same unit on two lines).
    const matching = lines.filter((l) => l.productId === r.productId && l.size === r.size);
    if (matching.length === 0) {
      extra.push({ code, reason: "not_on_order" });
      continue;
    }
    const open = matching.find((l) => scanned[l.lineId] < l.quantity);
    if (!open) {
      extra.push({ code, reason: "too_many" });
      continue;
    }
    scanned[open.lineId]++;
  }
  const missing = lines.filter((l) => scanned[l.lineId] < l.quantity).map((l) => ({ lineId: l.lineId, expected: l.quantity, scanned: scanned[l.lineId] }));
  return { ok: missing.length === 0 && extra.length === 0, scanned, missing, extra };
}

export class MatchInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MatchInputError";
  }
}

const REASON_TEXT: Record<MatchResult["extra"][number]["reason"], string> = {
  unknown: "unknown code",
  colour_code: "a colour code — scan the size label",
  retired: "a retired code",
  not_on_order: "not on this order",
  too_many: "one more than ordered",
};

/** One plain sentence for a 422 (no internal ids). */
export function describeMismatch(m: MatchResult, titleOf: (lineId: string) => string): string {
  const parts: string[] = [];
  for (const x of m.missing) parts.push(`${titleOf(x.lineId)}: ${x.scanned} of ${x.expected} scanned`);
  for (const x of m.extra.slice(0, 3)) parts.push(`${x.code}: ${REASON_TEXT[x.reason]}`);
  if (m.extra.length > 3) parts.push(`${m.extra.length - 3} more wrong scans`);
  return parts.join("; ");
}

// ── Fail-closed flags (global rule: on only when the variable exists and is exactly "true") ──────────

/** CODE-41: an order can be packed only after every piece is scanned (or a permitted override with a reason). */
export const packScanRequired = (env: Env = process.env) => env.PACK_SCAN_REQUIRED === "true";
/** CODE-43: a return passes QC only after the returned pieces are scanned and match the return. */
export const returnScanRequired = (env: Env = process.env) => env.RETURN_SCAN_REQUIRED === "true";
