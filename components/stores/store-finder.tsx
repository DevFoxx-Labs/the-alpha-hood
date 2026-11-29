"use client";

import { Call02Icon, GpsSignal01Icon, Navigation03Icon, Search01Icon } from "@hugeicons/core-free-icons";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { directionsUrl, distanceKm, openState } from "@/lib/locations/hours";
import type { PublicStore } from "@/lib/locations/public";
import { cn } from "@/lib/utils";

/**
 * Store finder (SL-10). The list is server-rendered with the page (LCP, SEO); the map is an enhancement that loads
 * only when it is on screen (desktop) or the "Map" tab is chosen (phone).
 * - Search matches name, area, city, state and pincode; a 6-digit pincode also matches stores in the same postal
 *   sorting district (first 3 digits) — no network call.
 * - "Near me" asks the browser for location only when tapped; distances are computed here and the position is
 *   never sent anywhere or stored (SL-12, DPDP).
 * - "Open now" is evaluated in the browser after hydration (IST), so the cached page never shows stale hours.
 */
const StoresMap = dynamic(() => import("./stores-map"), { ssr: false, loading: () => <div className="h-full min-h-[320px] w-full animate-pulse bg-soft" aria-hidden="true" /> });

type Geo = { lat: number; lng: number };

/** false on the server and the hydration render; then the real values (no hydration mismatch). */
function useClient() {
  const [state, setState] = useState({ mounted: false, desktop: false });
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const apply = () => setState({ mounted: true, desktop: mq.matches });
    const id = requestAnimationFrame(apply);
    mq.addEventListener("change", apply);
    return () => {
      cancelAnimationFrame(id);
      mq.removeEventListener("change", apply);
    };
  }, []);
  return state;
}

export function StoreFinder({ stores }: { stores: PublicStore[] }) {
  const { mounted, desktop } = useClient();
  const [q, setQ] = useState("");
  const [openOnly, setOpenOnly] = useState(false);
  const [me, setMe] = useState<Geo | null>(null);
  const [locating, setLocating] = useState<"idle" | "busy" | "denied">("idle");
  const [view, setView] = useState<"list" | "map">("list");
  const [active, setActive] = useState<string | null>(null);
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    if (!mounted) return;
    const tick = () => setNow(new Date());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [mounted]);

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    const pin = /^\d{6}$/.test(term) ? term : null;
    let list = stores.filter((s) => {
      if (!term) return true;
      if (pin) return s.address.pincode === pin || s.address.pincode.slice(0, 3) === pin.slice(0, 3);
      return [s.name, s.address.line2, s.address.landmark, s.address.city, s.address.state, s.address.pincode].some((v) => v.toLowerCase().includes(term));
    });
    if (openOnly && now) list = list.filter((s) => !s.temporarilyClosed && openState(s.hours, s.specialDays, now).open);
    const withKm = list.map((s) => ({ s, km: me ? distanceKm(me, s.geo) : null }));
    if (me) withKm.sort((a, b) => a.km! - b.km!);
    return withKm;
  }, [stores, q, openOnly, now, me]);

  const nearMe = () => {
    if (!("geolocation" in navigator)) return setLocating("denied");
    setLocating("busy");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setMe({ lat: p.coords.latitude, lng: p.coords.longitude });
        setLocating("idle");
      },
      () => setLocating("denied"),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 600_000 },
    );
  };

  const mapStores = useMemo(() => shown.map(({ s }) => ({ slug: s.slug, name: s.name, geo: s.geo })), [shown]);

  return (
    <div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <label className="relative flex-1">
          <span className="sr-only">Search by pincode, area or city</span>
          <Icon icon={Search01Icon} size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-2" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value.slice(0, 60))}
            placeholder="Pincode, area or city"
            enterKeyHint="search"
            className="h-12 w-full border border-input bg-white pl-10 pr-3 text-[14px] outline-none focus-visible:border-black"
          />
        </label>
        <Button type="button" variant="outline" onClick={nearMe} loading={locating === "busy"} className="shrink-0">
          <Icon icon={GpsSignal01Icon} size={16} /> Near me
        </Button>
      </div>
      <div className="mt-3 flex min-h-6 flex-wrap items-center gap-x-5 gap-y-2 text-[13px]">
        <label className="flex items-center gap-2">
          <input type="checkbox" className="h-4 w-4 accent-black" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />
          Open now
        </label>
        {locating === "denied" ? <span className="text-ink-2">Location is off — search by pincode instead.</span> : me ? <span className="text-ink-2">Sorted by distance from you (your location stays on this device).</span> : null}
      </div>

      {/* Phone: list / map tabs. Desktop: both side by side. */}
      <div className="mt-5 grid grid-cols-2 border border-black lg:hidden" role="tablist" aria-label="Show stores as">
        {(["list", "map"] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)} className={cn("h-11 text-[12px] font-bold uppercase tracking-[0.1em]", view === v ? "bg-black text-white" : "bg-white text-black")}>
            {v === "list" ? `List (${shown.length})` : "Map"}
          </button>
        ))}
      </div>

      <div className="mt-5 grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <ul className={cn("space-y-3", view === "map" && "hidden lg:block")} aria-live="polite">
          {shown.length === 0 ? (
            <li className="border border-line p-6 text-[14px] text-ink-2">
              {stores.length === 0 ? "Our first store is coming soon. Meanwhile, everything is online with delivery across India." : "No store matches that search. Try a nearby city or clear the search."}
            </li>
          ) : null}
          {shown.map(({ s, km }) => (
            <StoreCard key={s.slug} s={s} km={km} now={now} active={active === s.slug} onFocus={() => setActive(s.slug)} />
          ))}
        </ul>
        <div className={cn("stores-map lg:sticky lg:top-24 lg:h-[560px]", view === "list" ? "hidden lg:block" : "h-[60vh] min-h-[360px]")}>
          {stores.length > 0 && mounted && (view === "map" || desktop) ? <StoresMap stores={mapStores} active={active} onSelect={setActive} className="h-full min-h-[320px]" /> : null}
        </div>
      </div>
    </div>
  );
}

function StoreCard({ s, km, now, active, onFocus }: { s: PublicStore; km: number | null; now: Date | null; active: boolean; onFocus: () => void }) {
  const state = now ? openState(s.hours, s.specialDays, now) : null;
  return (
    <li className={cn("border p-4 transition-colors", active ? "border-black" : "border-line")} onMouseEnter={onFocus}>
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-[15px] font-bold">
          <Link href={`/stores/${s.slug}`} className="hover:underline" onFocus={onFocus}>
            {s.name}
          </Link>
        </h2>
        {km !== null ? <span className="shrink-0 text-[12px] text-ink-2">{km < 10 ? km.toFixed(1) : Math.round(km)} km</span> : null}
      </div>
      <p className="mt-1 text-[13px] leading-[1.5] text-ink-2">
        {[s.address.line1, s.address.line2, s.address.city].filter(Boolean).join(", ")} {s.address.pincode}
      </p>
      {/* Fixed height: the open state appears after hydration without moving anything (CLS). */}
      <p className="mt-1 h-5 text-[13px]">
        {s.temporarilyClosed ? (
          <span className="font-semibold">Temporarily closed{s.reopensOn ? ` · reopens ${s.reopensOn.split("-").reverse().join("/")}` : ""}</span>
        ) : state ? (
          <span className={state.open ? "font-semibold text-green" : "text-ink-2"}>{state.label}</span>
        ) : null}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button asChild size="sm" variant="primary">
          <a href={directionsUrl(s.geo)} target="_blank" rel="noopener noreferrer">
            <Icon icon={Navigation03Icon} size={14} /> Directions
          </a>
        </Button>
        {s.phone ? (
          <Button asChild size="sm" variant="outline">
            <a href={`tel:${s.phone}`} aria-label={`Call ${s.name}`}>
              <Icon icon={Call02Icon} size={14} /> Call
            </a>
          </Button>
        ) : null}
        <Button asChild size="sm" variant="ghost">
          <Link href={`/stores/${s.slug}`}>Store details</Link>
        </Button>
      </div>
    </li>
  );
}
