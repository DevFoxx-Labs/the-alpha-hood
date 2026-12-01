"use client";

import { useCallback, useEffect, useState } from "react";
import { formatINR } from "@/lib/format";
import type { Location } from "@/lib/locations/types";
import { type CashMovementType, MOVEMENT_LABEL } from "@/lib/pos/shift-types";
import { cn } from "@/lib/utils";
import { adminApi } from "./admin-shell";
import { AButton, ASelect, DataTable, ErrorState, FormDialog, PageHeader, StatusBadge, useUrlFilters } from "./ui";

/**
 * Admin → Stores → Shifts & cash (POS-SHIFT-04). Every register shift: float, cash in / out, expected vs counted,
 * the difference and who approved it. Read-only (`reports.read`); shifts change only on the register.
 */
type Row = {
  id: string;
  storeCode: string;
  status: "open" | "closed";
  stale: boolean;
  businessDate: string;
  openedAt: string;
  openedBy: string | null;
  float: number;
  floatDifference: number | null;
  movements: { type: CashMovementType; amount: number; reason: string; at: string; by: string | null; approvedBy: string | null }[];
  cashSales: number;
  expected: number;
  counted: number | null;
  variance: number | null;
  note: string | null;
  closedAt: string | null;
  closedBy: string | null;
  approvedBy: string | null;
};

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const signed = (n: number) => `${n > 0 ? "+" : ""}${formatINR(n)}`;

function useLoad<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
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

export function PosShiftsScreen() {
  const { params, set } = useUrlFilters("/admin/shifts");
  const qs = params.toString();
  const { data, error, reload } = useLoad<{ shifts: Row[] }>(`/api/admin/pos/shifts${qs ? `?${qs}` : ""}`);
  const { data: locs } = useLoad<{ locations: Location[] }>("/api/admin/locations");
  const [open, setOpen] = useState<Row | null>(null);
  const stores = (locs?.locations ?? []).filter((l) => l.type === "store");

  return (
    <div className="space-y-5">
      <PageHeader title="Shifts & cash" description="Every register shift: the float, cash in and out, what was expected and what was counted. Differences above the limit were approved by a store lead." />
      <div className="flex flex-wrap gap-3">
        <ASelect label="Store" className="w-48" value={params.get("store") ?? "all"} onValueChange={(v) => set({ store: v === "all" ? null : v })} options={[{ value: "all", label: "All stores" }, ...stores.map((l) => ({ value: l.code, label: `${l.code} · ${l.name}` }))]} />
        <ASelect label="Status" className="w-40" value={params.get("status") ?? "all"} onValueChange={(v) => set({ status: v === "all" ? null : v })} options={[{ value: "all", label: "All shifts" }, { value: "open", label: "Open" }, { value: "closed", label: "Closed" }]} />
      </div>
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <DataTable
          rows={data?.shifts ?? null}
          rowKey={(s) => s.id}
          empty={{ title: "No shifts yet", description: "Shifts appear here once a register opens one." }}
          columns={[
            { key: "d", header: "Business day", cell: (s) => <span className="whitespace-nowrap">{s.businessDate}</span> },
            { key: "s", header: "Store", cell: (s) => s.storeCode },
            {
              key: "st",
              header: "Status",
              cell: (s) => (s.stale ? <StatusBadge status="stale" label="Open from an earlier day" tone="warning" /> : <StatusBadge status={s.status} label={s.status === "open" ? "Open" : "Closed"} tone={s.status === "open" ? "active" : "neutral"} />),
            },
            { key: "o", header: "Opened by", cell: (s) => s.openedBy ?? "—" },
            { key: "f", header: "Float", className: "text-right", cell: (s) => <span className="tabular-nums">{formatINR(s.float)}</span> },
            { key: "e", header: "Expected", className: "text-right", cell: (s) => <span className="tabular-nums">{formatINR(s.expected)}</span> },
            { key: "c", header: "Counted", className: "text-right", cell: (s) => <span className="tabular-nums">{s.counted === null ? "—" : formatINR(s.counted)}</span> },
            { key: "v", header: "Difference", className: "text-right", cell: (s) => (s.variance === null ? "—" : <span className={cn("tabular-nums", s.variance !== 0 && "font-semibold text-red-600")}>{signed(s.variance)}</span>) },
            {
              key: "a",
              header: <span className="sr-only">Actions</span>,
              className: "text-right",
              cell: (s) => (
                <AButton variant="ghost" size="sm" onClick={() => setOpen(s)} aria-label={`Details of the shift opened ${when(s.openedAt)}`}>
                  Details
                </AButton>
              ),
            },
          ]}
        />
      )}
      <FormDialog open={open !== null} onOpenChange={(o) => (o ? null : setOpen(null))} title={open ? `Shift ${open.storeCode} · ${open.businessDate}` : ""} submitLabel="Done" onSubmit={() => setOpen(null)}>
        {open ? (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-2 gap-y-1">
              <dt>Opened</dt>
              <dd className="text-right">
                {when(open.openedAt)} · {open.openedBy ?? "—"}
              </dd>
              <dt>Float</dt>
              <dd className="text-right tabular-nums">
                {formatINR(open.float)}
                {open.floatDifference ? <span className="text-orange-700"> ({signed(open.floatDifference)} vs last close)</span> : null}
              </dd>
              <dt>Cash sales</dt>
              <dd className="text-right tabular-nums">{formatINR(open.cashSales)}</dd>
              <dt>Expected</dt>
              <dd className="text-right tabular-nums">{formatINR(open.expected)}</dd>
              {open.closedAt ? (
                <>
                  <dt>Closed</dt>
                  <dd className="text-right">
                    {when(open.closedAt)} · {open.closedBy ?? "—"}
                  </dd>
                  <dt>Counted</dt>
                  <dd className="text-right tabular-nums">{formatINR(open.counted ?? 0)}</dd>
                  <dt>Difference</dt>
                  <dd className={cn("text-right tabular-nums", open.variance && "font-semibold text-red-600")}>{signed(open.variance ?? 0)}</dd>
                  {open.approvedBy ? (
                    <>
                      <dt>Approved by</dt>
                      <dd className="text-right">{open.approvedBy}</dd>
                    </>
                  ) : null}
                </>
              ) : null}
            </dl>
            {open.note ? <p className="rounded-lg border border-border p-3">{open.note}</p> : null}
            <div>
              <h3 className="mb-2 font-semibold">Cash in / out</h3>
              {open.movements.length ? (
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {open.movements.map((m, i) => (
                    <li key={i} className="flex items-start justify-between gap-3 px-3 py-2">
                      <span className="min-w-0">
                        <span className="font-medium">{MOVEMENT_LABEL[m.type]}</span> · <span className="break-words">{m.reason}</span>
                        <span className="block text-xs text-muted-foreground">
                          {when(m.at)} · {m.by ?? "—"}
                          {m.approvedBy ? ` · witnessed by ${m.approvedBy}` : ""}
                        </span>
                      </span>
                      <span className="shrink-0 tabular-nums">{m.type === "no_sale" ? "—" : formatINR(m.amount)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">None.</p>
              )}
            </div>
          </div>
        ) : null}
      </FormDialog>
    </div>
  );
}
