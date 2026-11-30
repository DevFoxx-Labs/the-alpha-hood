"use client";

import { PrinterIcon } from "@hugeicons/core-free-icons";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { BarcodeLabel, HangTag, labelPrintCss } from "@/components/labels/barcode-label";
import type { LabelJob } from "@/lib/codes/label-types";
import { barcodeFit, TEMPLATE_SPECS } from "@/lib/codes/label-types";
import { adminApi } from "./admin-shell";
import { AButton, AIcon } from "./ui";

/**
 * CODE-30 print page (`/admin/print/labels/[id]`): only the labels, at their real size, outside the admin shell
 * (the admin root layout keeps it `noindex`). The job is read from the server; the page never builds a label itself.
 */
export function LabelPrintScreen() {
  const { id } = useParams<{ id: string }>();
  const [job, setJob] = useState<LabelJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    adminApi<{ job: LabelJob }>(`/api/admin/labels/${id}`)
      .then((d) => !cancelled && setJob(d.job))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load."));
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (error) return <p className="p-6 text-sm text-destructive">{error}</p>;
  if (!job) return <p className="p-6 text-sm text-muted-foreground">Loading labels…</p>;
  const labels = job.lines.flatMap((l) => Array.from({ length: l.qty }, (_, i) => ({ key: `${l.sku}-${i}`, line: l })));
  const spec = TEMPLATE_SPECS[job.template];
  return (
    <div>
      {/* Static CSS from the template table (no user data). */}
      <style>{`${labelPrintCss(job.template)} @media print{.print-toolbar{display:none!important}body{background:#fff}} @media screen{.label-sheet{gap:2mm;padding:4mm;background:#e5e5e5}}`}</style>
      <div className="print-toolbar sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-3">
        <div className="text-sm">
          <b>{job.total} labels</b> · {spec.label}
          <span className="ml-2 text-xs text-muted-foreground">In the print dialog: scale 100% (“Actual size”), margins none, the label paper size.</span>
          {job.lines.some((l) => !barcodeFit(l.sku.length, job.template).reliable) ? (
            <span className="ml-2 text-xs font-semibold text-orange-700 dark:text-orange-400">Some barcodes print very thin at this resolution — test-scan the first label.</span>
          ) : null}
        </div>
        <AButton onClick={() => window.print()}>
          <AIcon icon={PrinterIcon} /> Print
        </AButton>
      </div>
      <div className="label-sheet" style={{ display: spec.across > 1 ? undefined : "flex", flexWrap: "wrap" }}>
        {labels.map((x) => (job.template === "hang-300" && job.hang ? <HangTag key={x.key} line={x.line} hang={job.hang} /> : <BarcodeLabel key={x.key} line={x.line} template={job.template} />))}
      </div>
    </div>
  );
}
