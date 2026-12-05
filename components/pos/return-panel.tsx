"use client";

import { Cancel01Icon, PrinterIcon, ReturnRequestIcon, Search01Icon, UserSearch01Icon } from "@hugeicons/core-free-icons";
import { useState } from "react";
import { AButton, AIcon, AInput, ASelect, FormDialog } from "@/components/admin/ui";
import { formatINR } from "@/lib/format";
import { CASH_REFUND_LIMIT, POS_RETURN_REASONS, type PosReturn, type PosReturnReason, RETURN_CONDITIONS, type ReturnCondition } from "@/lib/pos/return-types";
import type { PosSale } from "@/lib/pos/sale-types";
import { Receipt } from "./receipt";
import { api } from "./api";
import { useT } from "./i18n";
import { CreditNote } from "./credit-note";
import { OnlineReturnDialog } from "./online-return-dialog";
import { type Approver, ApproverFields } from "./shift-panel";

/**
 * POS-M3a on the register: scan / type the bill number → choose what comes back (qty + condition) → reason → money
 * back the way it was paid (or store credit) → credit note to print. The server decides what's returnable and how much.
 * POS-M3b: "Exchange" (scan the new item(s); cash for any difference — credit note + new bill in one step) and
 * "No bill?" (the customer's own code lists their bills at this store).
 */
type NewItem = { productId: string; size: string; title: string; price: number };
type Found = { sale: PosSale; eligibility: { open: boolean; reason: string | null; closesAt: string | null; lines: { line: number; left: number; reason: string | null }[] } };
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);

export function ReturnPanel({ isLead, leads, onSessionEnd }: { isLead: boolean; leads: Approver[]; onSessionEnd: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [pick, setPick] = useState<Record<number, { qty: number; condition: ReturnCondition }>>({});
  const [reason, setReason] = useState<PosReturnReason>("size");
  const [to, setTo] = useState<"original" | "store_credit" | "exchange">("original");
  const [newItems, setNewItems] = useState<NewItem[]>([]);
  const [scan, setScan] = useState("");
  const [extraCash, setExtraCash] = useState("");
  const [sold, setSold] = useState<PosSale | null>(null);
  const [phone, setPhone] = useState("");
  const [challenge, setChallenge] = useState<{ challengeId: string; demoCode?: string } | null>(null);
  const [otp, setOtp] = useState("");
  const [bills, setBills] = useState<{ id: string; number: string; createdAt: string; total: number; items: string[] }[] | null>(null);
  const [machineDone, setMachineDone] = useState(false);
  const [lead, setLead] = useState("");
  const [pin, setPin] = useState("");
  const [key, setKey] = useState(newKey);
  const [done, setDone] = useState<PosReturn | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fail = (r: { status: number; message: string }) => (r.status === 401 ? onSessionEnd() : setError(r.message));

  async function find(billNumber = number) {
    const r = await api<Found>(`/api/pos/bill?number=${encodeURIComponent(billNumber.trim())}`);
    if (!r.ok) return fail(r);
    setFound(r.data);
    setPick({});
    setError(r.data.eligibility.open ? null : r.data.eligibility.reason);
    setKey(newKey());
  }

  const lines = Object.entries(pick).filter(([, v]) => v.qty > 0).map(([line, v]) => ({ line: Number(line), qty: v.qty, condition: v.condition }));
  const estimate = found ? lines.reduce((n, l) => n + Math.floor(found.sale.lines[l.line].net / found.sale.lines[l.line].qty) * l.qty, 0) : 0;
  const machine = found?.sale.tenders.some((t) => t.type === "card" || t.type === "upi_edc") && to === "original";
  const cashShare = found && to === "original" ? found.sale.tenders.filter((t) => t.type === "cash").reduce((n, t) => n + t.amount, 0) / Math.max(1, found.sale.totals.payable) : 0;
  const needsLead = !isLead && estimate * cashShare > CASH_REFUND_LIMIT;

  async function addNewItem() {
    const c = scan.trim();
    if (!c) return;
    const r = await api<{ result: { kind: string; productId?: string; size?: string; title?: string; price?: number } }>(`/api/pos/lookup?code=${encodeURIComponent(c.slice(0, 128))}`);
    setScan("");
    if (!r.ok) return fail(r);
    const x = r.data.result;
    if (x.kind !== "unit" || !x.productId || !x.size) return setError("Scan the size tag of the new item.");
    setNewItems((list) => [...list, { productId: x.productId!, size: x.size!, title: x.title ?? "", price: x.price ?? 0 }]);
    setError(null);
  }

  // POS-RET-07: the customer's own code → their bills at this store.
  async function sendCode() {
    const r = await api<{ challengeId: string; demoCode?: string }>("/api/pos/customer", "POST", { phone });
    if (!r.ok) return fail(r);
    setChallenge(r.data);
    setError(null);
  }
  async function verifyCode() {
    if (!challenge) return;
    const v = await api<{ token: string }>("/api/pos/customer/verify", "POST", { challengeId: challenge.challengeId, code: otp });
    setOtp("");
    if (!v.ok) return fail(v);
    const r = await api<{ bills: { id: string; number: string; createdAt: string; total: number; items: string[] }[] }>("/api/pos/customer-bills", "POST", { customer: v.data.token });
    if (!r.ok) return fail(r);
    setBills(r.data.bills);
    setChallenge(null);
    setError(r.data.bills.length ? null : "No bills of this customer at this store can still be returned.");
  }

  async function submitExchange() {
    if (!found) return;
    setBusy(true);
    const cash = /^\d{1,7}$/.test(extraCash) ? Number(extraCash) * 100 : 0;
    const r = await api<{ ret: PosReturn; sale: PosSale }>("/api/pos/exchange", "POST", {
      saleId: found.sale.id,
      key,
      lines,
      reason,
      newLines: newItems.map((i) => ({ productId: i.productId, size: i.size, qty: 1 })),
      ...(cash ? { tenders: [{ type: "cash", tendered: cash }] } : {}),
      ...(machine ? { machineRefunded: machineDone } : {}),
      ...(needsLead && lead ? { approver: { staffId: lead, pin } } : {}),
    });
    setBusy(false);
    setPin("");
    if (!r.ok) return fail(r);
    setDone(r.data.ret);
    setSold(r.data.sale);
    setOpen(false);
  }

  async function submit() {
    if (!found) return;
    if (to === "exchange") return submitExchange();
    setBusy(true);
    const r = await api<{ ret: PosReturn }>("/api/pos/return", "POST", { saleId: found.sale.id, key, lines, reason, to, ...(machine ? { machineRefunded: machineDone } : {}), ...(needsLead && lead ? { approver: { staffId: lead, pin } } : {}) });
    setBusy(false);
    setPin("");
    if (!r.ok) return fail(r);
    setDone(r.data.ret);
    setOpen(false);
  }

  return (
    <section className="w-full max-w-lg space-y-3 rounded-xl border border-border bg-card p-5 print:border-0 print:p-0" aria-labelledby="ret-title">
      <div className="flex items-center justify-between gap-2 print:hidden">
        <h2 id="ret-title" className="text-lg font-semibold">
          {t("Returns")}
        </h2>
        <OnlineReturnDialog onSessionEnd={onSessionEnd} />
        <AButton
          variant="outline"
          size="sm"
          onClick={() => {
            setNumber("");
            setFound(null);
            setPick({});
            setNewItems([]);
            setExtraCash("");
            setSold(null);
            setDone(null);
            setBills(null);
            setChallenge(null);
            setPhone("");
            setReason("size");
            setTo("original");
            setMachineDone(false);
            setLead("");
            setPin("");
            setError(null);
            setOpen(true);
          }}
        >
          <AIcon icon={ReturnRequestIcon} /> {t("Return with a bill")}
        </AButton>
      </div>
      {done && found ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 print:hidden">
            <p className="text-sm">
              Credit note <b className="font-mono">{done.number}</b> — give back {formatINR(done.totals.refunded)}.
            </p>
            <AButton variant="outline" size="sm" onClick={() => window.print()}>
              <AIcon icon={PrinterIcon} /> Print
            </AButton>
          </div>
          <div className="rounded-xl border border-border bg-white p-2 print:border-0 print:p-0">
            <CreditNote ret={done} seller={found.sale.seller} />
          </div>
          {sold ? (
            <div className="rounded-xl border border-border bg-white p-2 print:border-0 print:p-0">
              <p className="mb-1 text-sm print:hidden">
                New bill <b className="font-mono">{sold.number}</b> (paid with the exchange credit{sold.tenders.some((t) => t.type === "cash") ? " + cash" : ""}).
              </p>
              <Receipt sale={sold} />
            </div>
          ) : null}
        </div>
      ) : null}

      <FormDialog open={open} onOpenChange={setOpen} title="Return with a bill" description="Scan the barcode on the bill or type its number." submitLabel={busy ? "Please wait…" : found ? "Make the return" : "Find the bill"} onSubmit={() => void (found ? submit() : find())}>
        {!found ? (
          <div className="space-y-3">
          <div className="flex gap-2">
            <AInput data-scan-input autoFocus maxLength={20} value={number} onChange={(e) => setNumber(e.target.value.toUpperCase())} placeholder="PU01/2627/000123" className="font-mono" aria-label="Bill number" />
            <AButton type="button" variant="outline" onClick={() => void find()} aria-label="Find the bill">
              <AIcon icon={Search01Icon} />
            </AButton>
          </div>
          <div className="space-y-2 rounded-lg border border-border p-3">
            <p className="flex items-center gap-1 text-sm font-medium">
              <AIcon icon={UserSearch01Icon} /> No bill? The customer&apos;s own code shows their bills here.
            </p>
            {!challenge ? (
              <div className="flex gap-2">
                <AInput inputMode="tel" maxLength={14} placeholder="Customer's mobile" aria-label="Customer's mobile number" value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d+]/g, ""))} />
                <AButton type="button" variant="outline" onClick={() => void sendCode()}>
                  Send code
                </AButton>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <AInput inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="w-32 font-mono" aria-label="Code" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))} />
                <AButton type="button" variant="outline" onClick={() => void verifyCode()}>
                  Show bills
                </AButton>
                {challenge.demoCode ? <span className="text-xs text-muted-foreground">Demo SMS: {challenge.demoCode}</span> : null}
              </div>
            )}
            {bills?.length ? (
              <ul className="divide-y divide-border text-sm">
                {bills.map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-2 py-1">
                    <span className="min-w-0">
                      <span className="font-mono">{b.number}</span> · {new Date(b.createdAt).toLocaleDateString("en-IN")} · {formatINR(b.total)}
                      <span className="block truncate text-xs text-muted-foreground">{b.items.join(", ")}</span>
                    </span>
                    <AButton type="button" size="sm" variant="outline" onClick={() => (setNumber(b.number), void find(b.number))}>
                      Use
                    </AButton>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          </div>
        ) : (
          <>
            <p className="text-sm">
              Bill <b className="font-mono">{found.sale.number}</b> · {new Date(found.sale.createdAt).toLocaleDateString("en-IN")} · {formatINR(found.sale.totals.payable)}
            </p>
            <ul className="divide-y divide-border rounded-lg border border-border text-sm">
              {found.sale.lines.map((l, i) => {
                const e = found.eligibility.lines.find((x) => x.line === i);
                const p = pick[i] ?? { qty: 0, condition: "sellable" as ReturnCondition };
                return (
                  <li key={i} className="space-y-1 p-2">
                    <p className="break-words">
                      {l.title} · {l.size} · {formatINR(l.net)} for {l.qty}
                    </p>
                    {e && e.left > 0 ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="flex items-center gap-1">
                          Qty
                          <AInput inputMode="numeric" className="h-8 w-16" value={p.qty ? String(p.qty) : ""} onChange={(ev) => setPick((x) => ({ ...x, [i]: { ...p, qty: Math.min(e.left, Number(ev.target.value.replace(/\D/g, "") || 0)) } }))} aria-label={`Quantity coming back of ${l.title}`} />
                          <span className="text-muted-foreground">of {e.left}</span>
                        </label>
                        <select className="h-8 rounded-md border border-input bg-background px-2 text-xs" value={p.condition} onChange={(ev) => setPick((x) => ({ ...x, [i]: { ...p, condition: ev.target.value as ReturnCondition } }))} aria-label={`Condition of ${l.title}`}>
                          {Object.entries(RETURN_CONDITIONS).map(([v, label]) => (
                            <option key={v} value={v}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">{e?.reason ?? "Can't come back."}</p>
                    )}
                  </li>
                );
              })}
            </ul>
            <ASelect label="Why" value={reason} onValueChange={(v) => setReason(v as PosReturnReason)} options={Object.entries(POS_RETURN_REASONS).map(([value, label]) => ({ value, label }))} />
            <ASelect
              label="Money back"
              value={to}
              onValueChange={(v) => setTo(v as typeof to)}
              options={[
                { value: "original", label: "The way it was paid" },
                { value: "exchange", label: "Exchange for another item / size" },
                ...(found.sale.customer ? [{ value: "store_credit", label: `Store credit for ${found.sale.customer.firstName ?? found.sale.customer.maskedPhone}` }] : []),
              ]}
            />
            {to === "exchange" ? (
              <div className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex gap-2">
                  <AInput data-scan-input value={scan} onChange={(e) => setScan(e.target.value.slice(0, 128))} onKeyDown={(e) => (e.key === "Enter" ? (e.preventDefault(), void addNewItem()) : null)} placeholder="Scan the new item" aria-label="Scan the new item" className="font-mono" />
                  <AButton type="button" variant="outline" onClick={() => void addNewItem()} aria-label="Add the new item">
                    <AIcon icon={Search01Icon} />
                  </AButton>
                </div>
                {newItems.map((it, i) => (
                  <p key={i} className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 break-words">
                      {it.title} · {it.size} · {formatINR(it.price)}
                    </span>
                    <button type="button" onClick={() => setNewItems((l) => l.filter((_, j) => j !== i))} aria-label={`Remove ${it.title}`} className="text-muted-foreground hover:text-foreground">
                      <AIcon icon={Cancel01Icon} />
                    </button>
                  </p>
                ))}
                {newItems.reduce((n, it) => n + it.price, 0) > estimate ? (
                  <label className="block space-y-1 text-sm">
                    <span>The new items cost more — cash received for the difference (₹)</span>
                    <AInput inputMode="numeric" maxLength={7} value={extraCash} onChange={(e) => setExtraCash(e.target.value.replace(/\D/g, ""))} />
                  </label>
                ) : null}
              </div>
            ) : null}
            {lines.length ? <p className="text-sm">About {formatINR(estimate)} back (exact amount on the credit note).</p> : null}
            {machine ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={machineDone} onChange={(e) => setMachineDone(e.target.checked)} />
                <span>I refunded the card / UPI part on the machine.</span>
              </label>
            ) : null}
            {needsLead ? <ApproverFields leads={leads} id={lead} pin={pin} onId={setLead} onPin={setPin} /> : null}
          </>
        )}
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </FormDialog>
    </section>
  );
}
