"use client";

import { BarCode01Icon, Delete02Icon } from "@hugeicons/core-free-icons";
import { useCallback, useState } from "react";
import { notify } from "../admin-shell";
import { call } from "../provider-kit";
import { AButton, AIcon, ALabel, ATextarea, Card, Confirm, PageHeader } from "../ui";
import { resolveScan, ScanBox } from "./scan-box";
import { scanFeedback } from "./use-barcode-scanner";

/**
 * CODE-42 Admin → Inventory → Receive by scan (WH-01). Scans build a draft batch (count per size SKU); "Post" adds
 * them to the online warehouse in one idempotent request (a retry or double click posts once); then print labels
 * for exactly this batch (CODE-30, "scan" source).
 */
type Row = { code: string; title: string; size: string; qty: number };

export function ReceiveScreen() {
  const [rows, setRows] = useState<Row[]>([]);
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [posted, setPosted] = useState<string[] | null>(null);
  const total = rows.reduce((n, r) => n + r.qty, 0);

  const onScan = useCallback(async (raw: string) => {
    const code = raw.trim().toUpperCase();
    const r = await resolveScan(code);
    if (r.kind !== "unit") {
      scanFeedback(false);
      return setLast({ ok: false, text: r.kind === "colour" ? `${code}: a colour code — scan a size label.` : `${code}: not a size label we know.` });
    }
    scanFeedback(true);
    setPosted(null);
    setRows((cur) => {
      const hit = cur.find((x) => x.code === code);
      return hit ? cur.map((x) => (x === hit ? { ...x, qty: x.qty + 1 } : x)) : [...cur, { code, title: r.title ?? code, size: r.size ?? "", qty: 1 }];
    });
    setLast({ ok: true, text: `✓ ${r.title ?? code} · ${r.size}` });
  }, []);

  const codes = rows.flatMap((r) => Array.from({ length: r.qty }, () => r.code));
  const post = async () => {
    setBusy(true);
    const r = await call<{ total: number }>("/api/admin/inventory/receive", "POST", { codes, note, requestId }, "/admin/inventory/receive");
    setBusy(false);
    if (!r.ok) return notify("error", r.message);
    notify("success", `${r.data.total} pieces added to WH-01`);
    setPosted(codes);
    setRows([]);
    setNote("");
    setRequestId(crypto.randomUUID()); // the next batch is a new request
  };
  const printLabels = async () => {
    if (!posted) return;
    const r = await call<{ job: { id: string } }>("/api/admin/labels", "POST", { template: "bag-300", source: { type: "scan", codes: posted } }, "/admin/inventory/receive");
    if (!r.ok) return notify("error", r.message);
    window.open(`/admin/print/labels/${r.data.job.id}`, "_blank", "noopener");
  };

  return (
    <div className="space-y-5">
      <PageHeader back title="Receive by scan" description="New stock arriving at the online warehouse (WH-01). Scan each piece, add the supplier's challan number, then post." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card title="Scan pieces">
            <ScanBox onScan={(c) => void onScan(c)} last={last} disabled={busy} />
          </Card>
          <Card title={`This batch — ${total} pieces`}>
            {rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">{posted ? `Posted ${posted.length} pieces.` : "Nothing scanned yet."}</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {rows.map((r) => (
                  <li key={r.code} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate">
                        {r.title} · <b>{r.size}</b>
                      </span>
                      <span className="font-mono text-xs text-muted-foreground">{r.code}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums">× {r.qty}</span>
                      <AButton variant="ghost" size="sm" aria-label={`Remove one ${r.code}`} onClick={() => setRows((cur) => cur.flatMap((x) => (x.code !== r.code ? [x] : x.qty > 1 ? [{ ...x, qty: x.qty - 1 }] : [])))}>
                        <AIcon icon={Delete02Icon} />
                      </AButton>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <div className="space-y-5">
          <Card title="Post to WH-01">
            <div className="space-y-2">
              <ALabel htmlFor="rcv-note">Supplier & challan / invoice no.</ALabel>
              <ATextarea id="rcv-note" rows={2} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Shree Garments, challan 1042" />
              <Confirm
                trigger={
                  <AButton className="w-full" loading={busy} disabled={total === 0 || note.trim().length < 3}>
                    Post {total} pieces
                  </AButton>
                }
                title={`Add ${total} pieces to WH-01?`}
                description="The website can sell them right away. Each piece is recorded in the stock history with your note."
                confirmLabel="Post"
                onConfirm={() => post()}
              />
            </div>
          </Card>
          {posted ? (
            <AButton variant="outline" className="w-full" onClick={() => void printLabels()}>
              <AIcon icon={BarCode01Icon} /> Print labels for this batch
            </AButton>
          ) : null}
        </div>
      </div>
    </div>
  );
}
