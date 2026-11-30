"use client";

import { Add01Icon, ArrowRight01Icon, Cancel01Icon, Delete02Icon, TruckDeliveryIcon } from "@hugeicons/core-free-icons";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Location } from "@/lib/locations/types";
import { DEFAULT_WAREHOUSE_CODE } from "@/lib/locations/types";
import type { MatrixLocation, MatrixRow } from "@/lib/stock/service";
import { type Transfer, TRANSFER_STATUS_LABEL, TRANSFER_STATUSES, type TransferStatus } from "@/lib/stock/types";
import { cn } from "@/lib/utils";
import { adminApi, notify, useAdmin } from "./admin-shell";
import { ScanTally, useScanTally } from "./scan/scan-tally";
import { call } from "./provider-kit";
import { AButton, AIcon, AInput, ALabel, ASelect, ATextarea, Card, Confirm, DataTable, EmptyState, ErrorState, PageHeader, StatusBadge, useUrlFilters } from "./ui";

/**
 * Admin → Transfers (INV-05). Move stock between the online warehouse and stores:
 * request → dispatch (stock leaves the source; "in transit") → receive (what arrived; shortfall written off with a
 * note) — or cancel before dispatch. Every step is one database transaction on the server.
 */
const TONE: Record<TransferStatus, "pending" | "active" | "success" | "neutral"> = { requested: "pending", dispatched: "active", received: "success", cancelled: "neutral" };
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
const units = (t: Transfer) => t.lines.reduce((n, l) => n + l.qty, 0);

function useLoad<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    if (!url) return;
    adminApi<T>(url)
      .then((d) => !cancelled && (setData(d), setError(null)))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load."));
    return () => {
      cancelled = true;
    };
  }, [url, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, reload };
}

// ── List ──────────────────────────────────────────────────────────────────────────────────────────

export function TransfersScreen() {
  const { can } = useAdmin();
  const { params, set } = useUrlFilters("/admin/transfers");
  const qs = params.toString();
  const { data, error, reload } = useLoad<{ transfers: Transfer[] }>(`/api/admin/transfers${qs ? `?${qs}` : ""}`);
  const { data: locs } = useLoad<{ locations: Location[] }>("/api/admin/locations");
  return (
    <div className="space-y-5">
      <PageHeader
        title="Transfers"
        description="Send stock from the online warehouse to a store, between stores, or back. Stock leaves on dispatch and arrives on receive."
        action={
          can("inventory.write") ? (
            <AButton asChild>
              <Link href="/admin/transfers/new">
                <AIcon icon={Add01Icon} /> New transfer
              </Link>
            </AButton>
          ) : null
        }
      />
      <div className="flex flex-wrap gap-3">
        <ASelect label="Status" className="w-40" value={params.get("status") ?? "all"} onValueChange={(v) => set({ status: v === "all" ? null : v })} options={[{ value: "all", label: "All statuses" }, ...TRANSFER_STATUSES.map((s) => ({ value: s, label: TRANSFER_STATUS_LABEL[s] }))]} />
        <ASelect label="Location" className="w-48" value={params.get("location") ?? "all"} onValueChange={(v) => set({ location: v === "all" ? null : v })} options={[{ value: "all", label: "All locations" }, ...(locs?.locations ?? []).map((l) => ({ value: l.code, label: `${l.code} · ${l.name}` }))]} />
      </div>
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <DataTable
          rows={data?.transfers ?? null}
          rowKey={(t) => t.id}
          empty={{ title: "No transfers", description: can("inventory.write") ? "Start one with “New transfer”." : "Try adjusting your filters." }}
          columns={[
            { key: "n", header: "Transfer", cell: (t) => <span className="font-mono">{t.number}</span> },
            {
              key: "r",
              header: "Route",
              cell: (t) => (
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  {t.fromCode} <AIcon icon={ArrowRight01Icon} className="h-3.5 w-3.5" /> {t.toCode}
                  {t.interState ? <StatusBadge status="interstate" label="Inter-state" tone="warning" /> : null}
                </span>
              ),
            },
            { key: "u", header: "Units", cell: (t) => units(t) },
            { key: "s", header: "Status", cell: (t) => <StatusBadge status={t.status} label={TRANSFER_STATUS_LABEL[t.status]} tone={TONE[t.status]} /> },
            { key: "d", header: "Updated", cell: (t) => when(t.updatedAt) },
            {
              key: "o",
              header: <span className="sr-only">Actions</span>,
              className: "text-right",
              cell: (t) => (
                <AButton variant="ghost" size="sm" asChild>
                  <Link href={`/admin/transfers/${t.id}`} aria-label={`Open ${t.number}`}>
                    Open
                  </Link>
                </AButton>
              ),
            },
          ]}
        />
      )}
    </div>
  );
}

// ── New ───────────────────────────────────────────────────────────────────────────────────────────

type Draft = { productId: string; size: string; qty: number };

export function NewTransferScreen() {
  const router = useRouter();
  const { data: locs, error: locError } = useLoad<{ locations: Location[] }>("/api/admin/locations");
  const { data: stock } = useLoad<{ locations: MatrixLocation[]; rows: MatrixRow[] }>("/api/admin/stock");
  const usable = useMemo(() => (locs?.locations ?? []).filter((l) => l.status !== "closed"), [locs]);
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [productId, setProductId] = useState("");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [lines, setLines] = useState<Draft[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const from = usable.find((l) => l.id === fromId);
  const to = usable.find((l) => l.id === toId);
  const row = stock?.rows.find((r) => r.productId === productId);
  /** What the source can send now (WH-01: what the website isn't holding for a checkout). */
  const free = (r: MatrixRow, size: string) => (!from ? null : from.code === DEFAULT_WAREHOUSE_CODE ? r.onlineAvailable[size] : (r.cells[from.code]?.[size] ?? 0));
  const title = (pid: string) => stock?.rows.find((r) => r.productId === pid)?.title ?? pid;

  if (locError) return <ErrorState message={locError} />;

  const addLines = () => {
    if (!row) return;
    const add: Draft[] = [];
    for (const [size, v] of Object.entries(qty)) {
      const n = Number(v);
      if (!v || !Number.isInteger(n) || n < 1) continue;
      add.push({ productId: row.productId, size, qty: n });
    }
    if (add.length === 0) return notify("error", "Enter a quantity for at least one size.");
    setLines((cur) => [...cur.filter((l) => !add.some((a) => a.productId === l.productId && a.size === l.size)), ...add]);
    setQty({});
  };

  const submit = async () => {
    setBusy(true);
    const r = await call<{ transfer: Transfer }>("/api/admin/transfers", "POST", { fromId, toId, lines, note }, "/admin/transfers/new");
    setBusy(false);
    if (!r.ok) return notify("error", r.message);
    notify("success", `${r.data.transfer.number} requested — dispatch it when the parcel leaves`);
    router.replace(`/admin/transfers/${r.data.transfer.id}`);
  };

  return (
    <div className="space-y-5">
      <PageHeader back title="New transfer" description="Nothing moves until you dispatch it. Then the stock leaves the source and shows as in transit." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card title="Route">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <ALabel>From</ALabel>
                <ASelect label="From" className="w-full" value={fromId} placeholder="Choose source" onValueChange={setFromId} options={usable.map((l) => ({ value: l.id, label: `${l.code} · ${l.name}` }))} />
              </div>
              <div className="space-y-1.5">
                <ALabel>To</ALabel>
                <ASelect label="To" className="w-full" value={toId} placeholder="Choose destination" onValueChange={setToId} options={usable.filter((l) => l.id !== fromId).map((l) => ({ value: l.id, label: `${l.code} · ${l.name}` }))} />
              </div>
            </div>
            {from && to && from.address.state && to.address.state && from.address.state !== to.address.state ? (
              <p className="mt-3 rounded-md bg-orange-50 px-3 py-2 text-xs text-orange-800 dark:bg-orange-950/30 dark:text-orange-300">
                {from.address.state} → {to.address.state}: a transfer between states usually needs a tax invoice and an e-way bill, not just a delivery challan. Confirm with your CA.
              </p>
            ) : null}
          </Card>

          <Card title="Add products">
            <div className="space-y-3">
              <ASelect
                label="Product"
                className="w-full"
                value={productId}
                placeholder={stock ? "Choose a product" : "Loading…"}
                onValueChange={(v) => {
                  setProductId(v);
                  setQty({});
                }}
                options={(stock?.rows ?? []).map((r) => ({ value: r.productId, label: r.title }))}
              />
              {row ? (
                <>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                    {row.sizes.map((s) => {
                      const f = free(row, s);
                      return (
                        <label key={s} className="space-y-1">
                          <span className="block text-xs text-muted-foreground">
                            {s}
                            {f !== null ? <span> · {f} free</span> : null}
                          </span>
                          <AInput inputMode="numeric" className="h-9" placeholder="—" value={qty[s] ?? ""} onChange={(e) => setQty((q) => ({ ...q, [s]: e.target.value.replace(/\D/g, "").slice(0, 5) }))} />
                        </label>
                      );
                    })}
                  </div>
                  <AButton type="button" variant="outline" size="sm" onClick={addLines}>
                    <AIcon icon={Add01Icon} /> Add to transfer
                  </AButton>
                </>
              ) : null}
            </div>
          </Card>

          <Card title={`Lines (${lines.length})`}>
            {lines.length === 0 ? (
              <p className="text-sm text-muted-foreground">No lines yet — choose a product above and enter quantities per size.</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {lines.map((l) => (
                  <li key={`${l.productId}::${l.size}`} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0 truncate">
                      {title(l.productId)} · <b>{l.size}</b>
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="tabular">× {l.qty}</span>
                      <AButton type="button" variant="ghost" size="sm" aria-label={`Remove ${title(l.productId)} ${l.size}`} onClick={() => setLines((cur) => cur.filter((x) => x !== l))}>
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
          <Card title="Note (optional)">
            <ATextarea rows={3} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why, courier, challan no.…" aria-label="Note" />
          </Card>
          <AButton className="w-full" loading={busy} disabled={!fromId || !toId || lines.length === 0} onClick={() => void submit()}>
            Request transfer ({lines.reduce((n, l) => n + l.qty, 0)} units)
          </AButton>
        </div>
      </div>
    </div>
  );
}

// ── Detail ────────────────────────────────────────────────────────────────────────────────────────

export function TransferScreen() {
  const { id } = useParams<{ id: string }>();
  const { data, error, reload } = useLoad<{ transfer: Transfer; titles: Record<string, string> }>(`/api/admin/transfers/${id}`);
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return <div className="h-64 animate-pulse rounded-xl bg-muted" aria-busy="true" />;
  return <TransferDetail key={data.transfer.version} t={data.transfer} titles={data.titles} reload={reload} />;
}

function TransferDetail({ t, titles, reload }: { t: Transfer; titles: Record<string, string>; reload: () => void }) {
  const { can } = useAdmin();
  const writable = can("inventory.write");
  const [received, setReceived] = useState<string[]>(() => t.lines.map((l) => String(l.received ?? l.qty)));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // CODE-50: scan out / scan in. Once anything is scanned, the scans (not typed numbers) go to the server.
  const tallyLines = useMemo(() => t.lines.map((l) => ({ productId: l.productId, size: l.size, qty: l.qty, title: titles[l.productId] ?? l.productId })), [t.lines, titles]);
  const tally = useScanTally(tallyLines);
  const scanning = tally.scans.length > 0;
  const receivedNow = scanning ? tally.count : received.map((v) => Number(v) || 0);
  const short = t.lines.reduce((n, l, i) => n + l.qty - (receivedNow[i] ?? 0), 0);

  const act = async (action: "dispatch" | "receive" | "cancel") => {
    setBusy(true);
    const body = { action, version: t.version, note, ...(action !== "cancel" && scanning ? { scanned: tally.scans } : action === "receive" ? { received: receivedNow } : {}) };
    const r = await call<{ transfer: Transfer }>(`/api/admin/transfers/${t.id}`, "POST", body, `/admin/transfers/${t.id}`);
    setBusy(false);
    if (!r.ok) {
      notify("error", r.message);
      return reload();
    }
    notify("success", action === "dispatch" ? "Dispatched — stock is in transit" : action === "receive" ? "Received — stock is at the destination" : "Transfer cancelled");
    reload();
  };

  return (
    <div className="space-y-5">
      <PageHeader back title={t.number} description={`${t.fromCode} → ${t.toCode} · ${units(t)} units · ${TRANSFER_STATUS_LABEL[t.status]}`} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card title="Lines">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/40">
                  <tr>
                    {["Product", "Size", "Sent", "Received"].map((h) => (
                      <th key={h} scope="col" className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {t.lines.map((l, i) => (
                    <tr key={`${l.productId}::${l.size}`} className="border-b border-border last:border-0">
                      <td className="px-3 py-2 font-medium">{titles[l.productId] ?? l.productId}</td>
                      <td className="px-3 py-2">{l.size}</td>
                      <td className="tabular px-3 py-2">{l.qty}</td>
                      <td className="px-3 py-2">
                        {t.status === "dispatched" && writable ? (
                          <AInput aria-label={`Received ${l.size}`} inputMode="numeric" className="h-8 w-20" value={scanning ? String(tally.count[i] ?? 0) : received[i]} readOnly={scanning} onChange={(e) => setReceived((r) => r.map((v, j) => (j === i ? e.target.value.replace(/\D/g, "").slice(0, 5) : v)))} />
                        ) : l.received === null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <span className={cn("tabular", l.received < l.qty && "font-semibold text-red-600 dark:text-red-400")}>{l.received}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title="History">
            <ol className="space-y-2 text-sm">
              {t.events.map((e, i) => (
                <li key={i} className="flex flex-wrap items-baseline justify-between gap-2">
                  <span>
                    <b className="capitalize">{e.action}</b>
                    {e.note ? <span className="text-muted-foreground"> — {e.note}</span> : null}
                  </span>
                  <span className="text-xs text-muted-foreground">{when(e.at)}</span>
                </li>
              ))}
            </ol>
          </Card>
        </div>

        <div className="space-y-5">
          <Card title="Status">
            <StatusBadge status={t.status} label={TRANSFER_STATUS_LABEL[t.status]} tone={TONE[t.status]} />
            {t.interState ? <p className="mt-3 text-xs text-orange-700 dark:text-orange-400">Between states: send with a tax invoice + e-way bill (confirm with your CA).</p> : null}
          </Card>

          {writable && (t.status === "requested" || t.status === "dispatched") ? (
            <Card title={t.status === "requested" ? "Dispatch" : "Receive"}>
              <div className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  {t.status === "requested"
                    ? `Pack and send it, then dispatch: ${units(t)} units leave ${t.fromCode} now and show as in transit.`
                    : short > 0
                      ? `${short} unit${short === 1 ? "" : "s"} short — they will be written off as lost in transit. Add a note.`
                      : `Check the parcel against the sent quantities; change any that didn't arrive.`}
                </p>
                <details className="rounded-md border border-border p-2" open={scanning}>
                  <summary className="cursor-pointer text-sm font-medium">{t.status === "requested" ? "Scan the parcel (scan out)" : "Scan what arrived (scan in)"}</summary>
                  <div className="mt-2 space-y-2">
                    <ScanTally lines={tallyLines} tally={tally} disabled={busy} />
                    {scanning ? (
                      <AButton type="button" variant="ghost" size="sm" onClick={tally.reset}>
                        Start over
                      </AButton>
                    ) : null}
                  </div>
                </details>
                <ATextarea rows={2} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t.status === "requested" ? "Courier / AWB / challan no. (optional)" : "Who checked, what was missing…"} aria-label="Note" />
                {t.status === "requested" ? (
                  <Confirm
                    trigger={
                      <AButton className="w-full" loading={busy}>
                        <AIcon icon={TruckDeliveryIcon} /> Dispatch
                      </AButton>
                    }
                    title={`Dispatch ${t.number}?`}
                    description={`${units(t)} units leave ${t.fromCode} now.${t.fromCode === DEFAULT_WAREHOUSE_CODE ? " The website stops selling them." : ""}`}
                    confirmLabel="Dispatch"
                    onConfirm={() => act("dispatch")}
                  />
                ) : (
                  <Confirm
                    trigger={
                      <AButton className="w-full" loading={busy}>
                        Receive at {t.toCode}
                      </AButton>
                    }
                    title={`Receive ${t.number}?`}
                    description={short > 0 ? `${units(t) - short} units go into ${t.toCode}; ${short} are written off as lost in transit.` : `${units(t)} units go into ${t.toCode}.`}
                    confirmLabel="Receive"
                    onConfirm={() => act("receive")}
                  />
                )}
              </div>
            </Card>
          ) : null}

          {writable && t.status === "requested" ? (
            <Card title="Cancel" className="border-destructive/30">
              <p className="mb-3 text-xs text-muted-foreground">Nothing has moved yet. Add a reason in the note box above.</p>
              <Confirm
                trigger={
                  <AButton variant="outline" className="w-full" disabled={busy}>
                    <AIcon icon={Cancel01Icon} /> Cancel transfer
                  </AButton>
                }
                title={`Cancel ${t.number}?`}
                description="It can't be dispatched afterwards. Make a new transfer if needed."
                confirmLabel="Cancel transfer"
                destructive
                onConfirm={() => act("cancel")}
              />
            </Card>
          ) : null}
          {t.status === "requested" || t.status === "dispatched" ? null : <EmptyState title="Closed" description={t.status === "received" ? "This transfer is complete." : "This transfer was cancelled; nothing moved."} />}
        </div>
      </div>
    </div>
  );
}
