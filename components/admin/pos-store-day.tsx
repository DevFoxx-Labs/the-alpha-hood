"use client";

import { useCallback, useEffect, useState } from "react";
import { formatINR } from "@/lib/format";
import type { Location } from "@/lib/locations/types";
import type { PosDeposit } from "@/lib/pos/records-store";
import { adminApi, notify, useAdmin } from "./admin-shell";
import { AButton, AInput, ASelect, Card, Confirm, DataTable, EmptyState, ErrorState, PageHeader, StatusBadge, useUrlFilters } from "./ui";

/**
 * Admin → Stores → Store today (POS-RPT-01) and Bank deposits (POS-SHIFT-04). Read-only numbers for the owner /
 * finance; deposits are reconciled or disputed here (`pos.deposits`, audited). Hiding the buttons is not the control:
 * every route checks its permission on the server.
 */
type Day = {
  date: string;
  kpis: { sales: number; bills: number; averageBill: number; unitsPerBill: number; cashInDrawers: number };
  tenders: { cash: number; card: number; upiMachine: number; upiQr: number };
  cashTaken: number;
  queue: { kind: "stale_shift" | "refund_due" | "deposit" | "void" | "discount" | "return"; id: string; storeCode: string; text: string }[];
};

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

function StoreFilter({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const { data } = useLoad<{ locations: Location[] }>("/api/admin/locations");
  const stores = (data?.locations ?? []).filter((l) => l.type === "store");
  return <ASelect label="Store" className="w-48" value={value ?? "all"} onValueChange={(v) => onChange(v === "all" ? null : v)} options={[{ value: "all", label: "All stores" }, ...stores.map((l) => ({ value: l.code, label: `${l.code} · ${l.name}` }))]} />;
}

const TONE = { stale_shift: "danger", refund_due: "danger", deposit: "pending", void: "warning", discount: "warning", return: "neutral" } as const;
const KIND = { stale_shift: "Shift open", refund_due: "Refund due", deposit: "Deposit", void: "Void", discount: "Discount", return: "Return" } as const;

export function StoreDayScreen() {
  const { params, set } = useUrlFilters("/admin/store-today");
  const qs = params.toString();
  const { data, error, reload } = useLoad<Day>(`/api/admin/pos/today${qs ? `?${qs}` : ""}`);
  const k = data?.kpis;
  return (
    <div className="space-y-5">
      <PageHeader title="Store today" description="Today's counter sales (after returns) and what needs doing. Voided bills are not counted." />
      <div className="flex flex-wrap gap-3">
        <StoreFilter value={params.get("store")} onChange={(v) => set({ store: v })} />
        <AInput type="date" aria-label="Day" className="w-44" value={params.get("date") ?? data?.date ?? ""} onChange={(e) => set({ date: e.target.value || null })} />
      </div>
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            {[
              ["Sales", k ? formatINR(k.sales) : "…"],
              ["Bills", k ? String(k.bills) : "…"],
              ["Average bill", k ? formatINR(k.averageBill) : "…"],
              ["Items per bill", k ? String(k.unitsPerBill) : "…"],
              ["Cash in drawers now", k ? formatINR(k.cashInDrawers) : "…"],
            ].map(([label, value]) => (
              <Card key={label} className="p-4">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
              </Card>
            ))}
          </div>
          {data ? (
            <p className="text-sm text-muted-foreground">
              Cash {formatINR(data.tenders.cash)} · Card {formatINR(data.tenders.card)} · UPI machine {formatINR(data.tenders.upiMachine)} · UPI QR {formatINR(data.tenders.upiQr)} · Cash taken by shifts {formatINR(data.cashTaken)}
            </p>
          ) : null}
          <Card title="To do">
            {data && data.queue.length === 0 ? (
              <EmptyState title="Nothing waiting" description="No open shifts from earlier days, refunds, deposits, voids or hand discounts." />
            ) : (
              <ul className="divide-y divide-border text-sm">
                {(data?.queue ?? []).map((q) => (
                  <li key={`${q.kind}-${q.id}`} className="flex flex-wrap items-center gap-2 py-2">
                    <StatusBadge status={q.kind} label={KIND[q.kind]} tone={TONE[q.kind]} />
                    <span className="text-muted-foreground">{q.storeCode}</span>
                    <span className="min-w-0 break-words">{q.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

const DEP_TONE = { recorded: "pending", reconciled: "success", disputed: "danger" } as const;
const DEP_LABEL = { recorded: "To check", reconciled: "Matched", disputed: "Disputed" } as const;

export function DepositsScreen() {
  const { can } = useAdmin();
  const { params, set } = useUrlFilters("/admin/deposits");
  const qs = params.toString();
  const { data, error, reload } = useLoad<{ deposits: PosDeposit[] }>(`/api/admin/pos/deposits${qs ? `?${qs}` : ""}`);
  const [note, setNote] = useState("");

  async function review(d: PosDeposit, outcome: "reconciled" | "disputed") {
    try {
      await adminApi(`/api/admin/pos/deposits/${d.id}`, { method: "POST", body: { outcome, note } });
      notify("success", outcome === "reconciled" ? `Deposit ${d.slipNo} matched.` : `Deposit ${d.slipNo} disputed.`);
      setNote("");
      reload();
    } catch (e) {
      notify("error", e instanceof Error ? e.message : "Couldn't save.");
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader title="Bank deposits" description="Store cash paid into the bank, as recorded by the store lead. Check each one against the bank statement." />
      <div className="flex flex-wrap gap-3">
        <StoreFilter value={params.get("store")} onChange={(v) => set({ store: v })} />
        <ASelect label="Status" className="w-40" value={params.get("status") ?? "all"} onValueChange={(v) => set({ status: v === "all" ? null : v })} options={[{ value: "all", label: "All" }, { value: "recorded", label: "To check" }, { value: "reconciled", label: "Matched" }, { value: "disputed", label: "Disputed" }]} />
      </div>
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <DataTable
          rows={data?.deposits ?? null}
          rowKey={(d) => d.id}
          empty={{ title: "No deposits", description: "Store leads record deposits on the register." }}
          columns={[
            { key: "d", header: "Cash of", cell: (d) => <span className="whitespace-nowrap">{d.businessDate}</span> },
            { key: "s", header: "Store", cell: (d) => d.storeCode },
            { key: "b", header: "Bank · slip", cell: (d) => <span className="break-words">{d.bank} · <span className="font-mono">{d.slipNo}</span></span> },
            { key: "a", header: "Amount", className: "text-right", cell: (d) => <span className="tabular-nums">{formatINR(d.amount)}</span> },
            { key: "r", header: "Recorded by", cell: (d) => d.recordedByName },
            { key: "t", header: "Status", cell: (d) => <StatusBadge status={d.status} label={DEP_LABEL[d.status]} tone={DEP_TONE[d.status]} /> },
            {
              key: "x",
              header: <span className="sr-only">Actions</span>,
              className: "text-right",
              cell: (d) =>
                d.status === "recorded" && can("pos.deposits") ? (
                  <span className="flex justify-end gap-1">
                    <Confirm trigger={<AButton size="sm" variant="outline">Matched</AButton>} title={`Mark ${d.slipNo} as matched?`} description={`${formatINR(d.amount)} from ${d.storeCode} is on the bank statement. This can't be undone.`} confirmLabel="Mark matched" onConfirm={() => review(d, "reconciled")} />
                    <Confirm trigger={<AButton size="sm" variant="ghost">Dispute</AButton>} title={`Dispute ${d.slipNo}?`} description="Say what doesn't match. The store lead sees it on the register." confirmLabel="Dispute" destructive onConfirm={() => review(d, "disputed")}>
                      <AInput aria-label="What doesn't match" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. bank shows ₹1,000 less" />
                    </Confirm>
                  </span>
                ) : d.review?.note ? (
                  <span className="text-xs text-muted-foreground">{d.review.note}</span>
                ) : null,
            },
          ]}
        />
      )}
    </div>
  );
}
