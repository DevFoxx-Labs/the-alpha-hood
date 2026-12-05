"use client";

import { BankIcon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useState } from "react";
import { AButton, AIcon, AInput, FormDialog } from "@/components/admin/ui";
import { formatINR } from "@/lib/format";
import type { PosDeposit } from "@/lib/pos/records-store";
import { api } from "./api";
import { useT } from "./i18n";

/**
 * POS-SHIFT-04 on the register (store leads): record each bank deposit of the store's cash — amount, bank, slip
 * number (once per slip). Finance reconciles it in Admin → Bank deposits. A wrong entry is disputed there, not edited.
 */
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const STATUS: Record<PosDeposit["status"], string> = { recorded: "Waiting for finance", reconciled: "Matched", disputed: "Doesn't match — see admin" };

export function DepositPanel({ onSessionEnd }: { onSessionEnd: () => void }) {
  const t = useT();
  const [list, setList] = useState<PosDeposit[] | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ businessDate: today(), depositedOn: today(), amount: "", bank: "", slipNo: "", note: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fail = useCallback(
    (r: { status: number; message: string }) => {
      if (r.status === 401) return onSessionEnd();
      setError(r.message);
    },
    [onSessionEnd],
  );
  const load = useCallback(async () => {
    const r = await api<{ deposits: PosDeposit[] }>("/api/pos/deposit");
    if (r.ok) setList(r.data.deposits);
    else fail(r);
  }, [fail]);
  useEffect(() => {
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);

  async function save() {
    setBusy(true);
    const amount = /^\d{1,8}$/.test(form.amount) ? Number(form.amount) * 100 : 0;
    const r = await api<{ deposit: PosDeposit }>("/api/pos/deposit", "POST", { ...form, amount });
    setBusy(false);
    if (!r.ok) return fail(r);
    setOpen(false);
    setError(null);
    void load();
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: k === "amount" ? e.target.value.replace(/\D/g, "") : e.target.value }));
  return (
    <section className="w-full max-w-lg space-y-3 rounded-xl border border-border bg-card p-5 print:hidden" aria-labelledby="dep-title">
      <div className="flex items-center justify-between gap-2">
        <h2 id="dep-title" className="text-lg font-semibold">
          {t("Bank deposits")}
        </h2>
        <AButton
          variant="outline"
          size="sm"
          onClick={() => {
            setForm({ businessDate: today(), depositedOn: today(), amount: "", bank: "", slipNo: "", note: "" });
            setError(null);
            setOpen(true);
          }}
        >
          <AIcon icon={BankIcon} /> Record a deposit
        </AButton>
      </div>
      {list === null ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-muted-foreground">No deposits recorded yet.</p>
      ) : (
        <ul className="divide-y divide-border text-sm">
          {list.slice(0, 5).map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                {d.businessDate} · <span className="font-mono">{d.slipNo}</span>
              </span>
              <span className="tabular-nums">{formatINR(d.amount)}</span>
              <span className={d.status === "disputed" ? "font-semibold text-red-600" : "text-muted-foreground"}>{STATUS[d.status]}</span>
            </li>
          ))}
        </ul>
      )}
      <FormDialog open={open} onOpenChange={setOpen} title="Record a bank deposit" description="Type it exactly as on the bank's slip." submitLabel={busy ? "Saving…" : "Save deposit"} onSubmit={() => void save()}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Cash of the day</span>
            <AInput type="date" value={form.businessDate} max={today()} onChange={set("businessDate")} />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Paid in at the bank on</span>
            <AInput type="date" value={form.depositedOn} max={today()} onChange={set("depositedOn")} />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Amount (₹)</span>
            <AInput inputMode="numeric" maxLength={8} value={form.amount} onChange={set("amount")} />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Slip number</span>
            <AInput maxLength={40} value={form.slipNo} onChange={set("slipNo")} className="font-mono uppercase" />
          </label>
        </div>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Bank / branch</span>
          <AInput maxLength={60} value={form.bank} onChange={set("bank")} />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Note (optional)</span>
          <AInput maxLength={200} value={form.note} onChange={set("note")} />
        </label>
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </FormDialog>
    </section>
  );
}
