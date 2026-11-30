"use client";

import { useCallback, useState } from "react";
import { cn } from "@/lib/utils";
import { resolveScan, ScanBox } from "./scan-box";
import { scanFeedback } from "./use-barcode-scanner";

/**
 * CODE-50: a live tally of scans against expected lines (transfer dispatch / receive). Short / over is shown as the
 * pieces are scanned; the raw scans go to the server, which checks them again.
 */
export interface TallyLine {
  productId: string;
  size: string;
  qty: number;
  title: string;
}

export function useScanTally(lines: TallyLine[]) {
  const [scans, setScans] = useState<string[]>([]);
  const [count, setCount] = useState<number[]>(() => lines.map(() => 0));
  const [extra, setExtra] = useState(0);
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const onScan = useCallback(
    async (code: string) => {
      const r = await resolveScan(code);
      if (r.kind !== "unit") {
        scanFeedback(false);
        return setLast({ ok: false, text: `${code}: not a size label we know.` });
      }
      setCount((cur) => {
        const i = lines.findIndex((l, j) => l.productId === r.productId && l.size === r.size && cur[j] < l.qty);
        if (i < 0) {
          scanFeedback(false);
          setExtra((n) => n + 1);
          setScans((s) => [...s, code]);
          setLast({ ok: false, text: `${r.title ?? code} ${r.size ?? ""}: not on this transfer, or one too many.` });
          return cur;
        }
        scanFeedback(true);
        setScans((s) => [...s, code]);
        setLast({ ok: true, text: `✓ ${lines[i].title} · ${lines[i].size}` });
        return cur.map((n, j) => (j === i ? n + 1 : n));
      });
    },
    [lines],
  );
  const reset = () => (setScans([]), setCount(lines.map(() => 0)), setExtra(0), setLast(null));
  return { scans, count, extra, last, onScan, reset };
}

export function ScanTally({ lines, tally, disabled }: { lines: TallyLine[]; tally: ReturnType<typeof useScanTally>; disabled?: boolean }) {
  return (
    <div className="space-y-2">
      <ScanBox onScan={(c) => void tally.onScan(c)} last={tally.last} disabled={disabled} />
      <ul className="divide-y divide-border rounded-md border border-border text-sm">
        {lines.map((l, i) => {
          const n = tally.count[i] ?? 0;
          return (
            <li key={`${l.productId}::${l.size}`} className={cn("flex items-center justify-between gap-2 px-3 py-1.5", n === l.qty && "bg-emerald-50 dark:bg-emerald-950/20")}>
              <span className="min-w-0 truncate">
                {l.title} · <b>{l.size}</b>
              </span>
              <span className={cn("tabular-nums", n < l.qty && "text-muted-foreground")}>
                {n}/{l.qty}
              </span>
            </li>
          );
        })}
      </ul>
      {tally.extra ? <p className="text-xs font-semibold text-red-600 dark:text-red-400">{tally.extra} scanned piece{tally.extra === 1 ? "" : "s"} not on this transfer — take them out.</p> : null}
    </div>
  );
}
