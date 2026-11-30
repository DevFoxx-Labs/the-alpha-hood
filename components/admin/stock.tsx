"use client";

import { Add01Icon, PackageIcon } from "@hugeicons/core-free-icons";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Location } from "@/lib/locations/types";
import { DEFAULT_WAREHOUSE_CODE, TYPE_LABEL } from "@/lib/locations/types";
import type { MatrixLocation, MatrixRow } from "@/lib/stock/service";
import { MANUAL_REASONS, type ManualReason, REASON_LABEL, type StockMovement } from "@/lib/stock/types";
import { cn } from "@/lib/utils";
import { adminApi, notify, useAdmin } from "./admin-shell";
import { call } from "./provider-kit";
import { AButton, AIcon, AInput, ALabel, ASelect, ATextarea, EmptyState, ErrorState, FormDialog, PageHeader, SearchBox, useUrlFilters } from "./ui";

/**
 * Admin → Stock by location (INV-01/02, HQ-12 "Where is it?"). Per product: a location × size grid with totals and
 * what the website can sell now. Tap a number for its movement history. Store / outlet stock is changed here
 * (receive / count / damage / found); the online warehouse WH-01 is changed in Admin → Inventory.
 */
type Matrix = { locations: MatrixLocation[]; rows: MatrixRow[]; total: number };
const REASON_HELP: Record<ManualReason, string> = {
  receive: "Stock arrived at this location (enter units per size).",
  count: "You counted the rack — enter the counted number per size; the difference is recorded.",
  damage: "Units damaged, lost or stolen (enter units per size to remove).",
  found: "Units found that weren't in the system.",
};

function useMatrix(url: string) {
  const [data, setData] = useState<Matrix | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    adminApi<Matrix>(url)
      .then((d) => !cancelled && (setData(d), setError(null)))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load."))
      .finally(() => !cancelled && setBusy(false));
    return () => {
      cancelled = true;
    };
  }, [url, tick]);
  const reload = useCallback(() => {
    setBusy(true);
    setTick((t) => t + 1);
  }, []);
  return { data, error, busy, reload };
}

export function StockScreen() {
  const { can } = useAdmin();
  const { params, set } = useUrlFilters("/admin/stock");
  const qs = params.toString();
  const { data, error, busy, reload } = useMatrix(`/api/admin/stock${qs ? `?${qs}` : ""}`);
  const [history, setHistory] = useState<{ location: string; row: MatrixRow; size: string } | null>(null);
  const [change, setChange] = useState<{ productId: string | null } | null>(null);
  const writable = can("inventory.write");

  return (
    <div className="space-y-5">
      <PageHeader
        title="Stock by location"
        description="Where every size is: the online warehouse and each store. Blue +n = in transit to that location. The website sells only from WH-01 for now."
        action={
          writable ? (
            <div className="flex flex-wrap gap-2">
              <AButton asChild variant="outline">
                <Link href="/admin/stock/scan">Scan stock / count</Link>
              </AButton>
              <AButton onClick={() => setChange({ productId: null })}>
                <AIcon icon={Add01Icon} /> Change store stock
              </AButton>
            </div>
          ) : null
        }
      />
      <div className="flex flex-wrap gap-3">
        <SearchBox value={params.get("q") ?? ""} onChange={(v) => set({ q: v || null })} placeholder="Product or SKU" />
        <ASelect
          label="Location"
          className="w-44"
          value={params.get("location") ?? "all"}
          onValueChange={(v) => set({ location: v === "all" ? null : v })}
          options={[{ value: "all", label: "All locations" }, ...(data?.locations ?? []).map((l) => ({ value: l.code, label: `${l.code} · ${l.name}` }))]}
        />
        <ASelect label="Stock" className="w-40" value={params.get("low") === "1" ? "low" : "all"} onValueChange={(v) => set({ low: v === "low" ? "1" : null })} options={[{ value: "all", label: "All products" }, { value: "low", label: "Low online (≤ 3)" }]} />
      </div>

      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !data ? (
        <div className="h-64 animate-pulse rounded-xl bg-muted" aria-busy="true" />
      ) : data.rows.length === 0 ? (
        <EmptyState title="No products match" description="Try adjusting your search or filters." />
      ) : (
        <div className={cn("space-y-4 transition-opacity", busy && "opacity-60")} aria-busy={busy || undefined}>
          {data.rows.map((row) => (
            <ProductGrid key={row.productId} row={row} locations={data.locations} onCell={(location, size) => setHistory({ location, row, size })} onChange={writable ? () => setChange({ productId: row.productId }) : undefined} />
          ))}
          {data.total > data.rows.length ? <p className="text-xs text-muted-foreground">Showing the first {data.rows.length} of {data.total} products — search to narrow down.</p> : null}
        </div>
      )}

      {history ? <HistoryDialog {...history} onClose={() => setHistory(null)} /> : null}
      {change && data ? (
        <ChangeStockDialog
          rows={data.rows}
          initialProduct={change.productId}
          onClose={() => setChange(null)}
          onDone={() => {
            setChange(null);
            reload();
          }}
        />
      ) : null}
    </div>
  );
}

function ProductGrid({ row, locations, onCell, onChange }: { row: MatrixRow; locations: MatrixLocation[]; onCell: (location: string, size: string) => void; onChange?: () => void }) {
  const sum = (bySize: Record<string, number>) => Object.values(bySize).reduce((a, b) => a + b, 0);
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card" aria-label={row.title}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold">{row.title}</h2>
          <p className="text-xs text-muted-foreground">
            {row.sku} · {row.total} on hand in all locations
          </p>
        </div>
        {onChange ? (
          <AButton variant="outline" size="sm" onClick={onChange}>
            Change store stock
          </AButton>
        ) : null}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted/40">
            <tr>
              <th scope="col" className="px-4 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Location
              </th>
              {row.sizes.map((s) => (
                <th key={s} scope="col" className="px-3 py-2 text-center text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {s}
                </th>
              ))}
              <th scope="col" className="px-4 py-2 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {locations.map((l) => (
              <tr key={l.code} className="border-b border-border last:border-0">
                <th scope="row" className="whitespace-nowrap px-4 py-2 text-left font-medium">
                  {l.code} <span className="font-normal text-muted-foreground">· {l.code === DEFAULT_WAREHOUSE_CODE ? "Online warehouse" : `${TYPE_LABEL[l.type]} ${l.name}`}</span>
                </th>
                {row.sizes.map((s) => {
                  const n = row.cells[l.code]?.[s] ?? 0;
                  const coming = row.inTransit[l.code]?.[s] ?? 0;
                  return (
                    <td key={s} className="px-1 py-1 text-center">
                      <button
                        type="button"
                        onClick={() => onCell(l.code, s)}
                        aria-label={`${l.code} ${s}: ${n} on hand${coming ? `, ${coming} in transit` : ""} — show history`}
                        className={cn("tabular h-8 min-w-10 rounded-md px-2 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", n === 0 && !coming ? "text-red-600 dark:text-red-400" : "text-foreground")}
                      >
                        {n}
                        {coming ? <span className="ml-1 text-[10px] font-semibold text-blue-600 dark:text-blue-400">+{coming}</span> : null}
                      </button>
                    </td>
                  );
                })}
                <td className="tabular px-4 py-2 text-right font-medium">{sum(row.cells[l.code] ?? {})}</td>
              </tr>
            ))}
            <tr className="bg-muted/20">
              <th scope="row" className="whitespace-nowrap px-4 py-2 text-left text-xs font-semibold text-muted-foreground">
                Website can sell now
              </th>
              {row.sizes.map((s) => (
                <td key={s} className={cn("tabular px-3 py-2 text-center text-xs font-semibold", row.onlineAvailable[s] <= 3 ? "text-red-600 dark:text-red-400" : "text-muted-foreground")} title={row.held[s] ? `${row.held[s]} held by checkouts` : undefined}>
                  {row.onlineAvailable[s]}
                  {row.held[s] ? <span className="font-normal"> ({row.held[s]} held)</span> : null}
                </td>
              ))}
              <td className="tabular px-4 py-2 text-right text-xs font-semibold text-muted-foreground">{sum(row.onlineAvailable)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

function HistoryDialog({ location, row, size, onClose }: { location: string; row: MatrixRow; size: string; onClose: () => void }) {
  const [moves, setMoves] = useState<StockMovement[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    adminApi<{ movements: StockMovement[] }>(`/api/admin/stock/history?${new URLSearchParams({ location, productId: row.productId, size })}`)
      .then((d) => !cancelled && setMoves(d.movements))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load."));
    return () => {
      cancelled = true;
    };
  }, [location, row.productId, size]);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`${row.title} · ${size}`} description={`Stock history at ${location}, newest first.`} submitLabel="Close" onSubmit={onClose}>
      {error ? (
        <ErrorState message={error} />
      ) : !moves ? (
        <div className="h-40 animate-pulse rounded-md bg-muted" aria-busy="true" />
      ) : moves.length === 0 ? (
        <p className="text-sm text-muted-foreground">No movements yet at this location.</p>
      ) : (
        <ul className="divide-y divide-border text-sm">
          {moves.map((m) => (
            <li key={m.ref} className="flex items-start justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="font-medium">{REASON_LABEL[m.reason] ?? m.reason}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {new Date(m.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                  {m.note ? ` · ${m.note}` : ""}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className={cn("tabular font-semibold", m.delta < 0 ? "text-red-600 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400")}>{m.delta > 0 ? `+${m.delta}` : m.delta}</p>
                <p className="tabular text-xs text-muted-foreground">→ {m.onHandAfter}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </FormDialog>
  );
}

function ChangeStockDialog({ rows, initialProduct, onClose, onDone }: { rows: MatrixRow[]; initialProduct: string | null; onClose: () => void; onDone: () => void }) {
  const [locations, setLocations] = useState<Location[] | null>(null);
  const [locationId, setLocationId] = useState("");
  const [productId, setProductId] = useState(initialProduct ?? rows[0]?.productId ?? "");
  const [reason, setReason] = useState<ManualReason>("receive");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // One key per dialog: a double click or a retry after a timeout applies the change once.
  const [requestId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    adminApi<{ locations: Location[] }>("/api/admin/locations")
      .then((d) => {
        const usable = d.locations.filter((l) => l.code !== DEFAULT_WAREHOUSE_CODE && l.status !== "closed");
        setLocations(usable);
        setLocationId((cur) => cur || usable[0]?.id || "");
      })
      .catch(() => setLocations([]));
  }, []);
  const row = rows.find((r) => r.productId === productId);
  const loc = locations?.find((l) => l.id === locationId);

  const submit = async () => {
    if (busy) return;
    const quantities = Object.fromEntries(Object.entries(qty).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Number(v)]));
    setBusy(true);
    const r = await call<{ applied: boolean }>("/api/admin/stock", "POST", { locationId, productId, reason, quantities, note, requestId }, "/admin/stock");
    setBusy(false);
    if (!r.ok) return notify("error", r.message);
    notify("success", r.data.applied ? "Stock updated" : "Already saved");
    onDone();
  };

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Change store stock" description="For stores, outlets and other warehouses. The online warehouse (WH-01) is changed in Admin → Inventory." submitLabel={busy ? "Saving…" : "Save"} onSubmit={() => void submit()}>
      {locations && locations.length === 0 ? (
        <EmptyState title="No store yet" description="Add a store in Stores & locations first." />
      ) : (
        <>
          <div className="space-y-1.5">
            <ALabel>Location</ALabel>
            <ASelect label="Location" className="w-full" value={locationId} onValueChange={setLocationId} options={(locations ?? []).map((l) => ({ value: l.id, label: `${l.code} · ${l.name}` }))} placeholder="Loading…" />
          </div>
          <div className="space-y-1.5">
            <ALabel>Product</ALabel>
            <ASelect
              label="Product"
              className="w-full"
              value={productId}
              onValueChange={(v) => {
                setProductId(v);
                setQty({});
              }}
              options={rows.map((r) => ({ value: r.productId, label: r.title }))}
            />
          </div>
          <div className="space-y-1.5">
            <ALabel>What happened</ALabel>
            <ASelect label="What happened" className="w-full" value={reason} onValueChange={(v) => setReason(v as ManualReason)} options={MANUAL_REASONS.map((r) => ({ value: r, label: REASON_LABEL[r] }))} />
            <p className="text-xs text-muted-foreground">{REASON_HELP[reason]}</p>
          </div>
          {row ? (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{reason === "count" ? "Counted per size" : "Units per size"}</legend>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {row.sizes.map((s) => (
                  <label key={s} className="space-y-1">
                    <span className="block text-xs text-muted-foreground">
                      {s}
                      {loc ? <span> · now {row.cells[loc.code]?.[s] ?? 0}</span> : null}
                    </span>
                    <AInput inputMode="numeric" value={qty[s] ?? ""} onChange={(e) => setQty((q) => ({ ...q, [s]: e.target.value.replace(/\D/g, "").slice(0, 5) }))} placeholder="—" className="h-9" />
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          <div className="space-y-1.5">
            <ALabel htmlFor="stk-note">Note</ALabel>
            <ATextarea id="stk-note" rows={2} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Delivery challan no., count sheet, what was damaged…" />
          </div>
          {loc ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <AIcon icon={PackageIcon} className="h-3.5 w-3.5" /> Saved as one change at {loc.code}; it appears in each size&apos;s history.
            </p>
          ) : null}
        </>
      )}
    </FormDialog>
  );
}
