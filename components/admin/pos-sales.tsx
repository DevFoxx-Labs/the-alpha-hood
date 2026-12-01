"use client";

import { useCallback, useEffect, useState } from "react";
import { Receipt } from "@/components/pos/receipt";
import { formatINR } from "@/lib/format";
import type { Location } from "@/lib/locations/types";
import { type PosSale, TENDER_LABEL } from "@/lib/pos/sale-types";
import { adminApi } from "./admin-shell";
import { AButton, ASelect, Card, DataTable, ErrorState, FormDialog, PageHeader, useUrlFilters } from "./ui";

/**
 * Admin → Stores → Store bills (POS-RPT-01, POS-BILL-07). Every counter bill with its tenders, and totals for the
 * filter. Read-only (`reports.read`): bills are tax records — mistakes are voided at the register (M1d), never edited.
 */
type Totals = { bills: number; items: number; payable: number; taxable: number; gst: number; cash: number; card: number; upi: number };
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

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

export function PosSalesScreen() {
  const { params, set } = useUrlFilters("/admin/store-bills");
  const qs = params.toString();
  const { data, error, reload } = useLoad<{ sales: PosSale[]; totals: Totals }>(`/api/admin/pos/sales${qs ? `?${qs}` : ""}`);
  const { data: locs } = useLoad<{ locations: Location[] }>("/api/admin/locations");
  const [open, setOpen] = useState<PosSale | null>(null);
  const stores = (locs?.locations ?? []).filter((l) => l.type === "store");
  const t = data?.totals;

  return (
    <div className="space-y-5">
      <PageHeader title="Store bills" description="Every bill made at a store counter. Bills can't be edited or deleted." />
      <div className="flex flex-wrap gap-3">
        <ASelect label="Store" className="w-48" value={params.get("store") ?? "all"} onValueChange={(v) => set({ store: v === "all" ? null : v })} options={[{ value: "all", label: "All stores" }, ...stores.map((l) => ({ value: l.code, label: `${l.code} · ${l.name}` }))]} />
      </div>
      {t ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            ["Sales", formatINR(t.payable), `${t.bills} bills · ${t.items} items`],
            ["GST in sales", formatINR(t.gst), `Taxable ${formatINR(t.taxable)}`],
            ["Cash", formatINR(t.cash), "Kept in the drawer"],
            ["Card + UPI (machine)", formatINR(t.card + t.upi), `Card ${formatINR(t.card)} · UPI ${formatINR(t.upi)}`],
          ].map(([label, value, sub]) => (
            <Card key={label} className="p-4">
              <p className="text-xs text-muted-foreground">{label}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
              <p className="mt-1 text-xs text-muted-foreground">{sub}</p>
            </Card>
          ))}
        </div>
      ) : null}
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <DataTable
          rows={data?.sales ?? null}
          rowKey={(s) => s.id}
          empty={{ title: "No store bills yet", description: "Bills appear here once a register sells." }}
          columns={[
            { key: "n", header: "Bill", cell: (s) => <span className="font-mono">{s.number}</span> },
            { key: "d", header: "When", cell: (s) => <span className="whitespace-nowrap">{when(s.createdAt)}</span> },
            { key: "s", header: "Store", cell: (s) => s.storeCode },
            { key: "c", header: "Cashier", cell: (s) => s.cashierName },
            { key: "p", header: "Paid by", cell: (s) => s.tenders.map((x) => TENDER_LABEL[x.type]).join(" + ") },
            { key: "t", header: "Total", className: "text-right", cell: (s) => <span className="tabular-nums">{formatINR(s.totals.payable)}</span> },
            {
              key: "a",
              header: <span className="sr-only">Actions</span>,
              className: "text-right",
              cell: (s) => (
                <AButton variant="ghost" size="sm" onClick={() => setOpen(s)} aria-label={`View bill ${s.number}`}>
                  View
                </AButton>
              ),
            },
          ]}
        />
      )}
      <FormDialog open={open !== null} onOpenChange={(o) => (o ? null : setOpen(null))} title={open ? `Bill ${open.number}` : ""} submitLabel="Done" onSubmit={() => setOpen(null)}>
        {open ? (
          <div className="rounded-lg border border-border bg-white">
            <Receipt sale={open} />
          </div>
        ) : null}
      </FormDialog>
    </div>
  );
}
