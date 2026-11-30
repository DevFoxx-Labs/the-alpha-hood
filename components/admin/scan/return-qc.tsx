"use client";

import { useCallback, useState } from "react";
import { notify } from "../admin-shell";
import { call } from "../provider-kit";
import { AButton, FormDialog } from "../ui";
import { resolveScan, ScanBox } from "./scan-box";
import { scanFeedback } from "./use-barcode-scanner";

/**
 * CODE-43 returns QC by scan: scan the pieces that came back, then pass QC. The server checks them against the
 * return's items — a wrong item is refused ("item mismatch"), recorded, and nothing is refunded.
 */
export function ReturnQcScan({ number, onDone }: { number: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [scans, setScans] = useState<string[]>([]);
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const onScan = useCallback(async (code: string) => {
    const r = await resolveScan(code);
    if (r.kind !== "unit") {
      scanFeedback(false);
      return setLast({ ok: false, text: `${code}: not a size label we know.` });
    }
    scanFeedback(true);
    setScans((s) => [...s, code]);
    setLast({ ok: true, text: `✓ ${r.title ?? code} · ${r.size}` });
  }, []);

  const pass = async () => {
    setBusy(true);
    const r = await call(`/api/admin/returns/${number}/action`, "POST", { to: "qc_passed", scanned: scans }, "/admin/returns");
    setBusy(false);
    if (!r.ok) {
      scanFeedback(false);
      return notify("error", r.message);
    }
    notify("success", "QC passed — settled");
    setOpen(false);
    onDone();
  };

  return (
    <>
      <AButton size="sm" onClick={() => (setScans([]), setLast(null), setOpen(true))}>
        Scan & pass
      </AButton>
      <FormDialog open={open} onOpenChange={setOpen} title={`Quality check ${number}`} description="Scan each returned piece. The items must match this return." submitLabel={busy ? "Checking…" : `Pass QC (${scans.length} scanned)`} onSubmit={() => void pass()}>
        <ScanBox onScan={(c) => void onScan(c)} last={last} disabled={busy} />
        {scans.length ? (
          <AButton type="button" variant="ghost" size="sm" onClick={() => (setScans([]), setLast(null))}>
            Clear scans
          </AButton>
        ) : null}
      </FormDialog>
    </>
  );
}
