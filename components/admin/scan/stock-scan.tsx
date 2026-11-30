"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Location } from "@/lib/locations/types";
import { cn } from "@/lib/utils";
import { adminApi, notify } from "../admin-shell";
import { call } from "../provider-kit";
import { AButton, ALabel, ASelect, ATextarea, Card, Confirm, DataTable, EmptyState, PageHeader } from "../ui";
import { resolveScan, ScanBox } from "./scan-box";
import { scanFeedback } from "./use-barcode-scanner";

/**
 * Admin → Stores → Scan stock (CODE-51 / CODE-52). Pick a location and a job:
 * - Received / Found / Damaged: scan the pieces, add a note, post (one idempotent batch).
 * - Stock count: scan a rack label (`MUM-01/R03`), then the pieces on it; repeat per rack. "Review" shows system vs
 *   counted for every unit (nothing moves); "Post count" sets those numbers. Optionally zero the sizes of counted
 *   products that weren't scanned (a full count of those products).
 */
type Mode = "receive" | "found" | "damage" | "count";
type CountLine = { productId: string; size: string; system: number; counted: number; racks: string[] };
const RACK_RE = /^([A-Z]{2,4}-\d{2})\/([A-Z0-9-]{1,10})$/;

export function StockScanScreen() {
  const [locations, setLocations] = useState<Location[] | null>(null);
  const [locationId, setLocationId] = useState("");
  const [mode, setMode] = useState<Mode>("receive");
  const [scans, setScans] = useState<string[]>([]);
  const [rack, setRack] = useState<string | null>(null);
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const [note, setNote] = useState("");
  const [zero, setZero] = useState(false);
  const [preview, setPreview] = useState<CountLine[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    adminApi<{ locations: Location[] }>("/api/admin/locations")
      .then((d) => {
        const usable = d.locations.filter((l) => l.status !== "closed");
        setLocations(usable);
        setLocationId((cur) => cur || usable.find((l) => l.type !== "warehouse")?.id || usable[0]?.id || "");
      })
      .catch(() => setLocations([]));
  }, []);
  const loc = locations?.find((l) => l.id === locationId);
  const pieces = scans.filter((s) => !RACK_RE.test(s)).length;
  const reset = () => (setScans([]), setRack(null), setLast(null), setPreview(null), setRequestId(crypto.randomUUID()));

  const onScan = useCallback(
    async (raw: string) => {
      const code = raw.trim().toUpperCase();
      const r = RACK_RE.exec(code);
      if (r) {
        if (mode !== "count") return setLast({ ok: false, text: "That's a rack label — choose “Stock count” to count by rack." });
        if (loc && r[1] !== loc.code) {
          scanFeedback(false);
          return setLast({ ok: false, text: `Rack ${code} belongs to ${r[1]}, not ${loc.code}.` });
        }
        scanFeedback(true);
        setRack(r[2]);
        setScans((s) => [...s, code]);
        return setLast({ ok: true, text: `Counting rack ${r[2]} — scan its pieces.` });
      }
      const u = await resolveScan(code);
      if (u.kind !== "unit") {
        scanFeedback(false);
        return setLast({ ok: false, text: `${code}: not a size label we know.` });
      }
      scanFeedback(true);
      setPreview(null);
      setScans((s) => [...s, code]);
      setLast({ ok: true, text: `✓ ${u.title ?? code} · ${u.size}${rack ? ` (rack ${rack})` : ""}` });
    },
    [loc, mode, rack],
  );

  const review = async () => {
    setBusy(true);
    const r = await call<{ lines: CountLine[] }>("/api/admin/stock/count", "POST", { locationId, scanned: scans, zeroUnscanned: zero, preview: true }, "/admin/stock/scan");
    setBusy(false);
    if (!r.ok) return notify("error", r.message);
    setPreview(r.data.lines);
  };
  const post = async () => {
    setBusy(true);
    const r =
      mode === "count"
        ? await call<{ changed: number }>("/api/admin/stock/count", "POST", { locationId, scanned: scans, zeroUnscanned: zero, note, requestId }, "/admin/stock/scan")
        : await call<{ total: number }>("/api/admin/stock/scan", "POST", { locationId, reason: mode, scanned: scans, note, requestId }, "/admin/stock/scan");
    setBusy(false);
    if (!r.ok) return notify("error", r.message);
    notify("success", mode === "count" ? `Count posted — ${(r.data as { changed: number }).changed} sizes changed` : `${pieces} pieces posted at ${loc?.code}`);
    reset();
    setNote("");
  };

  const counted = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of scans) if (!RACK_RE.test(s)) m.set(s, (m.get(s) ?? 0) + 1);
    return [...m.entries()];
  }, [scans]);

  return (
    <div className="space-y-5">
      <PageHeader back title="Scan stock" description="Receive, record found or damaged pieces, or count a location by scanning. Every change is in the stock history." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card title="Where and what">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <ALabel>Location</ALabel>
                <ASelect label="Location" className="w-full" value={locationId} placeholder={locations ? "Choose a location" : "Loading…"} onValueChange={(v) => (setLocationId(v), reset())} options={(locations ?? []).map((l) => ({ value: l.id, label: `${l.code} · ${l.name}` }))} />
              </div>
              <div className="space-y-1.5">
                <ALabel>Job</ALabel>
                <ASelect
                  label="Job"
                  className="w-full"
                  value={mode}
                  onValueChange={(v) => (setMode(v as Mode), reset())}
                  options={[
                    { value: "receive", label: "Received (stock arrived)" },
                    { value: "found", label: "Found (not in the system)" },
                    { value: "damage", label: "Damaged / lost (remove)" },
                    { value: "count", label: "Stock count (by rack)" },
                  ]}
                />
              </div>
            </div>
            {loc?.code === "WH-01" && (mode === "found" || mode === "damage") ? <p className="mt-2 text-xs text-orange-700 dark:text-orange-400">For WH-01 use Admin → Inventory → Adjust for found / damaged pieces.</p> : null}
          </Card>
          <Card title={mode === "count" ? `Count${rack ? ` · rack ${rack}` : ""}` : "Scan pieces"}>
            <ScanBox onScan={(c) => void onScan(c)} last={last} disabled={busy || !loc} />
            {mode === "count" && !rack ? <p className="mt-2 text-xs text-muted-foreground">Tip: scan the rack label first (print them in Labels → Rack labels), then everything on that rack.</p> : null}
          </Card>
          {preview ? (
            <DataTable
              rows={preview}
              rowKey={(l) => `${l.productId}::${l.size}`}
              empty={{ title: "Nothing to change", description: "The counts match the system." }}
              columns={[
                { key: "u", header: "Unit", cell: (l) => `${l.productId} · ${l.size}` },
                { key: "s", header: "System", cell: (l) => l.system },
                { key: "c", header: "Counted", cell: (l) => l.counted },
                { key: "d", header: "Difference", cell: (l) => <span className={cn("tabular-nums font-semibold", l.counted < l.system ? "text-red-600 dark:text-red-400" : l.counted > l.system ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")}>{l.counted - l.system > 0 ? "+" : ""}{l.counted - l.system}</span> },
                { key: "r", header: "Racks", cell: (l) => l.racks.join(", ") || "—" },
              ]}
            />
          ) : counted.length ? (
            <Card title={`${pieces} pieces scanned`}>
              <ul className="divide-y divide-border text-sm">
                {counted.map(([code, n]) => (
                  <li key={code} className="flex justify-between py-1.5 font-mono text-xs">
                    <span>{code}</span>
                    <span className="tabular-nums">× {n}</span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : (
            <EmptyState title="Nothing scanned yet" description="Use a USB scanner anywhere on this page, or type a code." />
          )}
        </div>
        <div className="space-y-5">
          <Card title="Post">
            <div className="space-y-3">
              {mode === "count" ? (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-foreground" checked={zero} onChange={(e) => (setZero(e.target.checked), setPreview(null))} />
                  <span>
                    Full count of these products
                    <span className="block text-xs text-muted-foreground">Sizes of the scanned products that weren&apos;t scanned are set to 0.</span>
                  </span>
                </label>
              ) : null}
              <ATextarea rows={2} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" placeholder={mode === "count" ? "Who counted, count sheet no." : "Challan no. / what happened"} />
              {mode === "count" && !preview ? (
                <AButton className="w-full" variant="outline" loading={busy} disabled={pieces === 0} onClick={() => void review()}>
                  Review differences
                </AButton>
              ) : (
                <Confirm
                  trigger={
                    <AButton className="w-full" loading={busy} disabled={pieces === 0 || note.trim().length < 3}>
                      {mode === "count" ? "Post count" : `Post ${pieces} pieces`}
                    </AButton>
                  }
                  title={mode === "count" ? `Post the count at ${loc?.code}?` : `Post ${pieces} pieces at ${loc?.code}?`}
                  description={mode === "count" ? "Each unit's stock becomes the counted number. Recorded in the stock history." : mode === "damage" ? "These pieces are removed from stock." : "These pieces are added to stock."}
                  confirmLabel="Post"
                  onConfirm={() => post()}
                />
              )}
              {scans.length ? (
                <AButton variant="ghost" size="sm" onClick={reset}>
                  Start over
                </AButton>
              ) : null}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
