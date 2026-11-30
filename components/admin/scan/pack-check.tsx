"use client";

import { CheckmarkCircle02Icon } from "@hugeicons/core-free-icons";
import { useCallback, useState } from "react";
import { cn } from "@/lib/utils";
import { notify, useAdmin } from "../admin-shell";
import { call } from "../provider-kit";
import { AButton, AIcon, AInput, Confirm } from "../ui";
import { resolveScan, ScanBox } from "./scan-box";
import { scanFeedback } from "./use-barcode-scanner";

/**
 * CODE-41 pack check on the order page. Each scan is resolved on the server and ticks the matching line; a wrong
 * colour / size / extra piece shows a red error. "Mark packed" sends the raw scans and the server checks them again
 * (the screen is only a guide). With scanning required, staff with `orders.pack_override` can pack with a reason.
 */
export interface PackLine {
  lineId: string;
  productId: string;
  title: string;
  size: string;
  quantity: number;
}

export function PackCheck({ orderNumber, lines, scanRequired, onPacked }: { orderNumber: string; lines: PackLine[]; scanRequired: boolean; onPacked: () => void }) {
  const { can } = useAdmin();
  const [scans, setScans] = useState<string[]>([]);
  const [count, setCount] = useState<Record<string, number>>({});
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const [override, setOverride] = useState("");
  const [busy, setBusy] = useState(false);
  const total = lines.reduce((n, l) => n + l.quantity, 0);
  const done = lines.every((l) => (count[l.lineId] ?? 0) >= l.quantity);

  const onScan = useCallback(
    async (code: string) => {
      const r = await resolveScan(code);
      if (r.kind !== "unit") {
        scanFeedback(false);
        return setLast({ ok: false, text: r.kind === "colour" ? `${code}: a colour code — scan the size label.` : `${code}: not a piece we know.` });
      }
      setCount((cur) => {
        const line = lines.find((l) => l.productId === r.productId && l.size === r.size && (cur[l.lineId] ?? 0) < l.quantity);
        if (!line) {
          scanFeedback(false);
          const sameProduct = lines.some((l) => l.productId === r.productId);
          setLast({ ok: false, text: `${r.title ?? code} ${r.size}: ${sameProduct ? "wrong size or one too many" : "not on this order"}. Put it back.` });
          return cur;
        }
        scanFeedback(true);
        setScans((s) => [...s, code]);
        setLast({ ok: true, text: `✓ ${line.title} · ${line.size}` });
        return { ...cur, [line.lineId]: (cur[line.lineId] ?? 0) + 1 };
      });
    },
    [lines],
  );

  const pack = async (body: Record<string, unknown>) => {
    setBusy(true);
    const r = await call(`/api/admin/orders/${orderNumber}/action`, "POST", { action: "packed", ...body }, `/admin/orders/${orderNumber}`);
    setBusy(false);
    if (!r.ok) return notify("error", r.message);
    notify("success", "Order packed");
    onPacked();
  };

  return (
    <div className="space-y-3">
      <ScanBox onScan={(c) => void onScan(c)} last={last} disabled={busy} />
      <ul className="divide-y divide-border rounded-md border border-border text-sm">
        {lines.map((l) => {
          const n = count[l.lineId] ?? 0;
          return (
            <li key={l.lineId} className={cn("flex items-center justify-between gap-2 px-3 py-2", n >= l.quantity && "bg-emerald-50 dark:bg-emerald-950/20")}>
              <span className="min-w-0 truncate">
                {l.title} · <b>{l.size}</b>
              </span>
              <span className="flex shrink-0 items-center gap-1 tabular-nums">
                {n}/{l.quantity}
                {n >= l.quantity ? <AIcon icon={CheckmarkCircle02Icon} className="h-4 w-4 text-emerald-600" /> : null}
              </span>
            </li>
          );
        })}
      </ul>
      <AButton className="w-full" loading={busy} disabled={!done} onClick={() => void pack({ scanned: scans })}>
        Mark packed ({Object.values(count).reduce((a, b) => a + b, 0)}/{total} scanned)
      </AButton>
      {scans.length ? (
        <AButton variant="ghost" size="sm" onClick={() => (setScans([]), setCount({}), setLast(null))}>
          Start over
        </AButton>
      ) : null}
      {!scanRequired ? (
        <Confirm trigger={<AButton variant="outline" className="w-full" disabled={busy}>Mark packed without scanning</AButton>} title="Pack without scanning?" description="Scanning catches wrong sizes and colours. You can still pack without it while the scan check is off." confirmLabel="Mark packed" onConfirm={() => pack({})} />
      ) : can("orders.pack_override") ? (
        <Confirm
          trigger={<AButton variant="outline" className="w-full" disabled={busy}>Override: pack without scanning</AButton>}
          title="Pack without the scan check?"
          description="Recorded in the audit log with your reason."
          confirmLabel="Pack"
          onConfirm={() => pack({ override })}
        >
          <AInput aria-label="Reason" placeholder="Reason (e.g. scanner broken, checked by eye)" value={override} onChange={(e) => setOverride(e.target.value)} />
        </Confirm>
      ) : (
        <p className="text-xs text-muted-foreground">Scanning every piece is required before packing.</p>
      )}
    </div>
  );
}
