"use client";

import { Cancel01Icon, CreditCardIcon, Delete02Icon, MinusSignIcon, PlusSignIcon, PrinterIcon, QrCodeIcon, Search01Icon } from "@hugeicons/core-free-icons";
import { QRCodeSVG } from "qrcode.react";
import { useCallback, useEffect, useRef, useState } from "react";
import { scanFeedback, useBarcodeScanner } from "@/components/admin/scan/use-barcode-scanner";
import { AButton, AIcon, AInput, FormDialog } from "@/components/admin/ui";
import { formatINR } from "@/lib/format";
import { BAG_MAX_QTY, type PosSale, type SaleLine, type SaleTotals, TENDER_LABEL, type TenderType } from "@/lib/pos/sale-types";
import { api } from "./api";
import { BillsPanel } from "./bills-panel";
import { NO_WALLET, type WalletChoice, WalletTenders, walletTenders, walletTotal } from "./wallet-tenders";
import { type AdjustmentDraft, DiscountPanel } from "./discount-panel";
import { type Attached, type Buyer, CustomerPanel } from "./customer-panel";
import { Receipt } from "./receipt";
import { publishDisplay } from "./customer-display";
import { useT } from "./i18n";
import { type Approver, ApproverFields } from "./shift-panel";

/**
 * POS-M1c selling on the register: scan a tag → line in the bag → the server prices it (the screen never computes a
 * price) → Pay (cash / card or UPI on the machine / split) → bill → print. A sale key is made per bag, so a retried
 * "Complete" after a network drop returns the same bill instead of a second one.
 * POS-M1d: UPI QR (the bill is made only when the payment gateway confirms — the screen only waits), and this shift's
 * bills with reprint ("DUPLICATE COPY") and void.
 */
type UpiState = { id: string; amount: number; qr: string | null; status: string; note: string; expiresAt: string };
type BagItem = { productId: string; size: string; qty: number; salespersonId?: string };
type Priced = {
  lines: SaleLine[];
  totals: Omit<SaleTotals, "roundOff" | "payable">;
  stock: { productId: string; size: string; here: number }[];
  coupon: { code: string; ok: boolean; discount: number; reason?: string } | null;
  manual: { total: number; shareBp: number; needsApproval: boolean; overCounterLimit: boolean } | null;
  staffPurchase?: { buyerId: string; buyerName: string; percent: number } | null;
};
type Lookup = { kind: "unit"; productId: string; size: string; title: string; here: number } | { kind: "colour"; title: string } | { kind: "retired" | "unknown"; code: string | null };
type MachineTender = { id: number; type: Exclude<TenderType, "cash" | "upi_qr">; amount: string; rrn: string; approval: string; last4: string };

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);
const rupeesToPaise = (v: string) => (/^\d{1,7}(\.\d{1,2})?$/.test(v.trim()) ? Math.round(Number(v.trim()) * 100) : 0);

export function SellPanel({ canPay, isLead, leads, team, meId, onSessionEnd }: { canPay: boolean; isLead: boolean; leads: Approver[]; team: Approver[]; meId: string; onSessionEnd: () => void }) {
  const t = useT();
  const [bag, setBag] = useState<BagItem[]>([]);
  const [priced, setPriced] = useState<Priced | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [paying, setPaying] = useState(false);
  const [cash, setCash] = useState("");
  const [machine, setMachine] = useState<MachineTender[]>([]);
  const [busy, setBusy] = useState(false);
  const [sale, setSale] = useState<PosSale | null>(null);
  const [duplicate, setDuplicate] = useState(false);
  const [upi, setUpi] = useState<UpiState | null>(null);
  const [billsTick, setBillsTick] = useState(0);
  const [customer, setCustomer] = useState<Attached | null>(null);
  const [buyer, setBuyer] = useState<Buyer | null>(null);
  const [coupon, setCoupon] = useState("");
  const [adjustments, setAdjustments] = useState<AdjustmentDraft[]>([]);
  const [wallet, setWallet] = useState<WalletChoice>(NO_WALLET);
  // POS-SALE-12: the staff member buying for themself (staff discount, a store lead approves).
  const [staffBuyer, setStaffBuyer] = useState("");
  const [lead, setLead] = useState("");
  const [leadPin, setLeadPin] = useState("");
  // One sale key per bag (a retried "complete" returns the same bill; the customer's spend code is bound to it).
  const [saleKey, setSaleKey] = useState<string>(newKey);
  const key = useRef<string>(saleKey);
  const seq = useRef(0);

  const fail = useCallback(
    (r: { status: number; message: string }) => {
      if (r.status === 401) return onSessionEnd();
      setError(r.message);
    },
    [onSessionEnd],
  );

  // The server prices every change to the bag (latest answer wins).
  useEffect(() => {
    const n = ++seq.current;
    if (bag.length === 0) {
      const id = setTimeout(() => setPriced(null), 0);
      return () => clearTimeout(id);
    }
    const id = setTimeout(async () => {
      const r = await api<{ bag: Priced }>("/api/pos/bag", "POST", { lines: bag, ...(coupon ? { coupon } : {}), ...(staffBuyer ? { staffPurchase: { staffId: staffBuyer } } : adjustments.length ? { adjustments } : {}), ...(customer ? { customer: customer.token } : {}) });
      if (n !== seq.current) return;
      if (r.ok) {
        setPriced(r.data.bag);
        setError(null);
      } else fail(r);
    }, 120);
    return () => clearTimeout(id);
  }, [bag, coupon, adjustments, customer, staffBuyer, fail]);

  const add = useCallback(
    async (raw: string) => {
      const c = raw.trim();
      if (!c) return;
      const r = await api<{ result: Lookup }>(`/api/pos/lookup?code=${encodeURIComponent(c.slice(0, 128))}`);
      if (!r.ok) {
        scanFeedback(false);
        return fail(r);
      }
      const x = r.data.result;
      if (x.kind !== "unit") {
        scanFeedback(false);
        return setError(x.kind === "colour" ? `${x.title}: that's the colour code — scan the size tag.` : x.kind === "retired" ? "This tag is no longer sold." : "Unknown tag — type the code printed under the barcode.");
      }
      scanFeedback(true);
      setError(null);
      setSale(null);
      setBag((b) => {
        const i = b.findIndex((l) => l.productId === x.productId && l.size === x.size);
        if (i < 0) return [...b, { productId: x.productId, size: x.size, qty: 1 }];
        return b.map((l, j) => (j === i ? { ...l, qty: Math.min(BAG_MAX_QTY, l.qty + 1) } : l));
      });
    },
    [fail],
  );
  useBarcodeScanner((c) => void add(c), !paying);

  const setQty = (i: number, qty: number) => setBag((b) => (qty <= 0 ? b.filter((_, j) => j !== i) : b.map((l, j) => (j === i ? { ...l, qty: Math.min(BAG_MAX_QTY, qty) } : l))));
  const total = priced?.totals.total ?? 0;
  const machineTotal = machine.reduce((n, m) => n + rupeesToPaise(m.amount), 0) + walletTotal(wallet);
  // Display only (the server rounds and checks): cash bills round to the rupee.
  const cashDue = Math.max(0, (cash || machine.length === 0 ? Math.round(total / 100) * 100 : total) - machineTotal);
  const cashIn = rupeesToPaise(cash);

  const parties = () => ({
    ...(customer ? { customer: customer.token } : {}),
    ...(buyer ? { buyer } : {}),
    ...(coupon ? { coupon } : {}),
    ...(adjustments.length ? { adjustments } : {}),
    ...(priced?.manual?.needsApproval && lead ? { approver: { staffId: lead, pin: leadPin } } : {}),
    ...(wallet.spendToken ? { spendToken: wallet.spendToken } : {}),
    ...(staffBuyer ? { staffPurchase: { staffId: staffBuyer }, adjustments: undefined, approver: lead ? { staffId: lead, pin: leadPin } : undefined } : {}),
  });

  function finished(s: PosSale) {
    setSale(s);
    setDuplicate(false);
    setPaying(false);
    setUpi(null);
    setBag([]);
    setCash("");
    setMachine([]);
    setError(null);
    setCustomer(null);
    setBuyer(null);
    setCoupon("");
    setAdjustments([]);
    setWallet(NO_WALLET);
    setStaffBuyer("");
    setLead("");
    setLeadPin("");
    setBillsTick((t) => t + 1);
    const next = newKey();
    key.current = next;
    setSaleKey(next);
  }

  const machineTenders = () => machine.map((m) => (m.type === "card" ? { type: "card", amount: rupeesToPaise(m.amount), rrn: m.rrn, approval: m.approval, last4: m.last4 } : { type: "upi_edc", amount: rupeesToPaise(m.amount), rrn: m.rrn }));

  async function startUpi() {
    setBusy(true);
    const r = await api<{ payment: UpiState }>("/api/pos/upi", "POST", { key: key.current, lines: bag, tenders: machineTenders(), ...parties() });
    setBusy(false);
    if (!r.ok) return fail(r);
    setError(null);
    setUpi(r.data.payment);
  }

  // POS-PAY-02: ask the server every 3 s while the QR is up; the server asks the gateway.
  const upiId = upi?.status === "pending" ? upi.id : null;
  useEffect(() => {
    if (!upiId) return;
    let stop = false;
    const tick = async () => {
      const r = await api<{ payment: UpiState; sale: PosSale | null }>(`/api/pos/upi/${upiId}`, "POST", { action: "check" });
      if (stop) return;
      if (!r.ok) return fail(r);
      if (r.data.sale && r.data.payment.status === "completed") return finished(r.data.sale);
      setUpi(r.data.payment);
    };
    const id = setInterval(() => void tick(), 3000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [upiId, fail]);

  async function cancelUpi() {
    if (!upi) return;
    const r = await api<{ payment: UpiState; sale: PosSale | null }>(`/api/pos/upi/${upi.id}`, "POST", { action: "cancel" });
    if (!r.ok) return fail(r);
    if (r.data.sale && r.data.payment.status === "completed") return finished(r.data.sale);
    setUpi(null);
  }

  async function complete() {
    setBusy(true);
    const tenders = [...machineTenders(), ...walletTenders(wallet), ...(cash ? [{ type: "cash", tendered: cashIn }] : [])];
    const r = await api<{ sale: PosSale }>("/api/pos/sale", "POST", { key: key.current, lines: bag, tenders, ...parties() });
    setBusy(false);
    if (!r.ok) return fail(r);
    finished(r.data.sale);
  }

  // POS-DEV-05: keep the customer screen (second window) in step with the bag, the UPI QR and the finished bill.
  useEffect(() => {
    if (upi?.status === "pending" && upi.qr) return publishDisplay({ kind: "upi", amount: upi.amount, qr: upi.qr, expiresAt: upi.expiresAt });
    if (sale && !duplicate && sale.status === "completed") {
      const change = sale.tenders.reduce((n, t) => n + (t.type === "cash" ? t.change : 0), 0);
      return publishDisplay({ kind: "done", number: sale.number, total: sale.totals.payable, savings: sale.totals.savings, change });
    }
    if (bag.length && priced) {
      return publishDisplay({
        kind: "bag",
        lines: priced.lines.map((l) => ({ title: l.title, size: l.size, qty: l.qty, net: l.net, mrp: l.unitMrp * l.qty })),
        total: priced.totals.total,
        savings: priced.totals.savings,
        // Faces the queue too: first name only, never the number.
        customer: customer?.firstName ?? null,
      });
    }
    publishDisplay({ kind: "idle" });
  }, [bag.length, priced, upi, sale, duplicate, customer]);

  // POS-NFR-05 keyboard: F2 = scan / search box, F4 = Pay.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F2") {
        e.preventDefault();
        (document.querySelector("input[data-scan-input]") as HTMLInputElement | null)?.focus();
      } else if (e.key === "F4" && canPay && priced && bag.length && !paying) {
        e.preventDefault();
        setError(null);
        setPaying(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canPay, priced, bag.length, paying]);

  const quick = [...new Set([Math.ceil(cashDue / 100) * 100, Math.ceil(cashDue / 10_000) * 10_000, Math.ceil(cashDue / 50_000) * 50_000, Math.ceil(cashDue / 200_000) * 200_000])].filter((v) => v > 0).slice(0, 4);

  return (
    <div className="w-full max-w-2xl space-y-4">
      <form
        className="flex gap-2 print:hidden"
        onSubmit={(e) => {
          e.preventDefault();
          void add(code);
          setCode("");
        }}
      >
        <AInput data-scan-input value={code} onChange={(e) => setCode(e.target.value.slice(0, 128))} placeholder={t("Scan a tag or type a code")} aria-label={t("Scan a tag or type a code")} className="h-12 font-mono" autoFocus />
        <AButton type="submit" className="h-12" aria-label="Add to bag">
          <AIcon icon={Search01Icon} />
        </AButton>
      </form>
      {error && !paying ? (
        <p className="text-sm text-destructive print:hidden" role="alert">
          {error}
        </p>
      ) : null}

      {sale ? (
        <section className="space-y-3" aria-label="Last bill">
          <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
            <p className="text-sm">
              Bill <b className="font-mono">{sale.number}</b> {sale.status === "voided" ? "voided." : duplicate ? "— duplicate copy." : "done."}
              {!duplicate && sale.status === "completed" && sale.tenders.find((t) => t.type === "cash" && t.change > 0) ? (
                <>
                  {" "}
                  Give change: <b className="text-lg">{formatINR((sale.tenders.find((t) => t.type === "cash") as { change: number }).change)}</b>
                </>
              ) : null}
            </p>
            <div className="flex gap-2">
              <AButton variant="outline" onClick={() => window.print()}>
                <AIcon icon={PrinterIcon} /> {t("Print bill")}
              </AButton>
              <AButton variant="ghost" onClick={() => (setSale(null), setDuplicate(false))} aria-label="Close the bill">
                <AIcon icon={Cancel01Icon} />
              </AButton>
            </div>
          </div>
          <div className="rounded-xl border border-border bg-white p-2 print:border-0 print:p-0">
            <Receipt sale={sale} duplicate={duplicate} />
          </div>
        </section>
      ) : null}

      <section className="rounded-xl border border-border bg-card print:hidden" aria-label="Bag">
        {bag.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">{t("Scan a tag to start a bill.")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {bag.map((l, i) => {
              const p = priced?.lines.find((x) => x.productId === l.productId && x.size === l.size);
              const here = priced?.stock.find((x) => x.productId === l.productId && x.size === l.size)?.here;
              return (
                <li key={`${l.productId}-${l.size}`} className="flex flex-wrap items-center gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="break-words font-medium">{p?.title ?? "…"}</p>
                    <p className="text-xs text-muted-foreground">
                      {p?.colour} · Size {l.size}
                      {here !== undefined && here < l.qty ? <span className="ml-1 font-semibold text-red-600">· only {here} here</span> : null}
                      {p?.manualDiscount ? <span className="ml-1 text-red-600">· −{formatINR(p.manualDiscount)} by hand</span> : null}
                    </p>
                    {team.length > 1 ? (
                      <select
                        className="mt-1 h-8 rounded-md border border-input bg-background px-2 text-xs"
                        aria-label={`Sold by (${p?.title ?? "item"})`}
                        value={l.salespersonId ?? meId}
                        onChange={(e) => setBag((b) => b.map((x, j) => (j === i ? { ...x, salespersonId: e.target.value === meId ? undefined : e.target.value } : x)))}
                      >
                        {team.map((t) => (
                          <option key={t.id} value={t.id}>
                            Sold by {t.name}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1">
                    <AButton variant="outline" size="sm" onClick={() => setQty(i, l.qty - 1)} aria-label={`One less ${p?.title ?? ""}`}>
                      <AIcon icon={l.qty === 1 ? Delete02Icon : MinusSignIcon} />
                    </AButton>
                    <span className="w-6 text-center tabular-nums" aria-label="Quantity">
                      {l.qty}
                    </span>
                    <AButton variant="outline" size="sm" onClick={() => setQty(i, l.qty + 1)} aria-label={`One more ${p?.title ?? ""}`}>
                      <AIcon icon={PlusSignIcon} />
                    </AButton>
                  </div>
                  <div className="w-24 text-right">
                    <p className="font-semibold tabular-nums">{p ? formatINR(p.net) : "…"}</p>
                    {p && p.unitMrp * p.qty > p.net ? <p className="text-xs text-muted-foreground line-through">{formatINR(p.unitMrp * p.qty)}</p> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {bag.length > 0 ? (
          <div className="space-y-3 border-t border-border p-4">
            <CustomerPanel customer={customer} buyer={buyer} onCustomer={setCustomer} onBuyer={setBuyer} onSessionEnd={onSessionEnd} />
            <DiscountPanel
              items={bag.map((l) => ({ productId: l.productId, size: l.size, title: priced?.lines.find((x) => x.productId === l.productId && x.size === l.size)?.title ?? l.productId }))}
              coupon={coupon}
              couponInfo={priced?.coupon ?? null}
              adjustments={adjustments}
              manualTotal={priced?.manual?.total ?? 0}
              onCoupon={setCoupon}
              onAdjustments={setAdjustments}
            />
            {priced?.manual?.overCounterLimit ? <p className="text-sm text-destructive">This discount is above what anyone at the counter can approve — lower it.</p> : null}
            {canPay && team.length > 1 ? (
              <label className="flex flex-wrap items-center gap-2 text-sm">
                <span>Staff purchase for</span>
                <select className="h-8 rounded-md border border-input bg-background px-2 text-xs" aria-label="Staff member buying for themself" value={staffBuyer} onChange={(e) => (setStaffBuyer(e.target.value), e.target.value ? setAdjustments([]) : null)}>
                  <option value="">— not a staff purchase —</option>
                  {team.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
                {priced?.staffPurchase ? <span className="text-red-600">{priced.staffPurchase.percent}% staff discount</span> : null}
              </label>
            ) : null}
          </div>
        ) : null}
        {priced ? (
          <div className="space-y-2 border-t border-border p-4">
            <div className="flex items-baseline justify-between text-sm">
              <span>
                {priced.totals.items} {t("items · GST included")}
              </span>
              {priced.totals.savings > 0 ? <span className="text-red-600">
                  {t("You save")} {formatINR(priced.totals.savings)}
                </span> : null}
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-lg font-semibold">{t("Total")}</span>
              <span className="text-2xl font-bold tabular-nums">{formatINR(priced.totals.total)}</span>
            </div>
            {canPay ? (
              <AButton
                className="h-12 w-full text-base"
                onClick={() => {
                  setError(null);
                  setPaying(true);
                }}
              >
                {t("Pay")} {formatINR(priced.totals.total)}
              </AButton>
            ) : (
              <p className="text-center text-sm text-muted-foreground">A cashier takes the payment.</p>
            )}
            <AButton variant="ghost" className="w-full" onClick={() => setBag([])}>
              {t("Clear bag")}
            </AButton>
          </div>
        ) : null}
      </section>

      <FormDialog open={paying} onOpenChange={setPaying} title={`Payment · ${formatINR(total)}`} description="Card / UPI: take the payment on the machine first, then type the slip details." submitLabel={busy ? "Completing…" : t("Complete sale")} onSubmit={() => void complete()}>
        <WalletTenders
          customerToken={customer?.token ?? null}
          saleKey={saleKey}
          quoteBody={{ lines: bag, ...(coupon ? { coupon } : {}), ...(adjustments.length ? { adjustments } : {}) }}
          value={wallet}
          onChange={setWallet}
          onSessionEnd={onSessionEnd}
        />
        {machine.map((m, i) => (
          <fieldset key={m.id} className="space-y-2 rounded-lg border border-border p-3">
            <legend className="flex items-center gap-2 px-1 text-sm font-medium">
              {TENDER_LABEL[m.type]}
              <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setMachine((x) => x.filter((_, j) => j !== i))} aria-label={`Remove ${TENDER_LABEL[m.type]}`}>
                <AIcon icon={Cancel01Icon} />
              </button>
            </legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <AInput inputMode="decimal" placeholder="Amount ₹" aria-label="Amount in rupees" value={m.amount} onChange={(e) => setMachine((x) => x.map((y, j) => (j === i ? { ...y, amount: e.target.value.replace(/[^\d.]/g, "") } : y)))} />
              <AInput inputMode="numeric" maxLength={12} placeholder="RRN (12 digits)" aria-label="RRN from the slip" value={m.rrn} onChange={(e) => setMachine((x) => x.map((y, j) => (j === i ? { ...y, rrn: e.target.value.replace(/\D/g, "") } : y)))} />
              {m.type === "card" ? (
                <>
                  <AInput maxLength={6} placeholder="Approval code" aria-label="Approval code from the slip" value={m.approval} onChange={(e) => setMachine((x) => x.map((y, j) => (j === i ? { ...y, approval: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") } : y)))} />
                  <AInput inputMode="numeric" maxLength={4} placeholder="Card last 4 digits" aria-label="Last 4 digits of the card" value={m.last4} onChange={(e) => setMachine((x) => x.map((y, j) => (j === i ? { ...y, last4: e.target.value.replace(/\D/g, "") } : y)))} />
                </>
              ) : null}
            </div>
          </fieldset>
        ))}
        {machine.length < 3 ? (
          <div className="flex flex-wrap gap-2">
            {(["card", "upi_edc"] as const).map((t) => (
              <AButton key={t} type="button" variant="outline" size="sm" onClick={() => setMachine((x) => [...x, { id: Date.now(), type: t, amount: x.length === 0 && !cash ? String(total / 100) : "", rrn: "", approval: "", last4: "" }])}>
                <AIcon icon={CreditCardIcon} /> {TENDER_LABEL[t]}
              </AButton>
            ))}
          </div>
        ) : null}
        {!cash && walletTotal(wallet) === 0 ? (
          <AButton type="button" variant="outline" className="w-full" loading={busy} onClick={() => void startUpi()}>
            <AIcon icon={QrCodeIcon} /> UPI QR for {formatINR(Math.max(0, total - machineTotal))}
          </AButton>
        ) : null}
        <div className="space-y-2">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Cash received (₹){cashDue > 0 ? ` · due ${formatINR(cashDue)}` : ""}</span>
            <AInput inputMode="numeric" value={cash} onChange={(e) => setCash(e.target.value.replace(/\D/g, "").slice(0, 7))} placeholder="0" />
          </label>
          {cashDue > 0 ? (
            <div className="flex flex-wrap gap-2">
              {quick.map((v) => (
                <AButton key={v} type="button" variant="outline" size="sm" onClick={() => setCash(String(v / 100))}>
                  {formatINR(v)}
                </AButton>
              ))}
            </div>
          ) : null}
          {cash && cashIn >= cashDue ? (
            <p className="text-sm">
              Change: <b className="tabular-nums">{formatINR(cashIn - cashDue)}</b>
            </p>
          ) : null}
        </div>
        {priced?.manual?.needsApproval ? (
          <div className="space-y-2 rounded-lg border border-border p-3">
            <p className="text-sm font-medium">{staffBuyer ? "Staff purchase — a store lead (not the buyer) approves it" : "Discount above your limit — a store lead approves it"}</p>
            <ApproverFields leads={leads} id={lead} pin={leadPin} onId={setLead} onPin={setLeadPin} />
          </div>
        ) : null}
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </FormDialog>

      <FormDialog open={upi !== null} onOpenChange={(o) => (o ? null : void cancelUpi())} title={`UPI · ${formatINR(upi?.amount ?? 0)}`} description="Ask the customer to scan with any UPI app. The bill is made as soon as the bank confirms." submitLabel="Stop waiting" onSubmit={() => void cancelUpi()}>
        {upi?.status === "pending" && upi.qr ? (
          <div className="flex flex-col items-center gap-2">
            <div className="bg-white p-3">
              <QRCodeSVG value={upi.qr} size={220} level="M" marginSize={2} title={`UPI QR for ${formatINR(upi.amount)}`} />
            </div>
            <p className="text-sm text-muted-foreground" role="status">
              Waiting for the payment… (expires {new Date(upi.expiresAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })})
            </p>
          </div>
        ) : upi ? (
          <p className="text-sm" role="alert">
            {upi.note || "This QR is no longer valid."} Close and try again.
          </p>
        ) : null}
      </FormDialog>

      {canPay ? (
        <BillsPanel
          refresh={billsTick}
          isLead={isLead}
          leads={leads}
          onShow={(s, dup) => {
            setSale(s);
            setDuplicate(dup);
          }}
          onSessionEnd={onSessionEnd}
        />
      ) : null}
    </div>
  );
}
