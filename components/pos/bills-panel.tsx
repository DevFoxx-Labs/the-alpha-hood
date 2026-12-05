"use client";

import { ArrowDown01Icon, ArrowUp01Icon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useState } from "react";
import { AButton, AIcon, AInput, FormDialog } from "@/components/admin/ui";
import { formatINR } from "@/lib/format";
import { type PosSale, TENDER_LABEL, VOID_WINDOW_MS } from "@/lib/pos/sale-types";
import { api } from "./api";
import { useT } from "./i18n";
import { type Approver, ApproverFields } from "./shift-panel";

/**
 * POS-BILL-05/07 on the register: this shift's bills. Reprint shows the bill as "DUPLICATE COPY" (recorded on the
 * server). Void (≤ 60 min, same shift): a reason; a store lead's PIN unless a lead is signed in; card / UPI on the
 * machine must be voided on the machine first. UPI QR bills can't be voided here (returns refund them).
 */
const when = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

export function BillsPanel({ refresh, isLead, leads, onShow, onSessionEnd }: { refresh: number; isLead: boolean; leads: Approver[]; onShow: (s: PosSale, duplicate: boolean) => void; onSessionEnd: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [sales, setSales] = useState<PosSale[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<PosSale | null>(null);
  const [reason, setReason] = useState("");
  const [machineDone, setMachineDone] = useState(false);
  const [lead, setLead] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(0);

  const fail = useCallback(
    (r: { status: number; message: string }) => {
      if (r.status === 401) return onSessionEnd();
      setError(r.message);
    },
    [onSessionEnd],
  );
  const load = useCallback(async () => {
    const r = await api<{ sales: PosSale[] }>("/api/pos/sales");
    if (!r.ok) return fail(r);
    setSales(r.data.sales);
    setNow(Date.now());
    setError(null);
  }, [fail]);
  useEffect(() => {
    if (!open) return;
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [open, refresh, load]);

  async function reprint(s: PosSale) {
    const r = await api<{ sale: PosSale }>(`/api/pos/sale/${s.id}`, "POST", { action: "reprint" });
    if (!r.ok) return fail(r);
    onShow(r.data.sale, true);
  }

  async function confirmVoid() {
    if (!voiding) return;
    setBusy(true);
    const machine = voiding.tenders.some((t) => t.type === "card" || t.type === "upi_edc");
    const r = await api<{ sale: PosSale }>(`/api/pos/sale/${voiding.id}`, "POST", { action: "void", reason, ...(machine ? { machineVoided: machineDone } : {}), ...(isLead ? {} : { approver: { staffId: lead, pin } }) });
    setBusy(false);
    setPin("");
    if (!r.ok) return fail(r);
    setVoiding(null);
    onShow(r.data.sale, false);
    void load();
  }

  return (
    <section className="rounded-xl border border-border bg-card print:hidden" aria-label="This shift's bills">
      <button type="button" className="flex w-full items-center justify-between p-4 text-left text-sm font-medium" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {t("This shift's bills")}
        <AIcon icon={open ? ArrowUp01Icon : ArrowDown01Icon} />
      </button>
      {open ? (
        <div className="border-t border-border">
          {error && !voiding ? (
            <p className="p-3 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          {sales === null ? (
            <p className="p-4 text-sm text-muted-foreground">Loading…</p>
          ) : sales.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">No bills yet in this shift.</p>
          ) : (
            <ul className="divide-y divide-border">
              {sales.map((s) => {
                const canVoid = s.status === "completed" && now - Date.parse(s.createdAt) <= VOID_WINDOW_MS && !s.tenders.some((t) => t.type === "upi_qr");
                return (
                  <li key={s.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
                    <span className="font-mono">{s.number}</span>
                    <span className="text-muted-foreground">{when(s.createdAt)}</span>
                    <span className="text-muted-foreground">{s.tenders.map((t) => TENDER_LABEL[t.type]).join(" + ")}</span>
                    <span className={s.status === "voided" ? "font-semibold text-red-600" : "tabular-nums"}>{s.status === "voided" ? "VOID" : formatINR(s.totals.payable)}</span>
                    <span className="ml-auto flex gap-1">
                      <AButton variant="outline" size="sm" onClick={() => void reprint(s)} aria-label={`Reprint bill ${s.number}`}>
                        Reprint
                      </AButton>
                      {canVoid ? (
                        <AButton
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setReason("");
                            setMachineDone(false);
                            setLead("");
                            setPin("");
                            setError(null);
                            setVoiding(s);
                          }}
                          aria-label={`Void bill ${s.number}`}
                        >
                          Void
                        </AButton>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}

      <FormDialog open={voiding !== null} onOpenChange={(o) => (o ? null : setVoiding(null))} title={voiding ? `Void bill ${voiding.number}` : ""} description="The items go back on the shelf and the money goes back to the customer. The bill number stays, marked VOID." submitLabel={busy ? "Voiding…" : "Void bill"} onSubmit={() => void confirmVoid()}>
        {voiding ? (
          <>
            <p className="text-sm">
              Give back: <b>{formatINR(voiding.totals.payable)}</b> ({voiding.tenders.map((t) => TENDER_LABEL[t.type]).join(" + ")})
            </p>
            <label className="block space-y-1 text-sm">
              <span className="font-medium">Reason</span>
              <AInput maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. wrong size scanned, customer changed mind" />
            </label>
            {voiding.tenders.some((t) => t.type === "card" || t.type === "upi_edc") ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={machineDone} onChange={(e) => setMachineDone(e.target.checked)} />
                <span>I voided the card / UPI payment on the machine (the customer gets the money back from the bank).</span>
              </label>
            ) : null}
            {!isLead ? <ApproverFields leads={leads} id={lead} pin={pin} onId={setLead} onPin={setPin} /> : null}
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
          </>
        ) : null}
      </FormDialog>
    </section>
  );
}
