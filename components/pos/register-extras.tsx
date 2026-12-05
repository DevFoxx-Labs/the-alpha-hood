"use client";

import { Clock01Icon, ComputerIcon, WifiDisconnected01Icon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useState } from "react";
import { AButton, AIcon } from "@/components/admin/ui";
import { api } from "./api";
import { useT } from "./i18n";

/**
 * POS-NFR-02: a clear "connection lost" state (the register is online-only: nothing is sold or stored offline).
 * Uses the browser's online / offline events and a light server ping every 30 s while visible.
 */
export function ConnectionBanner() {
  const [offline, setOffline] = useState(false);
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

/** POS-DEV-05: opens the customer screen in a new window (drag it to the second monitor, then press F11). */
export function DisplayButton() {
  const t = useT();
  return (
    <AButton variant="ghost" size="sm" aria-label="Open the customer screen" onClick={() => window.open("/pos/display", "ah-pos-display", "popup,width=1024,height=768")}>
      <AIcon icon={ComputerIcon} /> {t("Customer screen")}
    </AButton>
  );
}
