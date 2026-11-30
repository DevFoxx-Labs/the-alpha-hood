"use client";

import { BarCode01Icon, PrinterIcon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BarcodeLabel } from "@/components/labels/barcode-label";
import { barcodeFit, LABEL_TEMPLATES, type LabelJob, type LabelTemplate, MAX_LABELS_PER_JOB, TEMPLATE_SPECS } from "@/lib/codes/label-types";
import { normaliseSize } from "@/lib/codes/format";
import type { MatrixRow } from "@/lib/stock/service";
import type { Transfer } from "@/lib/stock/types";
import { adminApi, notify } from "./admin-shell";
import { call } from "./provider-kit";
import { AButton, AIcon, AInput, ALabel, ASelect, ATextarea, Card, DataTable, ErrorState, PageHeader } from "./ui";

/**
 * Admin → Catalogue → Labels (CODE-30/31). Choose what to print — a product (quantities per size), a dispatched
 * transfer, or scanned codes — and a template; the server builds the job (SKUs from the catalogue, capped, audited,
 * SKUs locked) and the print page shows the labels at real size.
 */
type Source = "product" | "transfer" | "scan" | "racks";
type JobRow = { id: string; createdAt: string; template: LabelTemplate; total: number; source: LabelJob["source"]; lines: number };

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
  return { data, error, reload: useCallback(() => setTick((t) => t + 1), []) };
}

const openPrint = (id: string) => window.open(`/admin/print/labels/${id}`, "_blank", "noopener");

export function LabelsScreen() {
  const [source, setSource] = useState<Source>("product");
  const [template, setTemplate] = useState<LabelTemplate>("bag-203");
  const { data: stock, error: stockError } = useLoad<{ rows: MatrixRow[] }>(source === "product" ? "/api/admin/stock" : null);
  const { data: transfers } = useLoad<{ transfers: Transfer[] }>(source === "transfer" ? "/api/admin/transfers?status=dispatched" : null);
  const { data: jobs, reload: reloadJobs } = useLoad<{ jobs: JobRow[] }>("/api/admin/labels");
  const [productId, setProductId] = useState("");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [transferId, setTransferId] = useState("");
  const [codes, setCodes] = useState("");
  const [rackLoc, setRackLoc] = useState("");
  const [racks, setRacks] = useState("");
  const { data: locs } = useLoad<{ locations: { id: string; code: string; name: string; status: string }[] }>(source === "racks" ? "/api/admin/locations" : null);
  const [busy, setBusy] = useState(false);
  const [mfd, setMfd] = useState("");
  const row = stock?.rows.find((r) => r.productId === productId);
  const scanned = useMemo(() => codes.split(/[\s,]+/).map((c) => c.trim()).filter(Boolean), [codes]);
  const rackList = useMemo(() => [...new Set(racks.split(/[\s,]+/).map((c) => c.trim().toUpperCase()).filter(Boolean))], [racks]);
  const count = source === "product" ? Object.values(qty).reduce((n, v) => n + (Number(v) || 0), 0) : source === "scan" ? scanned.length : source === "racks" ? rackList.length : (transfers?.transfers.find((t) => t.id === transferId)?.lines.reduce((n, l) => n + l.qty, 0) ?? 0);

  const create = async () => {
    const src =
      source === "product"
        ? { type: "product", productId, quantities: Object.fromEntries(Object.entries(qty).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)])) }
        : source === "transfer"
          ? { type: "transfer", transferId }
          : source === "racks"
            ? { type: "racks", locationId: rackLoc, racks: rackList }
            : { type: "scan", codes: scanned };
    setBusy(true);
    const r = await call<{ job: LabelJob }>("/api/admin/labels", "POST", { template, source: src, ...(template === "hang-300" ? { mfd } : {}) }, "/admin/labels");
    setBusy(false);
    if (!r.ok) return notify("error", r.message);
    notify("success", `${r.data.job.total} labels ready — opening the print page`);
    reloadJobs();
    openPrint(r.data.job.id);
  };

  // A real-size preview of the first label (from what the server will print: catalogue data shown to this admin).
  const preview = row ? { productId: row.productId, size: row.sizes[0], sku: `${row.sku}-${normaliseSize(row.sizes[0])}`, gtin: null, title: row.title.split(" — ")[0], colour: row.title.split(" — ")[1] ?? "", mrp: 0, qty: 1 } : null;

  return (
    <div className="space-y-5">
      <PageHeader title="Labels" description="Print barcode labels (Code 128 of the size SKU) for products, transfers or scanned items. Printing locks those SKUs." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card title="What to print">
            <div className="space-y-4">
              <ASelect
                label="Source"
                className="w-full sm:w-72"
                value={source}
                onValueChange={(v) => setSource(v as Source)}
                options={[
                  { value: "product", label: "A product — choose sizes and quantities" },
                  { value: "transfer", label: "A dispatched transfer — one label per unit" },
                  { value: "scan", label: "Scanned / typed codes — reprint" },
                  { value: "racks", label: "Rack labels — for stock counts" },
                ]}
              />
              {source === "product" ? (
                stockError ? (
                  <ErrorState message={stockError} />
                ) : (
                  <>
                    <ASelect label="Product" className="w-full" value={productId} placeholder={stock ? "Choose a product" : "Loading…"} onValueChange={(v) => (setProductId(v), setQty({}))} options={(stock?.rows ?? []).map((r) => ({ value: r.productId, label: `${r.title} · ${r.sku}` }))} />
                    {row ? (
                      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                        {row.sizes.map((s) => (
                          <label key={s} className="space-y-1">
                            <span className="block text-xs text-muted-foreground">{s}</span>
                            <AInput inputMode="numeric" className="h-9" placeholder="0" value={qty[s] ?? ""} onChange={(e) => setQty((q) => ({ ...q, [s]: e.target.value.replace(/\D/g, "").slice(0, 3) }))} aria-label={`Labels for size ${s}`} />
                          </label>
                        ))}
                      </div>
                    ) : null}
                  </>
                )
              ) : source === "transfer" ? (
                <ASelect
                  label="Transfer"
                  className="w-full"
                  value={transferId}
                  placeholder={transfers ? (transfers.transfers.length ? "Choose a dispatched transfer" : "No transfer in transit") : "Loading…"}
                  onValueChange={setTransferId}
                  options={(transfers?.transfers ?? []).map((t) => ({ value: t.id, label: `${t.number} · ${t.fromCode} → ${t.toCode} · ${t.lines.reduce((n, l) => n + l.qty, 0)} units` }))}
                />
              ) : source === "racks" ? (
                <div className="space-y-3">
                  <ASelect label="Location" className="w-full" value={rackLoc} placeholder={locs ? "Choose a location" : "Loading…"} onValueChange={setRackLoc} options={(locs?.locations ?? []).filter((l) => l.status !== "closed").map((l) => ({ value: l.id, label: `${l.code} · ${l.name}` }))} />
                  <div className="space-y-1.5">
                    <ALabel htmlFor="lbl-racks">Racks / bins</ALabel>
                    <ATextarea id="lbl-racks" rows={3} value={racks} onChange={(e) => setRacks(e.target.value.slice(0, 2_000))} placeholder="R01 R02 R03 B2-TOP …" />
                    <p className="text-xs text-muted-foreground">One label per rack. Scan it at the start of a stock count, then the pieces on that rack.</p>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <ALabel htmlFor="lbl-codes">Codes</ALabel>
                  <ATextarea id="lbl-codes" rows={5} value={codes} onChange={(e) => setCodes(e.target.value.slice(0, 20_000))} placeholder="Scan with a USB scanner here — one code per line" />
                  <p className="text-xs text-muted-foreground">Each scan = one label. Size SKUs and GTINs only (a colour code needs a size).</p>
                </div>
              )}
            </div>
          </Card>

          <Card title="Recent print jobs">
            <DataTable
              rows={jobs?.jobs ?? null}
              rowKey={(j) => j.id}
              empty={{ title: "No labels printed yet", description: "Print jobs appear here for reprints." }}
              columns={[
                { key: "d", header: "When", cell: (j) => new Date(j.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) },
                { key: "s", header: "Source", cell: (j) => `${j.source.type}${j.source.ref ? ` · ${j.source.ref}` : ""}` },
                { key: "n", header: "Labels", cell: (j) => j.total },
                { key: "t", header: "Template", cell: (j) => TEMPLATE_SPECS[j.template].label },
                {
                  key: "p",
                  header: <span className="sr-only">Actions</span>,
                  className: "text-right",
                  cell: (j) => (
                    <AButton size="sm" variant="ghost" onClick={() => openPrint(j.id)} aria-label={`Reprint job from ${new Date(j.createdAt).toLocaleString("en-IN")}`}>
                      <AIcon icon={PrinterIcon} /> Reprint
                    </AButton>
                  ),
                },
              ]}
            />
          </Card>
        </div>

        <div className="space-y-5">
          <Card title="Template">
            <ASelect label="Template" className="w-full" value={template} onValueChange={(v) => setTemplate(v as LabelTemplate)} options={LABEL_TEMPLATES.map((t) => ({ value: t, label: TEMPLATE_SPECS[t].label }))} />
            {template === "hang-300" ? (
              <div className="mt-3 space-y-1.5">
                <ALabel htmlFor="lbl-mfd">Month / year of manufacture or import</ALabel>
                <AInput id="lbl-mfd" className="w-32 font-mono" placeholder="MM/YYYY" maxLength={7} value={mfd} onChange={(e) => setMfd(e.target.value.replace(/[^0-9/]/g, "").slice(0, 7))} />
                <p className="text-xs text-muted-foreground">Hang tags print MRP and the Legal Metrology details from the product and Settings → Legal. Have your CA / lawyer confirm the wording before printing for stores.</p>
              </div>
            ) : null}
            {preview && template !== "hang-300" ? (
              <div className="mt-4 overflow-x-auto rounded-md bg-muted p-3" aria-label="Real-size preview">
                <div className="w-max shadow-sm">
                  <BarcodeLabel line={preview} template={template} />
                </div>
                <p className="mt-2 text-xs text-muted-foreground">Real size on screen at 100% zoom.</p>
                <FitNote chars={preview.sku.length} template={template} />
              </div>
            ) : null}
          </Card>
          <AButton className="w-full" loading={busy} disabled={count === 0 || count > MAX_LABELS_PER_JOB || (template === "hang-300" && !/^\d{2}\/\d{4}$/.test(mfd))} onClick={() => void create()}>
            <AIcon icon={BarCode01Icon} /> Create {count || ""} label{count === 1 ? "" : "s"} & print
          </AButton>
          {count > MAX_LABELS_PER_JOB ? <p className="text-xs text-destructive">Up to {MAX_LABELS_PER_JOB} labels per print job.</p> : null}
        </div>
      </div>
    </div>
  );
}

/** Warns when bars come out thinner than most scanners read reliably (e.g. long SKUs on a 203 dpi printer). */
function FitNote({ chars, template }: { chars: number; template: LabelTemplate }) {
  const fit = barcodeFit(chars, template);
  if (fit.reliable) return null;
  return (
    <p className="mt-2 rounded-md bg-orange-50 px-3 py-2 text-xs text-orange-800 dark:bg-orange-950/30 dark:text-orange-300">
      {fit.moduleMm === null
        ? "This SKU is too long for this label."
        : `Bars will be ${fit.moduleMm.toFixed(3)} mm wide — thinner than many scanners read reliably. Use the 300 dpi template (a 300 dpi printer), or test-scan a few labels first.`}
    </p>
  );
}
