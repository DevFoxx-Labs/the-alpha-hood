"use client";

import { Building03Icon, Cancel01Icon, UserAdd01Icon } from "@hugeicons/core-free-icons";
import { useState } from "react";
import { AButton, AIcon, AInput, FormDialog } from "@/components/admin/ui";
import { api } from "./api";
import { useT } from "./i18n";
import { AskConsentButton } from "./register-extras";

/**
 * POS-M2a on the register (POS-CUS-01/02/05/06). "Add customer": the customer's own phone gets a code and they read
 * it out — the counter then sees only a first name and a masked number. The notice is read to / shown to the customer
 * BEFORE the code is sent; the cashier never ticks a consent. Offers / Alpha Club: only the customer, on a paired
 * tablet ("Ask on customer screen", POS-M7a) or later in their account.
 * "Business bill": the buyer's GSTIN, legal name and address (checked on the server).
 */
export type Attached = { token: string; firstName: string | null; maskedPhone: string; isNew: boolean };
export type Buyer = { gstin: string; legalName: string; address: string };

export function CustomerPanel({ customer, buyer, onCustomer, onBuyer, onSessionEnd }: { customer: Attached | null; buyer: Buyer | null; onCustomer: (c: Attached | null) => void; onBuyer: (b: Buyer | null) => void; onSessionEnd: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [challenge, setChallenge] = useState<{ challengeId: string; maskedPhone: string; demoCode?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [b2b, setB2b] = useState(false);
  const [draft, setDraft] = useState<Buyer>({ gstin: "", legalName: "", address: "" });

  const fail = (r: { status: number; message: string }) => (r.status === 401 ? onSessionEnd() : setError(r.message));

  async function send() {
    setBusy(true);
    const r = await api<{ challengeId: string; maskedPhone: string; demoCode?: string }>("/api/pos/customer", "POST", { phone });
    setBusy(false);
    if (!r.ok) return fail(r);
    setChallenge(r.data);
    setStep("code");
    setError(null);
  }

  async function verify() {
    if (!challenge) return;
    setBusy(true);
    const r = await api<{ token: string; customer: Omit<Attached, "token"> }>("/api/pos/customer/verify", "POST", { challengeId: challenge.challengeId, code, ...(name.trim() ? { name } : {}) });
    setBusy(false);
    setCode("");
    if (!r.ok) return fail(r);
    onCustomer({ token: r.data.token, ...r.data.customer });
    setOpen(false);
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {customer ? (
          <span className="inline-flex items-center gap-2 rounded-md border border-border px-2 py-1 text-sm">
            {customer.firstName ?? "Customer"} · {customer.maskedPhone}
            {customer.isNew ? <span className="text-xs text-muted-foreground">(new)</span> : null}
            <button type="button" onClick={() => onCustomer(null)} aria-label="Remove the customer from this bill" className="text-muted-foreground hover:text-foreground">
              <AIcon icon={Cancel01Icon} />
            </button>
          </span>
        ) : null}
        {customer ? (
          <AskConsentButton key={customer.token} customerToken={customer.token} onSessionEnd={onSessionEnd} />
        ) : (
          <AButton
            variant="outline"
            size="sm"
            onClick={() => {
              setStep("phone");
              setPhone("");
              setCode("");
              setName("");
              setChallenge(null);
              setError(null);
              setOpen(true);
            }}
          >
            <AIcon icon={UserAdd01Icon} /> {t("Add customer")}
          </AButton>
        )}
        {buyer ? (
          <span className="inline-flex items-center gap-2 rounded-md border border-border px-2 py-1 text-sm">
            B2B · {buyer.gstin}
            <button type="button" onClick={() => onBuyer(null)} aria-label="Remove the business buyer" className="text-muted-foreground hover:text-foreground">
              <AIcon icon={Cancel01Icon} />
            </button>
          </span>
        ) : (
          <AButton
            variant="ghost"
            size="sm"
            onClick={() => {
              setDraft({ gstin: "", legalName: "", address: "" });
              setB2b(true);
            }}
          >
            <AIcon icon={Building03Icon} /> {t("Business bill (GSTIN)")}
          </AButton>
        )}
      </div>

      <FormDialog open={open} onOpenChange={setOpen} title="Add customer" description={step === "phone" ? "Optional. The customer gets a code on their own phone." : `Ask the customer for the code sent to ${challenge?.maskedPhone ?? ""}.`} submitLabel={busy ? "Please wait…" : step === "phone" ? "Send code" : "Add to bill"} onSubmit={() => void (step === "phone" ? send() : verify())}>
        {step === "phone" ? (
          <>
            <label className="block space-y-1 text-sm">
              <span className="font-medium">Customer&apos;s mobile number</span>
              <AInput inputMode="tel" autoComplete="off" maxLength={14} value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d+]/g, ""))} placeholder="10-digit mobile" />
            </label>
            <p className="rounded-lg border border-border p-3 text-sm">
              Read this to the customer: <b>&ldquo;We will send a code to your phone. By telling us the code you agree to our Terms and Privacy Notice (on our website, under Privacy). We use your number for this bill, returns and your account — not for offers unless you choose that yourself.&rdquo;</b>
            </p>
          </>
        ) : (
          <>
            <label className="block space-y-1 text-sm">
              <span className="font-medium">Code</span>
              <AInput inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="font-mono tracking-widest" />
            </label>
            <label className="block space-y-1 text-sm">
              <span className="font-medium">First name (only for a new customer, optional)</span>
              <AInput maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            {challenge?.demoCode ? <p className="text-xs text-muted-foreground">Demo SMS (not on the live store): {challenge.demoCode}</p> : null}
          </>
        )}
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </FormDialog>

      <FormDialog
        open={b2b}
        onOpenChange={setB2b}
        title="Business bill"
        description="As on the buyer's GST certificate. The bill shows their GSTIN, name and address."
        submitLabel="Use for this bill"
        onSubmit={() => {
          onBuyer({ gstin: draft.gstin.trim().toUpperCase(), legalName: draft.legalName.trim(), address: draft.address.trim() });
          setB2b(false);
        }}
      >
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Buyer GSTIN</span>
          <AInput maxLength={15} value={draft.gstin} onChange={(e) => setDraft((d) => ({ ...d, gstin: e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, "") }))} className="font-mono uppercase" />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Legal name</span>
          <AInput maxLength={150} value={draft.legalName} onChange={(e) => setDraft((d) => ({ ...d, legalName: e.target.value }))} />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Address</span>
          <AInput maxLength={300} value={draft.address} onChange={(e) => setDraft((d) => ({ ...d, address: e.target.value }))} />
        </label>
        <p className="text-xs text-muted-foreground">The GSTIN is checked when you complete the sale.</p>
      </FormDialog>
    </div>
  );
}
