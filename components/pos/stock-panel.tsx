"use client";

import { Cancel01Icon, PackageReceiveIcon, Search01Icon, PackageCheckIcon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useState } from "react";
import { AButton, AIcon, AInput, FormDialog } from "@/components/admin/ui";
import type { Transfer } from "@/lib/stock/types";
import { api } from "./api";
import { useT } from "./i18n";

/**
 * POS-M4 on the register (store lead): this store's stock work —
 * receive a transfer by scan, send one by scan, ask the warehouse for low sizes, count by scan, found / damaged.
 * Every step is checked again on the server; this screen only collects scans.
 */
type Row = Transfer & { direction: "in" | "out"; titles: Record<string, string> };
type Low = { productId: string; size: string; title: string; here: number; sold14: number; suggest: number; warehouse: number };
type CountLine = { productId: string; size: string; system: number; counted: number; racks: string[] };
type Mode = { kind: "receive" | "send"; t: Row } | { kind: "count" } | { kind: "found" } | { kind: "damage" } | null;
const uuid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : "00000000-0000-4000-8000-000000000000");

export function StockPanel({ onSessionEnd }: { onSessionEnd: () => void }) {
  const t = useT();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [low, setLow] = useState<Low[]>([]);
  const [mode, setMode] = useState<Mode>(null);
  const [scans, setScans] = useState<string[]>([]);
  const [scan, setScan] = useState("");
  const [note, setNote] = useState("");
  const [zero, setZero] = useState(false);
  const [preview, setPreview] = useState<CountLine[] | null>(null);
  const [requestId, setRequestId] = useState(uuid);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fail = useCallback((r: { status: number; message: string }) => (r.status === 401 ? onSessionEnd() : setError(r.message)), [onSessionEnd]);
  const load = useCallback(async () => {
    const r = await api<{ transfers: Row[]; low: Low[] }>("/api/pos/stock");
    if (!r.ok) return fail(r);
    setRows(r.data.transfers);
    setLow(r.data.low);
  }, [fail]);
  useEffect(() => {
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);

  const start = (m: Mode) => {
    setMode(m);
    setScans([]);
    setScan("");
    setNote("");
    setZero(false);
    setPreview(null);
    setRequestId(uuid());
    setError(null);
  };
  const addScan = () => {
    const c = scan.trim().toUpperCase();
    if (c) setScans((s) => [...s, c].slice(0, 2000));
    setScan("");
  };

  async function submit() {
    if (!mode) return;
    setBusy(true);
    try {
      if (mode.kind === "receive" || mode.kind === "send") {
        const r = await api<{ transfer: Transfer }>("/api/pos/stock/transfer", "POST", { action: mode.kind, id: mode.t.id, version: mode.t.version, scanned: scans, note });
        if (!r.ok) return fail(r);
        setMessage(`${r.data.transfer.number}: ${mode.kind === "receive" ? "received" : "sent"}.`);
      } else if (mode.kind === "count") {
        if (!preview) {
          const r = await api<{ lines: CountLine[] }>("/api/pos/stock/count", "POST", { scanned: scans, zeroUnscanned: zero, preview: true });
          if (!r.ok) return fail(r);
          setPreview(r.data.lines);
          setError(null);
          return;
        }
        const r = await api<{ changed: number }>("/api/pos/stock/count", "POST", { scanned: scans, zeroUnscanned: zero, note, requestId });
        if (!r.ok) return fail(r);
        setMessage(`Count posted: ${r.data.changed} size(s) changed.`);
      } else {
        const r = await api<{ total: number }>("/api/pos/stock/scan", "POST", { reason: mode.kind, scanned: scans, note, requestId });
        if (!r.ok) return fail(r);
        setMessage(mode.kind === "found" ? `${r.data.total} piece(s) added. If they were sold but not in the system, count those products next.` : `${r.data.total} piece(s) taken out as damaged.`);
      }
      setMode(null);
      void load();
    } finally {
      setBusy(false);
    }
  }

  async function askWarehouse(items: Low[]) {
    const lines = items.filter((l) => l.suggest > 0 && l.warehouse > 0).map((l) => ({ productId: l.productId, size: l.size, qty: Math.min(l.suggest, l.warehouse) }));
    if (!lines.length) return setMessage("Nothing to ask for — the warehouse has none of these.");
    const r = await api<{ transfer: Transfer }>("/api/pos/stock/transfer", "POST", { action: "request", fromCode: "WH-01", lines, note: "Refill from the register" });
    if (!r.ok) return fail(r);
    setMessage(`Asked the warehouse: ${r.data.transfer.number}.`);
    void load();
  }

  const incoming = (rows ?? []).filter((t) => t.direction === "in" && t.status === "dispatched");
  const outgoing = (rows ?? []).filter((t) => t.direction === "out" && t.status === "requested");
  const title = mode?.kind === "receive" ? `Receive ${mode.t.number}` : mode?.kind === "send" ? `Send ${mode.t.number}` : mode?.kind === "count" ? "Count stock" : mode?.kind === "found" ? "Found pieces" : mode?.kind === "damage" ? "Damaged pieces" : "";

  return (
    <section className="w-full max-w-lg space-y-3 rounded-xl border border-border bg-card p-5 print:hidden" aria-labelledby="stock-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="stock-title" className="text-lg font-semibold">
          {t("Stock")}
        </h2>
        <div className="flex flex-wrap gap-1">
          <AButton variant="outline" size="sm" onClick={() => start({ kind: "count" })}>
            <AIcon icon={PackageCheckIcon} /> {t("Count")}
          </AButton>
          <AButton variant="ghost" size="sm" onClick={() => start({ kind: "found" })}>
            {t("Found")}
          </AButton>
          <AButton variant="ghost" size="sm" onClick={() => start({ kind: "damage" })}>
            {t("Damaged")}
          </AButton>
        </div>
      </div>
      {message ? (
        <p className="text-sm" role="status">
          {message}
        </p>
      ) : null}
      {error && !mode ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {incoming.length || outgoing.length ? (
        <ul className="divide-y divide-border rounded-lg border border-border text-sm">
          {[...incoming, ...outgoing].map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 p-2">
              <span>
                <span className="font-mono">{t.number}</span> · {t.direction === "in" ? `from ${t.fromCode}` : `to ${t.toCode}`} · {t.lines.reduce((n, l) => n + l.qty, 0)} pcs
              </span>
              <AButton size="sm" variant="outline" onClick={() => start({ kind: t.direction === "in" ? "receive" : "send", t })}>
                <AIcon icon={PackageReceiveIcon} /> {t.direction === "in" ? "Receive" : "Send"}
              </AButton>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No transfers to receive or send.</p>
      )}
      {low.length ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Low here ({low.length})</p>
            <AButton size="sm" variant="outline" onClick={() => void askWarehouse(low)}>
              Ask the warehouse
            </AButton>
          </div>
          <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border text-xs">
            {low.slice(0, 30).map((l) => (
              <li key={`${l.productId}-${l.size}`} className="flex justify-between gap-2 px-2 py-1">
                <span className="min-w-0 truncate">
                  {l.title} · {l.size}
                </span>
                <span className="shrink-0 tabular-nums">
                  here {l.here} · sold {l.sold14} in 14 d · WH {l.warehouse}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <FormDialog
        open={mode !== null}
        onOpenChange={(o) => (o ? null : setMode(null))}
        title={title}
        description={mode?.kind === "count" ? "Scan a rack label first (e.g. PUN-01/R03), then every piece on it." : "Scan every piece."}
        submitLabel={busy ? "Please wait…" : mode?.kind === "count" && !preview ? "Check the count" : mode?.kind === "count" ? "Post the count" : "Save"}
        onSubmit={() => void submit()}
      >
        {mode?.kind === "receive" || mode?.kind === "send" ? (
          <ul className="text-sm">
            {mode.t.lines.map((l, i) => (
              <li key={i}>
                {mode.t.titles[l.productId] ?? l.productId} · {l.size} × {l.qty}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex gap-2">
          <AInput data-scan-input autoFocus value={scan} onChange={(e) => setScan(e.target.value.slice(0, 64))} onKeyDown={(e) => (e.key === "Enter" ? (e.preventDefault(), addScan()) : null)} placeholder="Scan" aria-label="Scan a code" className="font-mono" />
          <AButton type="button" variant="outline" onClick={addScan} aria-label="Add the scan">
            <AIcon icon={Search01Icon} />
          </AButton>
        </div>
        <p className="flex items-center justify-between text-sm">
          <span>{scans.length} scanned</span>
          {scans.length ? (
            <button type="button" className="flex items-center gap-1 text-muted-foreground hover:text-foreground" onClick={() => (setScans((s) => s.slice(0, -1)), setPreview(null))} aria-label="Remove the last scan">
              <AIcon icon={Cancel01Icon} /> last
            </button>
          ) : null}
        </p>
        {mode?.kind === "count" ? (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={zero} onChange={(e) => (setZero(e.target.checked), setPreview(null))} />
            <span>Full count of these products: sizes I didn&apos;t scan are set to 0.</span>
          </label>
        ) : null}
        {preview ? (
          <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border text-xs">
            {preview.map((l) => (
              <li key={`${l.productId}-${l.size}`} className={l.counted !== l.system ? "flex justify-between px-2 py-1 font-semibold text-red-600" : "flex justify-between px-2 py-1"}>
                <span>
                  {l.productId} · {l.size}
                </span>
                <span>
                  system {l.system} → counted {l.counted}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {mode ? (
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{mode?.kind === "receive" ? "Note (needed if something is missing)" : mode?.kind === "send" ? "Note (optional)" : "Note"}</span>
            <AInput maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder={mode?.kind === "found" ? "e.g. sold but not in the system" : ""} />
          </label>
        ) : null}
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </FormDialog>
    </section>
  );
}
