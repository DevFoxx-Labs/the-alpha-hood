"use client";

import { Call02Icon, Navigation03Icon, WhatsappIcon } from "@hugeicons/core-free-icons";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { directionsUrl, formatTime, istNow, openState } from "@/lib/locations/hours";
import type { PublicStore } from "@/lib/locations/public";
import { DAY_LABEL } from "@/lib/locations/types";
import { cn } from "@/lib/utils";

const StoresMap = dynamic(() => import("./stores-map"), { ssr: false, loading: () => <div className="h-full w-full animate-pulse bg-soft" aria-hidden="true" /> });

/** SL-11: the live parts of a store page — open now, today's row, contact buttons and the map (loaded when in view). */
export function StoreLive({ store }: { store: PublicStore }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const first = setTimeout(() => setNow(new Date()), 0);
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, []);
  const state = now ? openState(store.hours, store.specialDays, now) : null;
  const today = now ? istNow(now).weekday : -1;
  const wa = store.whatsapp ? `https://wa.me/${store.whatsapp.replace(/^\+/, "")}` : null;
  return (
    <>
      <p className="h-6 text-[15px]">
        {store.temporarilyClosed ? (
          <span className="font-semibold">Temporarily closed{store.reopensOn ? ` · reopens ${store.reopensOn.split("-").reverse().join("/")}` : ""}</span>
        ) : state ? (
          <span className={state.open ? "font-semibold text-green" : "text-ink-2"}>{state.label}</span>
        ) : null}
      </p>
      <div className="mt-5 flex flex-wrap gap-2">
        <Button asChild>
          <a href={directionsUrl(store.geo)} target="_blank" rel="noopener noreferrer">
            <Icon icon={Navigation03Icon} size={16} /> Directions
          </a>
        </Button>
        {store.phone ? (
          <Button asChild variant="outline">
            <a href={`tel:${store.phone}`}>
              <Icon icon={Call02Icon} size={16} /> Call
            </a>
          </Button>
        ) : null}
        {wa ? (
          <Button asChild variant="outline">
            <a href={wa} target="_blank" rel="noopener noreferrer">
              <Icon icon={WhatsappIcon} size={16} /> WhatsApp
            </a>
          </Button>
        ) : null}
      </div>
      <h2 className="mt-10 text-[12px] font-bold uppercase tracking-[0.1em]">Opening hours</h2>
      <table className="mt-3 w-full max-w-[420px] text-[14px]">
        <tbody>
          {DAY_LABEL.map((d, i) => {
            const h = store.hours[i];
            return (
              <tr key={d} className={cn("border-b border-line-2", i === today && "font-semibold")}>
                <th scope="row" className="py-2 text-left font-normal">
                  {d}
                  {i === today ? <span className="sr-only"> (today)</span> : null}
                </th>
                <td className="py-2 text-right">{h ? `${formatTime(h.open)} – ${formatTime(h.close)}` : "Closed"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {store.specialDays.length ? (
        <ul className="mt-4 space-y-1 text-[13px] text-ink-2">
          {store.specialDays.slice(0, 6).map((s) => (
            <li key={`${s.from}-${s.to}`}>
              {s.from === s.to ? s.from.split("-").reverse().join("/") : `${s.from.split("-").reverse().join("/")} – ${s.to.split("-").reverse().join("/")}`}: {s.closed || !s.hours ? "Closed" : `${formatTime(s.hours.open)} – ${formatTime(s.hours.close)}`}
              {s.note ? ` (${s.note})` : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** The map box keeps its size from the first paint (CLS 0); Leaflet loads only when it scrolls into view. */
export function StoreMapInView({ store }: { store: PublicStore }) {
  const box = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => {
      if (e.some((x) => x.isIntersecting)) {
        setShow(true);
        io.disconnect();
      }
    }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={box} className="stores-map h-[320px] w-full lg:h-[420px]">
      {show ? <StoresMap stores={[{ slug: store.slug, name: store.name, geo: store.geo }]} active={store.slug} className="h-full" /> : <div className="h-full w-full bg-soft" aria-hidden="true" />}
    </div>
  );
}
