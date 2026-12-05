"use client";

import { Clock01Icon, ComputerIcon, Tablet01Icon, WifiDisconnected01Icon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useState } from "react";
import { AButton, AIcon, FormDialog } from "@/components/admin/ui";
import { api } from "./api";
import { setRemoteScreens } from "./customer-display";
import { useT } from "./i18n";

/**
 * POS-NFR-02: a clear "connection lost" state (the register is online-only: nothing is sold or stored offline).
 * Uses the browser's online / offline events and a light server ping every 30 s while visible.
 */
export function ConnectionBanner({ onChange }: { onChange?: (offline: boolean) => void } = {}) {
  const [offline, setOffline] = useState(false);
  useEffect(() => onChange?.(offline), [offline, onChange]);
  useEffect(() => {
    let stop = false;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      if (!navigator.onLine) return setOffline(true);
      try {
        const r = await fetch("/api/pos/register", { method: "GET", cache: "no-store" });
        if (!stop) setOffline(r.status >= 500 && r.status !== 503 ? true : false);
      } catch {
        if (!stop) setOffline(true);
      }
    };
    const on = () => void check();
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const id = setInterval(on, 30_000);
    const first = setTimeout(on, 0);
    return () => {
      stop = true;
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      clearInterval(id);
      clearTimeout(first);
    };
  }, []);
  if (!offline) return null;
  return (
    <div role="alert" className="flex items-center justify-center gap-2 bg-red-600 px-4 py-2 text-sm font-semibold text-white print:hidden">
      <AIcon icon={WifiDisconnected01Icon} /> Connection lost — don&apos;t take payment until it&apos;s back. Check the store Wi-Fi / 4G router.
    </div>
  );
}

/** POS-AUTH-06: clock in / out for the signed-in person (server time). */
export function ClockButton({ onSessionEnd }: { onSessionEnd: () => void }) {
  const t = useT();
  const [open, setOpen] = useState<{ inAt: string } | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const r = await api<{ open: { inAt: string } | null }>("/api/pos/attendance");
    if (r.ok) setOpen(r.data.open);
    else if (r.status === 401) onSessionEnd();
  }, [onSessionEnd]);
  useEffect(() => {
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);
  if (open === undefined) return null;
  const since = open ? new Date(open.inAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : null;
  return (
    <AButton
      variant="ghost"
      size="sm"
      loading={busy}
      aria-label={open ? `Clock out (in since ${since})` : "Clock in"}
      onClick={async () => {
        setBusy(true);
        const r = await api<{ attendance: { inAt: string; outAt: string | null } }>("/api/pos/attendance", "POST", { action: open ? "out" : "in" });
        setBusy(false);
        if (r.ok) setOpen(r.data.attendance.outAt ? null : r.data.attendance);
        else if (r.status === 401) onSessionEnd();
      }}
    >
      <AIcon icon={Clock01Icon} /> {open ? `${t("Out")} (${since})` : t("Clock in")}
    </AButton>
  );
}

type Screen = { id: string; name: string; status: "pending" | "active"; pairedAt: string | null; lastSeenAt: string | null; pairingExpiresAt: string | null };

/**
 * POS-DEV-05: the customer screen — a second window on this PC (drag it to the second monitor, F11) or paired tablets
 * (M7a). A store lead pairs / unpairs tablets; the register then also sends the screen to the server for them.
 */
export function DisplayButton({ isLead, onSessionEnd }: { isLead: boolean; onSessionEnd: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [screens, setScreens] = useState<Screen[]>([]);
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const r = await api<{ screens: Screen[] }>("/api/pos/display");
    if (!r.ok) return r.status === 401 ? onSessionEnd() : undefined;
    setScreens(r.data.screens);
    setRemoteScreens(r.data.screens.some((s) => s.status === "active"));
  }, [onSessionEnd]);
  useEffect(() => {
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    const r = await api<{ pairingCode?: string }>("/api/pos/display", "POST", body);
    setBusy(false);
    if (!r.ok) return r.status === 401 ? onSessionEnd() : setError(r.message);
    setError(null);
    if (r.data.pairingCode) setCode(r.data.pairingCode);
    void load();
  }

  return (
    <>
      <AButton
        variant="ghost"
        size="sm"
        aria-label="Customer screen"
        onClick={() => {
          setCode(null);
          setError(null);
          setOpen(true);
          void load();
        }}
      >
        <AIcon icon={ComputerIcon} /> {t("Customer screen")}
      </AButton>
      <FormDialog open={open} onOpenChange={setOpen} title="Customer screen" description="Show the bag, total and UPI QR to the customer — on a second monitor of this PC or on a paired tablet." submitLabel="Done" onSubmit={() => setOpen(false)}>
        <AButton type="button" variant="outline" onClick={() => window.open("/pos/display", "ah-pos-display", "popup,width=1024,height=768")}>
          <AIcon icon={ComputerIcon} /> Open on this PC (second monitor)
        </AButton>
        <div className="space-y-2">
          <p className="text-sm font-medium">Tablets</p>
          {screens.length === 0 ? <p className="text-sm text-muted-foreground">No tablet paired.</p> : null}
          <ul className="divide-y divide-border rounded-lg border border-border">
            {screens.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>
                  <AIcon icon={Tablet01Icon} /> {s.name} · <span className="text-muted-foreground">{s.status === "active" ? (s.lastSeenAt ? `seen ${new Date(s.lastSeenAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}` : "paired") : "waiting for the code"}</span>
                </span>
                {isLead ? (
                  <AButton type="button" variant="outline" size="sm" disabled={busy} onClick={() => void act({ action: "unpair", id: s.id })} aria-label={`Unpair ${s.name}`}>
                    Unpair
                  </AButton>
                ) : null}
              </li>
            ))}
          </ul>
          {isLead ? (
            <AButton type="button" variant="outline" size="sm" disabled={busy} onClick={() => void act({ action: "pair", name: "Counter tablet" })}>
              <AIcon icon={Tablet01Icon} /> Pair a tablet
            </AButton>
          ) : (
            <p className="text-xs text-muted-foreground">A store lead pairs and unpairs tablets.</p>
          )}
          {code ? (
            <p className="rounded-lg border border-border p-3 text-sm" role="status">
              On the tablet open <b>/pos/display</b> → &ldquo;Pair this tablet&rdquo; → type <b className="font-mono text-lg tracking-widest">{code}</b> (10 minutes, once).
            </p>
          ) : null}
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </FormDialog>
    </>
  );
}

/**
 * POS-CUS-03: with a customer on the bill and a paired tablet, the cashier asks the customer to choose their own
 * offers / Alpha Club on the tablet. The register only learns "saved" — never what they chose.
 */
export function AskConsentButton({ customerToken, onSessionEnd }: { customerToken: string; onSessionEnd: () => void }) {
  const [ask, setAsk] = useState<{ id: string; status: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!ask || ask.status !== "pending") return;
    const id = setTimeout(async () => {
      const r = await api<{ status: string }>(`/api/pos/display/consent?id=${encodeURIComponent(ask.id)}`);
      if (r.ok) setAsk({ id: ask.id, status: r.data.status });
      else if (r.status === 401) onSessionEnd();
    }, 2000);
    return () => clearTimeout(id);
  }, [ask, onSessionEnd]);

  const label = ask?.status === "pending" ? "Waiting for the customer…" : ask?.status === "answered" ? "Customer saved their choices" : ask?.status === "expired" ? "Not answered" : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-sm">
      {ask?.status === "pending" ? (
        <AButton variant="ghost" size="sm" onClick={() => void api("/api/pos/display/consent", "POST", { action: "cancel", id: ask.id }).then(() => setAsk({ id: ask.id, status: "cancelled" }))}>
          Cancel question
        </AButton>
      ) : (
        <AButton
          variant="ghost"
          size="sm"
          onClick={async () => {
            const r = await api<{ askId: string }>("/api/pos/display/consent", "POST", { action: "ask", customer: customerToken });
            if (!r.ok) return r.status === 401 ? onSessionEnd() : setError(r.message);
            setError(null);
            setAsk({ id: r.data.askId, status: "pending" });
          }}
        >
          <AIcon icon={Tablet01Icon} /> Ask on customer screen
        </AButton>
      )}
      {label ? (
        <span className="text-muted-foreground" role="status">
          {label}
        </span>
      ) : null}
      {error ? (
        <span className="text-destructive" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  );
}
