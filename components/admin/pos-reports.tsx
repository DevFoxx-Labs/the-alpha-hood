"use client";

import { Download01Icon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useState } from "react";
import { formatINR } from "@/lib/format";
import type { Location } from "@/lib/locations/types";
import { TENDER_LABEL, type TenderType } from "@/lib/pos/sale-types";
import { adminApi } from "./admin-shell";
import { AButton, AIcon, AInput, ASelect, Card, DataTable, EmptyState, ErrorState, PageHeader, StatusBadge, useUrlFilters } from "./ui";

/**
 * Admin → Stores → Store reports (POS-RPT-02…06): sales, cash, exceptions, commission and the GST month. Read-only
 * (`reports.read`); the GST CSV download is audited. Filters live in the URL.
 */
type Bucket = { key: string; label: string; bills: number; units: number; sales: number; returns: number; net: number };
type Sales = { totals: { bills: number; voided: number; units: number; sales: number; returns: number; net: number; averageBill: number; attachRate: number }; tenders: Record<string, number>; web: { orders: number; revenue: number } | null; by: Record<string, Bucket[]> };
type Cash = { perCashier: { staffId: string; shifts: number; variance: number; short: number; over: number; worst: number }[]; depositsVsCash: { storeCode: string; day: string; cashTaken: number; deposited: number; gap: number }[] };
type Exceptions = { rows: { kind: string; at: string; storeCode: string; staffName: string; approverId: string | null; amount: number; ref: string; note: string }[]; perPerson: { staffId: string; staffName: string; counts: Record<string, number>; amount: number }[] };
type Commission = { people: { staffId: string; name: string; units: number; sales: number; returns: number; net: number }[] };
type Att = { staffHours: { staffId: string; name: string; days: number; hours: number; clockedInNow: boolean }[] };
type Gst = { gstin: string; b2c: { rate: number; taxable: number; cgst: number; sgst: number; value: number }[]; b2b: { number: string; buyerGstin: string; buyer: string; value: number }[]; hsn: { hsn: string; rate: number; qty: number; taxable: number; value: number }[]; creditNotes: { number: string; against: string; value: number }[]; documents: { invoices: { first: string | null; last: string | null; total: number; cancelled: number }; creditNotes: { first: string | null; last: string | null; total: number } } };

const KINDS = [
  { value: "sales", label: "Sales" },
  { value: "cash", label: "Cash & deposits" },
  { value: "exceptions", label: "Exceptions" },
  { value: "commission", label: "Commission" },
  { value: "gst", label: "GST month" },
  { value: "attendance", label: "Attendance" },
];
const EXC_LABEL: Record<string, string> = { discount: "Hand discount", override: "Price changed", void: "Void", no_sale: "Drawer opened, no sale", return: "Return", own_sale_return: "Return of own sale", big_cash_refund: "Big cash refund", staff_purchase: "Staff purchase" };
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "medium", timeZone: "Asia/Kolkata" });

function useLoad<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!url) return;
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

function Kpis({ items }: { items: [string, string][] }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
      {items.map(([label, value]) => (
        <Card key={label} className="p-4">
          <p className="text-xs text-muted-foreground">{label}</p>
          <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
        </Card>
      ))}
    </div>
  );
}

function Buckets({ rows, title }: { rows: Bucket[]; title: string }) {
  return (
    <DataTable
      rows={rows}
      rowKey={(r) => r.key}
      empty={{ title: "No sales", description: "Nothing in this period." }}
      columns={[
        { key: "l", header: title, cell: (r) => <span className="break-words">{r.label}</span> },
        { key: "u", header: "Units", className: "text-right", cell: (r) => r.units },
        { key: "s", header: "Sales", className: "text-right", cell: (r) => <span className="tabular-nums">{formatINR(r.sales)}</span> },
        { key: "r", header: "Returns", className: "text-right", cell: (r) => <span className="tabular-nums">{r.returns ? formatINR(r.returns) : "—"}</span> },
        { key: "n", header: "Net", className: "text-right", cell: (r) => <span className="font-semibold tabular-nums">{formatINR(r.net)}</span> },
      ]}
    />
  );
}

export function PosReportsScreen() {
  const { params, set } = useUrlFilters("/admin/store-reports");
  const kind = params.get("kind") ?? "sales";
  const store = params.get("store") ?? "";
  const [thisMonth] = useState(() => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7));
  const month = params.get("month") ?? thisMonth;
  const [by, setBy] = useState("product");
  const { data: locs } = useLoad<{ locations: Location[] }>("/api/admin/locations");
  const stores = (locs?.locations ?? []).filter((l) => l.type === "store");
  const qs = new URLSearchParams({ kind, ...(store ? { store } : {}), ...(params.get("from") ? { from: params.get("from")! } : {}), ...(params.get("to") ? { to: params.get("to")! } : {}) }).toString();
  const reportUrl = kind === "gst" ? (store ? `/api/admin/pos/gst?store=${store}&month=${month}` : null) : kind === "attendance" ? `/api/admin/pos/attendance?${qs}` : `/api/admin/pos/reports?${qs}`;
  const { data, error, reload } = useLoad<Sales & Cash & Exceptions & Commission & Gst & Att>(reportUrl);

  return (
    <div className="space-y-5">
      <PageHeader title="Store reports" description="Counter sales, cash, exceptions, commission and the GST month. Voided bills are left out; returns are subtracted." />
      <div className="flex flex-wrap gap-3">
        <ASelect label="Report" className="w-44" value={kind} onValueChange={(v) => set({ kind: v })} options={KINDS} />
        <ASelect label="Store" className="w-48" value={store || "all"} onValueChange={(v) => set({ store: v === "all" ? null : v })} options={[...(kind === "gst" ? [] : [{ value: "all", label: "All stores" }]), ...stores.map((l) => ({ value: l.code, label: `${l.code} · ${l.name}` }))]} />
        {kind === "gst" ? (
          <AInput type="month" aria-label="Month" className="w-40" value={month} onChange={(e) => set({ month: e.target.value || null })} />
        ) : (
          <>
            <AInput type="date" aria-label="From" className="w-40" value={params.get("from") ?? ""} onChange={(e) => set({ from: e.target.value || null })} />
            <AInput type="date" aria-label="To" className="w-40" value={params.get("to") ?? ""} onChange={(e) => set({ to: e.target.value || null })} />
          </>
        )}
      </div>

      {kind === "gst" && !store ? (
        <EmptyState title="Choose a store" description="GST is per store GSTIN and month." />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !data ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : kind === "sales" ? (
        <div className="space-y-4">
          <Kpis
            items={[
              ["Net sales", formatINR(data.totals.net)],
              ["Bills", `${data.totals.bills}${data.totals.voided ? ` (+${data.totals.voided} void)` : ""}`],
              ["Average bill", formatINR(data.totals.averageBill)],
              ["Returns", formatINR(data.totals.returns)],
              ["Bills with a customer", `${data.totals.attachRate}%`],
            ]}
          />
          <p className="text-sm text-muted-foreground">
            {Object.entries(data.tenders)
              .map(([t, v]) => `${TENDER_LABEL[t as TenderType] ?? t} ${formatINR(v)}`)
              .join(" · ")}
            {data.web ? ` · Online in the same days: ${data.web.orders} orders, ${formatINR(data.web.revenue)}` : ""}
          </p>
          <ASelect
            label="Split by"
            className="w-48"
            value={by}
            onValueChange={setBy}
            options={[
              { value: "product", label: "Product" },
              { value: "size", label: "Size" },
              { value: "category", label: "Category" },
              { value: "store", label: "Store" },
              { value: "register", label: "Register" },
              { value: "cashier", label: "Cashier" },
              { value: "salesperson", label: "Salesperson" },
              { value: "hour", label: "Hour of day" },
            ]}
          />
          <Buckets rows={data.by[by] ?? []} title={by === "hour" ? "Hour" : by.charAt(0).toUpperCase() + by.slice(1)} />
        </div>
      ) : kind === "cash" ? (
        <div className="space-y-4">
          <Card title="Cash difference per cashier">
            <DataTable
              rows={data.perCashier}
              rowKey={(r) => r.staffId}
              empty={{ title: "No closed shifts", description: "Nothing in this period." }}
              columns={[
                { key: "s", header: "Staff id", cell: (r) => <span className="font-mono text-xs">{r.staffId}</span> },
                { key: "n", header: "Shifts", className: "text-right", cell: (r) => r.shifts },
                { key: "v", header: "Total difference", className: "text-right", cell: (r) => <span className={r.variance < 0 ? "font-semibold text-red-600 tabular-nums" : "tabular-nums"}>{formatINR(r.variance)}</span> },
                { key: "x", header: "Short / over", className: "text-right", cell: (r) => `${r.short} / ${r.over}` },
                { key: "w", header: "Worst", className: "text-right", cell: (r) => <span className="tabular-nums">{formatINR(r.worst)}</span> },
              ]}
            />
          </Card>
          <Card title="Cash taken vs bank deposits">
            <DataTable
              rows={data.depositsVsCash}
              rowKey={(r) => `${r.storeCode}-${r.day}`}
              empty={{ title: "Nothing yet", description: "No closed shifts or deposits in this period." }}
              columns={[
                { key: "d", header: "Day", cell: (r) => r.day },
                { key: "s", header: "Store", cell: (r) => r.storeCode },
                { key: "c", header: "Cash taken", className: "text-right", cell: (r) => <span className="tabular-nums">{formatINR(r.cashTaken)}</span> },
                { key: "p", header: "Deposited", className: "text-right", cell: (r) => <span className="tabular-nums">{formatINR(r.deposited)}</span> },
                { key: "g", header: "Not deposited", className: "text-right", cell: (r) => <span className={r.gap > 0 ? "font-semibold text-red-600 tabular-nums" : "tabular-nums"}>{formatINR(r.gap)}</span> },
              ]}
            />
          </Card>
        </div>
      ) : kind === "exceptions" ? (
        <div className="space-y-4">
          <Card title="Per person">
            <ul className="divide-y divide-border text-sm">
              {data.perPerson.map((p) => (
                <li key={p.staffId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>{p.staffName}</span>
                  <span className="flex flex-wrap gap-1">
                    {Object.entries(p.counts).map(([k, v]) => (
                      <StatusBadge key={k} status={k} label={`${EXC_LABEL[k] ?? k}: ${v}`} tone={k === "own_sale_return" || k === "void" ? "danger" : "warning"} />
                    ))}
                  </span>
                </li>
              ))}
              {data.perPerson.length === 0 ? <li className="py-2 text-muted-foreground">No exceptions in this period.</li> : null}
            </ul>
          </Card>
          <DataTable
            rows={data.rows}
            rowKey={(r) => `${r.kind}-${r.ref}-${r.at}`}
            empty={{ title: "No exceptions", description: "Nothing in this period." }}
            columns={[
              { key: "t", header: "When (IST)", cell: (r) => <span className="whitespace-nowrap">{when(r.at)}</span> },
              { key: "k", header: "What", cell: (r) => EXC_LABEL[r.kind] ?? r.kind },
              { key: "s", header: "Store", cell: (r) => r.storeCode },
              { key: "p", header: "By", cell: (r) => r.staffName },
              { key: "a", header: "Amount", className: "text-right", cell: (r) => (r.amount ? <span className="tabular-nums">{formatINR(r.amount)}</span> : "—") },
              { key: "r", header: "Ref", cell: (r) => <span className="font-mono text-xs">{r.ref}</span> },
              { key: "n", header: "Note", cell: (r) => <span className="break-words text-xs">{r.note}</span> },
            ]}
          />
        </div>
      ) : kind === "attendance" ? (
        <DataTable
          rows={data.staffHours}
          rowKey={(r) => r.staffId}
          empty={{ title: "No clock-ins", description: "Nobody clocked in during this period." }}
          columns={[
            { key: "n", header: "Person", cell: (r) => r.name },
            { key: "d", header: "Days", className: "text-right", cell: (r) => r.days },
            { key: "h", header: "Hours", className: "text-right", cell: (r) => <span className="tabular-nums">{r.hours}</span> },
            { key: "o", header: "Now", cell: (r) => (r.clockedInNow ? <StatusBadge status="in" label="Clocked in" tone="success" /> : "—") },
          ]}
        />
      ) : kind === "commission" ? (
        <DataTable
          rows={data.people}
          rowKey={(r) => r.staffId}
          empty={{ title: "No sales", description: "Nothing in this period." }}
          columns={[
            { key: "n", header: "Salesperson", cell: (r) => r.name },
            { key: "u", header: "Units", className: "text-right", cell: (r) => r.units },
            { key: "s", header: "Sales", className: "text-right", cell: (r) => <span className="tabular-nums">{formatINR(r.sales)}</span> },
            { key: "r", header: "Returns", className: "text-right", cell: (r) => <span className="tabular-nums">{formatINR(r.returns)}</span> },
            { key: "t", header: "Net (commission base)", className: "text-right", cell: (r) => <span className="font-semibold tabular-nums">{formatINR(r.net)}</span> },
          ]}
        />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">
              GSTIN <b className="font-mono">{data.gstin || "—"}</b> · Invoices {data.documents.invoices.first ?? "—"} … {data.documents.invoices.last ?? "—"} ({data.documents.invoices.total}, {data.documents.invoices.cancelled} cancelled) · Credit notes {data.documents.creditNotes.total}
            </p>
            <AButton asChild variant="outline">
              <a href={`/api/admin/pos/gst?store=${store}&month=${month}&format=csv`}>
                <AIcon icon={Download01Icon} /> GSTR-1 helper CSV
              </a>
            </AButton>
          </div>
          <Card title="B2C by rate">
            <ul className="text-sm">
              {data.b2c.map((r) => (
                <li key={r.rate} className="flex justify-between py-1">
                  <span>{r.rate}%</span>
                  <span className="tabular-nums">
                    taxable {formatINR(r.taxable)} · CGST {formatINR(r.cgst)} · SGST {formatINR(r.sgst)}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
          <Card title={`B2B invoices (${data.b2b.length}) · Credit notes (${data.creditNotes.length}) · HSN lines (${data.hsn.length})`}>
            <p className="text-sm text-muted-foreground">The full lists are in the CSV. The CA must confirm the GSTR-1 mapping.</p>
          </Card>
        </div>
      )}
    </div>
  );
}
