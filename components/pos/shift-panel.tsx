"use client";

import { Alert02Icon, Invoice01Icon, MoneyReceive01Icon, MoneySend01Icon, SafeIcon, Wallet01Icon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useState } from "react";
import { AButton, AIcon, AInput, ASelect, FormDialog } from "@/components/admin/ui";
import { formatINR } from "@/lib/format";
import type { PosRole } from "@/lib/pos/permissions";
import { type CashMovementType, DENOMINATIONS, MOVEMENT_LABEL, type ShiftView } from "@/lib/pos/shift-types";
import { api } from "./api";
import { closeForShift, prepareSoon } from "./offline-engine";
import { useT } from "./i18n";

/**
 * POS-M1b shift & cash on the register (POS-SHIFT-01…05). Open with a counted float → paid in / out, cash drop
 * (lead witnesses), drawer opened (no sale) → X report (leads) → blind close. The expected drawer total is never
 * shown before the count is submitted; the server decides everything (this screen only asks).
 */
export type Approver = { id: string; name: string };
type Draft = { notes: Record<string, string>; coins: string };
type X = { float: number; paidIn: number; paidOut: number; drops: number; noSales: number; cashSales: number; cashRefunds: number; expectedCash: number };
type Z = X & { counted: number; variance: number };

const emptyDraft = (): Draft => ({ notes: {}, coins: "" });
const whole = (v: string) => (/^\d{1,6}$/.test(v.trim()) ? Number(v.trim()) : 0);
const toCount = (d: Draft) => ({ notes: Object.fromEntries(DENOMINATIONS.map((n) => [String(n), whole(d.notes[n] ?? "")])), coins: whole(d.coins) * 100 });
const draftTotal = (d: Draft) => DENOMINATIONS.reduce((t, n) => t + n * whole(d.notes[n] ?? ""), 0) + whole(d.coins) * 100;

function CashCounter({ value, onChange }: { value: Draft; onChange: (d: Draft) => void }) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {DENOMINATIONS.map((n) => (
          <label key={n} className="flex items-center gap-2 text-sm">
            <span className="w-14 shrink-0 font-medium tabular-nums">{formatINR(n)}</span>
            <span aria-hidden>×</span>
            <AInput inputMode="numeric" pattern="\d*" maxLength={5} value={value.notes[n] ?? ""} onChange={(e) => onChange({ ...value, notes: { ...value.notes, [n]: e.target.value.replace(/\D/g, "") } })} aria-label={`Number of ${formatINR(n)} notes`} className="h-10" />
          </label>
        ))}
        <label className="flex items-center gap-2 text-sm">
          <span className="w-14 shrink-0 font-medium">Coins ₹</span>
          <AInput inputMode="numeric" pattern="\d*" maxLength={5} value={value.coins} onChange={(e) => onChange({ ...value, coins: e.target.value.replace(/\D/g, "") })} aria-label="Coins total in rupees" className="h-10" />
        </label>
      </div>
      <p className="text-right text-sm">
        Counted: <b className="tabular-nums">{formatINR(draftTotal(value))}</b>
      </p>
    </div>
  );
}

export function ApproverFields({ leads, id, pin, onId, onPin }: { leads: Approver[]; id: string; pin: string; onId: (v: string) => void; onPin: (v: string) => void }) {
  if (leads.length === 0) return <p className="text-sm text-destructive">No store lead is set up on this register. Ask the owner to add one.</p>;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <ASelect label="Store lead" value={id} onValueChange={onId} placeholder="Store lead" options={leads.map((l) => ({ value: l.id, label: l.name }))} />
      <AInput type="password" inputMode="numeric" autoComplete="off" maxLength={6} placeholder="Lead's PIN" aria-label="Store lead's PIN" value={pin} onChange={(e) => onPin(e.target.value.replace(/\D/g, ""))} />
    </div>
  );
}

const MOVES: { type: CashMovementType; icon: typeof SafeIcon }[] = [
  { type: "paid_in", icon: MoneyReceive01Icon },
  { type: "paid_out", icon: MoneySend01Icon },
  { type: "drop", icon: SafeIcon },
  { type: "no_sale", icon: Wallet01Icon },
];

export function ShiftPanel({ role, leads, onSessionEnd }: { role: PosRole; leads: Approver[]; onSessionEnd: () => void }) {
  const t = useT();
  const [shift, setShift] = useState<ShiftView | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [move, setMove] = useState<CashMovementType | null>(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [lead, setLead] = useState("");
  const [leadPin, setLeadPin] = useState("");
  const [closing, setClosing] = useState(false);
  const [needsApproval, setNeedsApproval] = useState(false);
  const [note, setNote] = useState("");
  const [x, setX] = useState<X | null>(null);
  const [z, setZ] = useState<Z | null>(null);

  const fail = useCallback(
    (r: { status: number; message: string }) => {
      if (r.status === 401) return onSessionEnd();
      setError(r.message);
    },
    [onSessionEnd],
  );
  const load = useCallback(async () => {
    const r = await api<{ shift: ShiftView | null }>("/api/pos/shift");
    if (r.ok) setShift(r.data.shift);
    else fail(r);
  }, [fail]);
  useEffect(() => {
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);

  const resetForms = () => {
    setAmount("");
    setReason("");
    setLead("");
    setLeadPin("");
    setNote("");
    setNeedsApproval(false);
    setError(null);
  };

  async function open() {
    setBusy(true);
    const r = await api<{ shift: ShiftView }>("/api/pos/shift", "POST", { float: toCount(draft) });
    setBusy(false);
    if (!r.ok) return fail(r);
    setShift(r.data.shift);
    setDraft(emptyDraft());
    setError(null);
    prepareSoon();
  }

  async function saveMove() {
    if (!move) return;
    setBusy(true);
    const body = { type: move, amount: move === "no_sale" ? 0 : whole(amount) * 100, reason, ...(move === "drop" ? { approver: { staffId: lead, pin: leadPin } } : {}) };
    const r = await api<{ shift: ShiftView }>("/api/pos/shift/movement", "POST", body);
    setBusy(false);
    setLeadPin("");
    if (!r.ok) return fail(r);
    setShift(r.data.shift);
    setMove(null);
    resetForms();
  }

  async function showX() {
    const r = await api<{ x: X }>("/api/pos/shift/x");
    if (!r.ok) return fail(r);
    setX(r.data.x);
  }

  async function close() {
    setBusy(true);
    // POS-M7d: offline bills are sent and the offline pack closed before the drawer is counted.
    const sent = await closeForShift();
    if (!sent.ok) {
      setBusy(false);
      return setError(`Send the offline bills first: ${sent.message ?? "no connection"}`);
    }
    const body = { counted: toCount(draft), ...(needsApproval ? { note, approver: { staffId: lead, pin: leadPin } } : {}) };
    const r = await api<{ z: Z }>("/api/pos/shift/close", "POST", body);
    setBusy(false);
    setLeadPin("");
    if (!r.ok) {
      if (r.code === "needs_approval") {
        setNeedsApproval(true);
        return setError(r.message);
      }
      return fail(r);
    }
    setZ(r.data.z);
    setClosing(false);
    setShift(null);
    setDraft(emptyDraft());
    resetForms();
  }

  if (shift === undefined) return <p className="text-sm text-muted-foreground">Loading the shift…</p>;

  if (z) {
    return (
      <section className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5" aria-labelledby="z-title">
        <h2 id="z-title" className="text-lg font-semibold">Shift closed — Z report</h2>
        <dl className="grid grid-cols-2 gap-y-1 text-sm">
          <dt>Opening float</dt>
          <dd className="text-right tabular-nums">{formatINR(z.float)}</dd>
          <dt>Paid in / out</dt>
          <dd className="text-right tabular-nums">
            {formatINR(z.paidIn)} / {formatINR(z.paidOut)}
          </dd>
          <dt>Cash drops</dt>
          <dd className="text-right tabular-nums">{formatINR(z.drops)}</dd>
          <dt>Cash sales</dt>
          <dd className="text-right tabular-nums">{formatINR(z.cashSales)}</dd>
          <dt className="font-semibold">Expected</dt>
          <dd className="text-right font-semibold tabular-nums">{formatINR(z.expectedCash)}</dd>
          <dt className="font-semibold">Counted</dt>
          <dd className="text-right font-semibold tabular-nums">{formatINR(z.counted)}</dd>
          <dt className="font-semibold">Difference</dt>
          <dd className={`text-right font-semibold tabular-nums ${z.variance !== 0 ? "text-red-600" : ""}`}>{z.variance > 0 ? "+" : ""}{formatINR(z.variance)}</dd>
        </dl>
        <AButton className="w-full" onClick={() => setZ(null)}>
          Done
        </AButton>
      </section>
    );
  }

  if (!shift) {
    return (
      <section className="w-full max-w-lg space-y-4 rounded-xl border border-border bg-card p-5" aria-labelledby="open-title">
        <div>
          <h2 id="open-title" className="text-lg font-semibold">
            {t("Open a shift")}
          </h2>
          <p className="text-sm text-muted-foreground">Count the cash in the drawer (the float) note by note.</p>
        </div>
        <CashCounter value={draft} onChange={setDraft} />
        {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
        <AButton className="w-full" loading={busy} onClick={() => void open()}>
          Open shift with {formatINR(draftTotal(draft))}
        </AButton>
      </section>
    );
  }

  const isLead = role === "store_lead";
  return (
    <section className="w-full max-w-lg space-y-4 rounded-xl border border-border bg-card p-5" aria-labelledby="shift-title">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="shift-title" className="text-lg font-semibold">
          {t("Shift open")}
        </h2>
        <span className="text-sm text-muted-foreground">
          since {new Date(shift.openedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })} · float {formatINR(shift.floatTotal)}
        </span>
      </div>
      {shift.stale ? (
        <p className="flex items-start gap-2 rounded-lg border border-red-600/40 bg-red-600/5 p-3 text-sm text-red-700" role="alert">
          <AIcon icon={Alert02Icon} /> This shift is from {shift.businessDate}. Count the drawer and close it before anything else.
        </p>
      ) : null}
      {shift.floatDifference ? (
        <p className="text-sm text-orange-700">
          The float is {formatINR(Math.abs(shift.floatDifference))} {shift.floatDifference > 0 ? "more" : "less"} than the last close on this register.
        </p>
      ) : null}

      {!shift.stale ? (
        <div className="grid grid-cols-2 gap-2">
          {MOVES.map((m) => (
            <AButton
              key={m.type}
              variant="outline"
              className="h-12 justify-start"
              onClick={() => {
                resetForms();
                setMove(m.type);
              }}
            >
              <AIcon icon={m.icon} /> {MOVEMENT_LABEL[m.type]}
            </AButton>
          ))}
        </div>
      ) : null}

      {shift.movements.length ? (
        <ul className="divide-y divide-border rounded-lg border border-border text-sm">
          {shift.movements.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0">
                <span className="font-medium">{MOVEMENT_LABEL[m.type]}</span> <span className="break-words text-muted-foreground">· {m.reason}</span>
              </span>
              <span className="shrink-0 tabular-nums">{m.type === "no_sale" ? "—" : formatINR(m.amount)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No cash in or out yet.</p>
      )}

      {error && !move && !closing ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        {isLead ? (
          <AButton variant="outline" onClick={() => void showX()}>
            <AIcon icon={Invoice01Icon} /> {t("X report")}
          </AButton>
        ) : null}
        <AButton
          className="flex-1"
          onClick={() => {
            resetForms();
            setDraft(emptyDraft());
            setClosing(true);
          }}
        >
          {t("Close shift")}
        </AButton>
      </div>

      <FormDialog open={move !== null} onOpenChange={(o) => (o ? null : setMove(null))} title={move ? MOVEMENT_LABEL[move] : ""} description={move === "drop" ? "A store lead counts the cash into the safe with you and enters their PIN." : undefined} submitLabel={busy ? "Saving…" : "Save"} onSubmit={() => void saveMove()}>
        {move && move !== "no_sale" ? (
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Amount (₹, whole rupees)</span>
            <AInput inputMode="numeric" pattern="\d*" maxLength={6} value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} />
          </label>
        ) : null}
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Reason</span>
          <AInput maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={move === "paid_out" ? "e.g. courier charge, tea for staff" : move === "no_sale" ? "e.g. change for a customer" : ""} />
        </label>
        {move === "drop" ? <ApproverFields leads={leads} id={lead} pin={leadPin} onId={setLead} onPin={setLeadPin} /> : null}
        {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
      </FormDialog>

      <FormDialog
        open={closing}
        onOpenChange={setClosing}
        title="Close shift — count the drawer"
        description="Count every note and the coins. The expected amount is shown after you submit."
        submitLabel={busy ? "Closing…" : needsApproval ? "Close with approval" : "Submit count"}
        onSubmit={() => void close()}
      >
        <CashCounter value={draft} onChange={setDraft} />
        {needsApproval ? (
          <div className="space-y-3 border-t border-border pt-3">
            <label className="block space-y-1 text-sm">
              <span className="font-medium">What happened? (note for the owner)</span>
              <AInput maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <ApproverFields leads={leads} id={lead} pin={leadPin} onId={setLead} onPin={setLeadPin} />
          </div>
        ) : null}
        {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
      </FormDialog>

      <FormDialog open={x !== null} onOpenChange={(o) => (o ? null : setX(null))} title="X report (shift so far)" submitLabel="Done" onSubmit={() => setX(null)}>
        {x ? (
          <dl className="grid grid-cols-2 gap-y-1 text-sm">
            <dt>Opening float</dt>
            <dd className="text-right tabular-nums">{formatINR(x.float)}</dd>
            <dt>Paid in</dt>
            <dd className="text-right tabular-nums">{formatINR(x.paidIn)}</dd>
            <dt>Paid out</dt>
            <dd className="text-right tabular-nums">{formatINR(x.paidOut)}</dd>
            <dt>Cash drops</dt>
            <dd className="text-right tabular-nums">{formatINR(x.drops)}</dd>
            <dt>Drawer opened, no sale</dt>
            <dd className="text-right tabular-nums">{x.noSales}</dd>
            <dt>Cash sales</dt>
            <dd className="text-right tabular-nums">{formatINR(x.cashSales)}</dd>
            <dt className="font-semibold">Expected in drawer</dt>
            <dd className="text-right font-semibold tabular-nums">{formatINR(x.expectedCash)}</dd>
          </dl>
        ) : null}
      </FormDialog>
    </section>
  );
}
