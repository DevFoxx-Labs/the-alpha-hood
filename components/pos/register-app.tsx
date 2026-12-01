"use client";

import { ArrowLeft01Icon, LockIcon, Search01Icon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { useBarcodeScanner, scanFeedback } from "@/components/admin/scan/use-barcode-scanner";
import { AButton, AIcon, AInput } from "@/components/admin/ui";
import { formatINR } from "@/lib/format";
import { POS_SCREEN_LOCK_MS } from "@/lib/pos/auth-types";
import { POS_ROLE_META, type PosRole } from "@/lib/pos/permissions";
import { cn } from "@/lib/utils";
import { api } from "./api";
import { ShiftPanel } from "./shift-panel";

/**
 * The register (`/pos`, POS-M1a). Enrol → pick your name → PIN → signed in. The screen locks after 2 minutes without
 * input (the session ends; the next person signs in). Everything is checked on the server; this screen only asks.
 * POS-M1b: the shift & cash panel (open / cash movements / X / blind close). Selling and bills arrive in POS-M1c;
 * a signed-in person can also look up any tag (CODE-53).
 */
type Card = { id: string; name: string; role: PosRole; needsPin: boolean; locked: boolean };
type Register = { name: string; storeCode: string };
type Lookup =
  | { kind: "unit"; title: string; colour: string; size: string; price: number; mrp: number; here: number; online: number; otherStores: { code: string; name: string; onHand: number }[]; sizes: { size: string; here: number }[] }
  | { kind: "colour"; title: string; sizes: { size: string; here: number }[] }
  | { kind: "retired" | "unknown"; code: string | null };

export function RegisterApp() {
  const [phase, setPhase] = useState<"loading" | "enrol" | "pick" | "pin" | "setup" | "in" | "off">("loading");
  const [register, setRegister] = useState<Register | null>(null);
  const [people, setPeople] = useState<Card[]>([]);
  const [who, setWho] = useState<Card | null>(null);
  const [me, setMe] = useState<{ id: string; name: string; role: PosRole } | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const s = await api<{ staff: { id: string; name: string; role: PosRole }; register: Register }>("/api/pos/session");
    if (s.ok) {
      setRegister(s.data.register);
      setMe(s.data.staff);
      // People on this register: the store leads who can approve (cash drop, big variance).
      const r = await api<{ register: Register; staff: Card[] }>("/api/pos/register");
      if (r.ok) setPeople(r.data.staff);
      return setPhase("in");
    }
    const r = await api<{ register: Register; staff: Card[] }>("/api/pos/register");
    if (r.ok) {
      setRegister(r.data.register);
      setPeople(r.data.staff);
      return setPhase("pick");
    }
    setPhase(r.status === 503 ? "off" : "enrol");
  }, []);
  useEffect(() => {
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);

  const lock = useCallback(async () => {
    await api("/api/pos/session", "DELETE", {});
    setMe(null);
    setWho(null);
    setMessage(null);
    await load();
  }, [load]);

  // POS-AUTH-03: lock after 2 minutes without input.
  useEffect(() => {
    if (phase !== "in") return;
    let timer = setTimeout(() => void lock(), POS_SCREEN_LOCK_MS);
    const bump = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void lock(), POS_SCREEN_LOCK_MS);
    };
    const events = ["pointerdown", "keydown"] as const;
    events.forEach((e) => window.addEventListener(e, bump, true));
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, bump, true));
    };
  }, [phase, lock]);

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex items-center justify-between gap-3 border-b border-border bg-card px-4 py-3">
        <div className="text-sm">
          <b>THE ALPHA HOOD</b> · Register
          {register ? (
            <span className="ml-2 text-muted-foreground">
              {register.storeCode} · {register.name}
            </span>
          ) : null}
        </div>
        {phase === "in" && me ? (
          <div className="flex items-center gap-3 text-sm">
            <span>
              {me.name} <span className="text-muted-foreground">· {POS_ROLE_META[me.role].label}</span>
            </span>
            <AButton variant="outline" size="sm" onClick={() => void lock()} aria-label="Lock the register">
              <AIcon icon={LockIcon} /> Lock
            </AButton>
          </div>
        ) : null}
      </header>
      <main className="flex flex-1 items-start justify-center p-4 sm:p-8">
        {phase === "loading" ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {phase === "off" ? <p className="max-w-sm text-center text-sm">The point of sale is switched off. Ask the owner (Settings).</p> : null}
        {phase === "enrol" ? <Enrol onDone={() => void load()} /> : null}
        {phase === "pick" ? (
          <Pick
            people={people}
            onPick={(c) => {
              setWho(c);
              setMessage(null);
              setPhase(c.needsPin ? "setup" : "pin");
            }}
          />
        ) : null}
        {phase === "pin" && who ? <PinEntry who={who} message={message} onBack={() => setPhase("pick")} onDone={() => void load()} onError={setMessage} /> : null}
        {phase === "setup" && who ? <SetupPin who={who} onBack={() => setPhase("pick")} onDone={() => (setMessage("PIN saved — sign in with it."), setPhase("pin"))} /> : null}
        {phase === "in" && me ? (
          <div className="flex w-full max-w-5xl flex-col items-center gap-6 lg:flex-row lg:items-start lg:justify-center">
            <ShiftPanel role={me.role} leads={people.filter((p) => p.role === "store_lead" && p.id !== me.id && !p.locked && !p.needsPin).map((p) => ({ id: p.id, name: p.name }))} onSessionEnd={() => void lock()} />
            <LookupPanel onSessionEnd={() => void lock()} />
          </div>
        ) : null}
      </main>
    </div>
  );
}

function Enrol({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-card p-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await api("/api/pos/enrol", "POST", { code });
        setBusy(false);
        if (!r.ok) return setError(r.message);
        onDone();
      }}
    >
      <h1 className="text-lg font-semibold">Set up this register</h1>
      <p className="text-sm text-muted-foreground">Ask the owner or store manager to add a register in Admin → Registers & POS staff, then type the 8-digit pairing code.</p>
      <AInput inputMode="numeric" autoComplete="one-time-code" maxLength={9} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 8))} aria-label="Pairing code" className="h-12 text-center font-mono text-2xl tracking-[0.3em]" placeholder="••••••••" />
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
      <AButton type="submit" className="h-11 w-full" loading={busy} disabled={code.length !== 8}>
        Enrol register
      </AButton>
    </form>
  );
}

function Pick({ people, onPick }: { people: Card[]; onPick: (c: Card) => void }) {
  if (people.length === 0) return <p className="max-w-sm text-center text-sm">Nobody is set up for this store yet. Add people in Admin → Registers & POS staff.</p>;
  return (
    <div className="w-full max-w-3xl">
      <h1 className="mb-4 text-center text-lg font-semibold">Who&apos;s signing in?</h1>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {people.map((c) => (
          <button key={c.id} type="button" onClick={() => onPick(c)} className="flex min-h-24 flex-col items-center justify-center gap-1 rounded-xl border border-border bg-card p-4 text-center hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className="text-base font-semibold">{c.name}</span>
            <span className="text-xs text-muted-foreground">{POS_ROLE_META[c.role].label}</span>
            {c.locked ? <span className="text-xs font-semibold text-red-600">Locked</span> : c.needsPin ? <span className="text-xs text-orange-700">Set PIN</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 6-digit pad (48 px+ touch targets; keyboard digits work too). */
function PinPad({ value, onChange, onSubmit, busy }: { value: string; onChange: (v: string) => void; onSubmit: () => void; busy: boolean }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) onChange((value + e.key).slice(0, 6));
      else if (e.key === "Backspace") onChange(value.slice(0, -1));
      else if (e.key === "Enter" && value.length === 6) onSubmit();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [value, onChange, onSubmit]);
  return (
    <div className="space-y-4">
      <div className="flex justify-center gap-2" aria-label={`${value.length} of 6 digits entered`} role="status">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className={cn("h-4 w-4 rounded-full border-2 border-foreground", i < value.length && "bg-foreground")} />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"].map((k, i) =>
          k === "" ? (
            <span key={i} />
          ) : (
            <button
              key={i}
              type="button"
              disabled={busy}
              aria-label={k === "⌫" ? "Delete digit" : `Digit ${k}`}
              onClick={() => onChange(k === "⌫" ? value.slice(0, -1) : (value + k).slice(0, 6))}
              className="h-14 rounded-lg border border-border bg-card text-xl font-semibold hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              {k}
            </button>
          ),
        )}
      </div>
    </div>
  );
}

function PinEntry({ who, message, onBack, onDone, onError }: { who: Card; message: string | null; onBack: () => void; onDone: () => void; onError: (m: string) => void }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = useCallback(
    async (value: string) => {
      if (value.length !== 6 || busy) return;
      setBusy(true);
      const r = await api("/api/pos/session", "POST", { staffId: who.id, pin: value });
      setBusy(false);
      setPin("");
      if (!r.ok) return onError(r.message);
      onDone();
    },
    [busy, who.id, onDone, onError],
  );
  // The 6th digit signs in (no extra tap at the counter).
  const change = (v: string) => {
    setPin(v);
    if (v.length === 6) void submit(v);
  };
  return (
    <div className="w-full max-w-xs space-y-4 rounded-xl border border-border bg-card p-6">
      <button type="button" onClick={onBack} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <AIcon icon={ArrowLeft01Icon} /> Not {who.name}?
      </button>
      <h1 className="text-center text-lg font-semibold">{who.name}, enter your PIN</h1>
      <PinPad value={pin} onChange={change} onSubmit={() => void submit(pin)} busy={busy} />
      {message ? <p className="text-center text-sm text-destructive" role="alert">{message}</p> : null}
    </div>
  );
}

function SetupPin({ who, onBack, onDone }: { who: Card; onBack: () => void; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [step, setStep] = useState<"code" | "pin" | "again">("code");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (confirm: string) => {
    if (confirm !== pin) {
      setError("The two PINs don't match. Start again.");
      setPin("");
      setAgain("");
      return setStep("pin");
    }
    setBusy(true);
    const r = await api("/api/pos/pin", "POST", { staffId: who.id, setupCode: code, pin });
    setBusy(false);
    if (!r.ok) {
      setError(r.message);
      setPin("");
      setAgain("");
      return setStep(r.message.toLowerCase().includes("setup code") ? "code" : "pin");
    }
    onDone();
  };
  return (
    <div className="w-full max-w-xs space-y-4 rounded-xl border border-border bg-card p-6">
      <button type="button" onClick={onBack} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <AIcon icon={ArrowLeft01Icon} /> Back
      </button>
      <h1 className="text-center text-lg font-semibold">{who.name}, choose your PIN</h1>
      {step === "code" ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            setStep("pin");
          }}
        >
          <p className="text-sm text-muted-foreground">Type the 8-digit setup code you were given.</p>
          <AInput inputMode="numeric" maxLength={8} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 8))} aria-label="Setup code" className="h-12 text-center font-mono text-xl tracking-[0.25em]" />
          <AButton type="submit" className="w-full" disabled={code.length !== 8}>
            Next
          </AButton>
        </form>
      ) : step === "pin" ? (
        <>
          <p className="text-center text-sm text-muted-foreground">6 digits — not 123456, not your birthday.</p>
          <PinPad value={pin} onChange={(v) => (setPin(v), v.length === 6 && setStep("again"))} onSubmit={() => setStep("again")} busy={busy} />
        </>
      ) : (
        <>
          <p className="text-center text-sm text-muted-foreground">Type it again.</p>
          <PinPad value={again} onChange={(v) => (setAgain(v), v.length === 6 && void save(v))} onSubmit={() => void save(again)} busy={busy} />
        </>
      )}
      {error ? <p className="text-center text-sm text-destructive" role="alert">{error}</p> : null}
    </div>
  );
}

function LookupPanel({ onSessionEnd }: { onSessionEnd: () => void }) {
  const [code, setCode] = useState("");
  const [result, setResult] = useState<Lookup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const look = useCallback(
    async (raw: string) => {
      const c = raw.trim();
      if (!c) return;
      const r = await api<{ result: Lookup }>(`/api/pos/lookup?code=${encodeURIComponent(c.slice(0, 128))}`);
      if (!r.ok) {
        if (r.status === 401) return onSessionEnd();
        scanFeedback(false);
        return setError(r.message);
      }
      setError(null);
      scanFeedback(r.data.result.kind === "unit" || r.data.result.kind === "colour");
      setResult(r.data.result);
    },
    [onSessionEnd],
  );
  useBarcodeScanner((c) => void look(c));
  return (
    <div className="w-full max-w-2xl space-y-4">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void look(code);
          setCode("");
        }}
      >
        <AInput ref={input} data-scan-input value={code} onChange={(e) => setCode(e.target.value.slice(0, 128))} placeholder="Scan a tag or type a code" aria-label="Scan a tag or type a code" className="h-12 font-mono" autoFocus />
        <AButton type="submit" className="h-12" aria-label="Look up">
          <AIcon icon={Search01Icon} />
        </AButton>
      </form>
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
      {result?.kind === "unit" ? (
        <section className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">{result.title}</h2>
              <p className="text-sm text-muted-foreground">
                {result.colour} · Size <b className="text-foreground">{result.size}</b>
              </p>
            </div>
            <div className="text-right">
              <p className="text-xl font-bold tabular-nums">{formatINR(result.price)}</p>
              {result.mrp > result.price ? <p className="text-xs text-muted-foreground line-through">MRP {formatINR(result.mrp)}</p> : null}
            </div>
          </div>
          <dl className="mt-4 grid grid-cols-3 gap-3 text-center text-sm">
            <div className="rounded-lg bg-muted p-3">
              <dt className="text-xs text-muted-foreground">Here</dt>
              <dd className="text-2xl font-bold tabular-nums">{result.here}</dd>
            </div>
            <div className="rounded-lg bg-muted p-3">
              <dt className="text-xs text-muted-foreground">Other stores</dt>
              <dd className="text-2xl font-bold tabular-nums">{result.otherStores.reduce((n, s) => n + s.onHand, 0)}</dd>
            </div>
            <div className="rounded-lg bg-muted p-3">
              <dt className="text-xs text-muted-foreground">Online</dt>
              <dd className="text-2xl font-bold tabular-nums">{result.online}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">Sizes here: {result.sizes.map((s) => `${s.size} ${s.here}`).join(" · ")}</p>
        </section>
      ) : result?.kind === "colour" ? (
        <p className="rounded-xl border border-border bg-card p-5 text-sm">
          {result.title}: that&apos;s the colour code — scan the size tag. Sizes here: {result.sizes.map((s) => `${s.size} ${s.here}`).join(" · ")}
        </p>
      ) : result ? (
        <p className="rounded-xl border border-border bg-card p-5 text-sm">{result.kind === "retired" ? "This tag is no longer sold." : "Unknown tag — type the code printed under the barcode."}</p>
      ) : (
        <p className="text-center text-sm text-muted-foreground">Scan any tag to see its price and stock. Selling and bills arrive in the next update.</p>
      )}
    </div>
  );
}
