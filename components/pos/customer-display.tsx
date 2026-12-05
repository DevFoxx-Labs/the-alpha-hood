"use client";

import { QRCodeSVG } from "qrcode.react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { formatINR } from "@/lib/format";
import { DISPLAY_CONSENT_LABEL, type DisplayConsentPurpose, type DisplayConsentView, type DisplayState } from "@/lib/pos/display-types";

/**
 * POS-DEV-05 customer-facing display, two ways:
 * - **Second monitor on the register PC** (M6b): a second window fed through a same-origin BroadcastChannel — no
 *   server, nothing stored.
 * - **Paired tablet** (M7a): the tablet types a pairing code from the register once; then it polls the server for
 *   what to show. Its cookie can only read this register's screen and answer a consent question — nothing else.
 *
 * What it shows: items, prices, total, savings, the UPI QR, "thank you" — and a first name, never a phone number.
 * Consent questions (tablet only): the customer taps their own choices; nothing is pre-ticked by us.
 */
export type { DisplayState };
export const DISPLAY_CHANNEL = "ah-pos-display";

// Register side ---------------------------------------------------------------------------------

let remote = false;
let pending: DisplayState | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** The register turns server pushes on when it has a paired tablet (GET /api/pos/display). */
export function setRemoteScreens(on: boolean) {
  remote = on;
}

function flush() {
  timer = null;
  const s = pending;
  pending = null;
  if (!s || !remote) return;
  void fetch("/api/pos/display", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "show", state: s }) }).catch(() => undefined);
}

/** Register side: send the current state to the second window and (if paired) the tablets — coalesced to ≤ 4 / s. */
export function publishDisplay(state: DisplayState) {
  if (typeof BroadcastChannel !== "undefined") {
    const ch = new BroadcastChannel(DISPLAY_CHANNEL);
    ch.postMessage(state);
    ch.close();
  }
  if (!remote) return;
  pending = state;
  if (!timer) timer = setTimeout(flush, 250);
}

// Display side (`/pos/display`) -----------------------------------------------------------------

const KINDS = ["idle", "bag", "upi", "done"];
type Feed = { stateVersion: number; state?: DisplayState; consent: DisplayConsentView | null; name: string };

export function CustomerDisplay() {
  const [state, setState] = useState<DisplayState>({ kind: "idle" });
  const [mode, setMode] = useState<"checking" | "local" | "tablet" | "off">("checking");
  const [consent, setConsent] = useState<DisplayConsentView | null>(null);
  const [pairing, setPairing] = useState(false);
  const version = useRef(-1);

  // Same-PC second monitor.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(DISPLAY_CHANNEL);
    ch.onmessage = (e: MessageEvent<DisplayState>) => {
      const s = e.data;
      if (s && typeof s === "object" && KINDS.includes((s as { kind?: string }).kind ?? "")) setState(s);
    };
    return () => ch.close();
  }, []);

  const poll = useCallback(async (): Promise<"tablet" | "local" | "off"> => {
    try {
      const r = await fetch(`/api/pos/screen/feed?since=${version.current}`, { cache: "no-store" });
      if (r.status === 401) return "local";
      if (!r.ok) return r.status === 503 ? "off" : "tablet";
      const f = (await r.json()) as Feed;
      version.current = f.stateVersion;
      if (f.state && KINDS.includes(f.state.kind)) setState(f.state);
      setConsent((cur) => (f.consent?.id === cur?.id ? cur : f.consent));
      return "tablet";
    } catch {
      return "tablet"; // offline for a moment: keep the last screen
    }
  }, []);

  // Paired tablet: poll every 1.5 s while visible.
  useEffect(() => {
    let stop = false;
    let id: ReturnType<typeof setTimeout> | null = null;
    const loop = async () => {
      if (stop) return;
      const m = document.visibilityState === "visible" ? await poll() : "tablet";
      if (stop) return;
      setMode(m);
      if (m === "tablet") id = setTimeout(loop, 1500);
    };
    void loop();
    return () => {
      stop = true;
      if (id) clearTimeout(id);
    };
  }, [poll, pairing]);

  return (
    <div className="relative flex min-h-dvh flex-col bg-black text-white">
      <header className="flex items-center justify-between px-8 py-6">
        <span className="font-display text-3xl tracking-wide">THE ALPHA HOOD</span>
        {mode === "local" ? (
          <button type="button" className="text-sm text-white/40 underline-offset-4 hover:underline" onClick={() => setPairing(true)}>
            Pair this tablet
          </button>
        ) : null}
      </header>
      <main className="flex flex-1 items-center justify-center p-8">
        <Screen state={state} />
      </main>
      {consent ? <ConsentCard key={consent.id} ask={consent} onDone={() => setConsent(null)} /> : null}
      {pairing ? <PairForm onClose={() => setPairing(false)} onPaired={() => ((version.current = -1), setPairing(false), setMode("tablet"))} /> : null}
    </div>
  );
}

function Screen({ state }: { state: DisplayState }) {
  if (state.kind === "idle") return <p className="text-center text-2xl text-white/80">Welcome · स्वागत है</p>;
  if (state.kind === "bag") {
    return (
      <div className="w-full max-w-3xl space-y-4">
        <ul className="divide-y divide-white/15 text-xl">
          {state.lines.map((l, i) => (
            <li key={i} className="flex items-center justify-between gap-4 py-3">
              <span className="min-w-0 break-words">
                {l.title} · {l.size} × {l.qty}
              </span>
              <span className="shrink-0 text-right tabular-nums">
                {formatINR(l.net)}
                {l.mrp > l.net ? <span className="block text-sm text-white/50 line-through">{formatINR(l.mrp)}</span> : null}
              </span>
            </li>
          ))}
        </ul>
        <div className="flex items-baseline justify-between border-t border-white/30 pt-4">
          <span className="text-2xl">Total · कुल</span>
          <span className="text-5xl font-bold tabular-nums">{formatINR(state.total)}</span>
        </div>
        {state.savings > 0 ? <p className="text-right text-xl text-volt">You save · आपकी बचत {formatINR(state.savings)}</p> : null}
        {state.customer ? <p className="text-white/70">Bill for {state.customer}</p> : null}
      </div>
    );
  }
  if (state.kind === "upi") {
    return (
      <div className="flex flex-col items-center gap-4">
        <p className="text-2xl">Scan to pay · स्कैन करके भुगतान करें</p>
        <div className="bg-white p-4">
          <QRCodeSVG value={state.qr} size={320} level="M" marginSize={2} title={`UPI QR for ${formatINR(state.amount)}`} />
        </div>
        <p className="text-4xl font-bold tabular-nums">{formatINR(state.amount)}</p>
      </div>
    );
  }
  return (
    <div className="space-y-3 text-center">
      <p className="text-3xl">Thank you · धन्यवाद</p>
      <p className="text-xl text-white/80">
        Bill {state.number} · {formatINR(state.total)}
      </p>
      {state.change > 0 ? <p className="text-2xl">Change · बाकी {formatINR(state.change)}</p> : null}
      {state.savings > 0 ? <p className="text-xl text-volt">You saved {formatINR(state.savings)}</p> : null}
    </div>
  );
}

/** POS-CUS-03: the customer's own choices. Each starts at what they chose before (off if never asked). */
function ConsentCard({ ask, onDone }: { ask: DisplayConsentView; onDone: () => void }) {
  const [choice, setChoice] = useState<Record<string, boolean>>(() => Object.fromEntries(ask.purposes.map((p) => [p.purpose, p.on])));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [privacyUrl] = useState(() => (typeof window === "undefined" ? "/privacy" : `${window.location.origin}/privacy`));

  async function send(choices: Partial<Record<DisplayConsentPurpose, boolean>>) {
    setBusy(true);
    const r = await fetch("/api/pos/screen/answer", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ askId: ask.id, choices }) }).catch(() => null);
    setBusy(false);
    if (r?.ok) {
      setMsg("Saved · सेव हो गया");
      setTimeout(onDone, 1500);
    } else {
      const e = (await r?.json().catch(() => null)) as { error?: { message?: string } } | null;
      setMsg(e?.error?.message ?? "Couldn't save. Ask the cashier.");
    }
  }

  const changed = Object.fromEntries(ask.purposes.filter((p) => p.purpose !== "alpha_club" || !p.on).map((p) => [p.purpose, choice[p.purpose]])) as Partial<Record<DisplayConsentPurpose, boolean>>;
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/90 p-6" role="dialog" aria-modal="true" aria-labelledby="consent-title">
      <div className="w-full max-w-2xl space-y-5 border border-white/20 bg-neutral-950 p-6">
        <h2 id="consent-title" className="text-2xl font-semibold">
          {ask.firstName ? `Hi ${ask.firstName}! ` : ""}What would you like from us? · आप हमसे क्या पाना चाहेंगे?
        </h2>
        <p className="text-white/70">Your choice — say no to all and nothing changes. You can change it any time in your account (Privacy &amp; Legal).</p>
        <ul className="space-y-3">
          {ask.purposes.map((p) => {
            const l = DISPLAY_CONSENT_LABEL[p.purpose];
            const member = p.purpose === "alpha_club" && p.on;
            return (
              <li key={p.purpose} className="flex items-center justify-between gap-4 border-b border-white/10 pb-3">
                <span className="min-w-0">
                  <span className="block text-lg">
                    {l.en} · {l.hi}
                  </span>
                  <span className="block text-sm text-white/60">{member ? "You're a member." : l.note}</span>
                </span>
                {member ? null : (
                  <span className="flex shrink-0 gap-2">
                    {[true, false].map((v) => (
                      <button key={String(v)} type="button" aria-pressed={choice[p.purpose] === v} onClick={() => setChoice((c) => ({ ...c, [p.purpose]: v }))} className={`min-h-12 min-w-20 border px-4 text-lg ${choice[p.purpose] === v ? "border-volt bg-volt text-black" : "border-white/30"}`}>
                        {v ? "Yes · हाँ" : "No · नहीं"}
                      </button>
                    ))}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 text-sm text-white/60">
            <span className="bg-white p-1">
              <QRCodeSVG value={privacyUrl} size={72} level="M" title="Privacy Notice" />
            </span>
            Privacy Notice
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void send({})} className="min-h-12 border border-white/30 px-5 text-lg">
              Not now
            </button>
            <button type="button" disabled={busy} onClick={() => void send(changed)} className="min-h-12 bg-white px-6 text-lg font-semibold text-black">
              Save · सेव करें
            </button>
          </div>
        </div>
        {msg ? (
          <p role="status" className="text-lg">
            {msg}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Pairing the tablet once with the 8-digit code a store lead shows at the register. */
function PairForm({ onClose, onPaired }: { onClose: () => void; onPaired: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await fetch("/api/pos/screen/enrol", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) }).catch(() => null);
    setBusy(false);
    if (r?.ok) return onPaired();
    const j = (await r?.json().catch(() => null)) as { error?: { message?: string } } | null;
    setError(j?.error?.message ?? "No connection.");
  }
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/90 p-6" role="dialog" aria-modal="true" aria-labelledby="pair-title">
      <form onSubmit={(e) => void submit(e)} className="w-full max-w-md space-y-4 border border-white/20 bg-neutral-950 p-6">
        <h2 id="pair-title" className="text-xl font-semibold">
          Pair this tablet
        </h2>
        <p className="text-sm text-white/70">At the register: Customer screen → Pair a tablet (store lead). Type the 8-digit code here.</p>
        <label className="block space-y-1 text-sm">
          <span>Pairing code</span>
          <input inputMode="numeric" autoComplete="off" maxLength={8} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="w-full border border-white/30 bg-black px-3 py-3 font-mono text-2xl tracking-widest" />
        </label>
        {error ? (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-11 border border-white/30 px-4">
            Cancel
          </button>
          <button type="submit" disabled={busy || code.length !== 8} className="min-h-11 bg-white px-5 font-semibold text-black disabled:opacity-50">
            Pair
          </button>
        </div>
      </form>
    </div>
  );
}
