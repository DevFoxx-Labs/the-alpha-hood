"use client";

import "leaflet/dist/leaflet.css";
import type * as L from "leaflet";
import { useEffect, useRef, useState } from "react";

/**
 * Store locator map (SL-10/11, Leaflet). Loaded only when it is shown (dynamic import from store-finder.tsx /
 * the store page), so the list renders first and carries no map code. Tiles: GET /api/geo/tiles (OpenStreetMap,
 * or MapTiler once its key is saved in Admin → Settings → Maps). The customer's own position is never drawn or sent.
 */
export interface MapStore {
  slug: string;
  name: string;
  geo: { lat: number; lng: number };
}

const INDIA_CENTRE: [number, number] = [22.5, 79];
const pinHtml = (active: boolean) => `<span class="ah-pin${active ? " ah-pin--active" : ""}" aria-hidden="true"></span>`;

export default function StoresMap({ stores, active, onSelect, className }: { stores: MapStore[]; active: string | null; onSelect?: (slug: string) => void; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const lib = useRef<typeof L | null>(null);
  const markers = useRef(new Map<string, L.Marker>());
  const selectRef = useRef(onSelect);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    selectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [leaflet, tiles] = await Promise.all([import("leaflet"), fetch("/api/geo/tiles").then((r) => r.json() as Promise<{ url: string; attribution: string; maxZoom: number }>)]);
        if (cancelled || !box.current || map.current) return;
        lib.current = leaflet;
        const m = leaflet.map(box.current, { center: INDIA_CENTRE, zoom: 4, zoomControl: true, attributionControl: true, scrollWheelZoom: false });
        leaflet.tileLayer(tiles.url, { attribution: tiles.attribution, maxZoom: tiles.maxZoom }).addTo(m);
        map.current = m;
        setReady(true);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    const own = markers.current;
    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
      own.clear();
    };
  }, []);

  // Markers follow the (filtered) store list; the view fits them.
  useEffect(() => {
    const m = map.current;
    const leaflet = lib.current;
    if (!ready || !m || !leaflet) return;
    for (const mk of markers.current.values()) mk.remove();
    markers.current.clear();
    for (const s of stores) {
      const mk = leaflet
        .marker([s.geo.lat, s.geo.lng], { title: s.name, keyboard: true, alt: s.name, icon: leaflet.divIcon({ className: "ah-pin-wrap", html: pinHtml(s.slug === active), iconSize: [28, 36], iconAnchor: [14, 34] }) })
        .addTo(m);
      mk.on("click", () => selectRef.current?.(s.slug));
      markers.current.set(s.slug, mk);
    }
    if (stores.length === 1) m.setView([stores[0].geo.lat, stores[0].geo.lng], 15);
    else if (stores.length > 1) m.fitBounds(leaflet.latLngBounds(stores.map((s) => [s.geo.lat, s.geo.lng] as [number, number])), { padding: [40, 40], maxZoom: 14 });
    // `active` is applied by the effect below without refitting the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stores, ready]);

  useEffect(() => {
    const leaflet = lib.current;
    if (!ready || !leaflet) return;
    for (const [slug, mk] of markers.current) mk.setIcon(leaflet.divIcon({ className: "ah-pin-wrap", html: pinHtml(slug === active), iconSize: [28, 36], iconAnchor: [14, 34] }));
    const hit = active ? markers.current.get(active) : null;
    if (hit && map.current) map.current.panTo(hit.getLatLng());
  }, [active, ready]);

  if (failed) return <div className={`flex items-center justify-center border border-line bg-soft p-6 text-center text-[13px] text-ink-2 ${className ?? ""}`}>The map couldn&apos;t load. The store list has every address and a Directions link.</div>;
  return <div ref={box} className={`relative z-0 w-full border border-line bg-soft ${className ?? ""}`} role="region" aria-label="Map of our stores" />;
}
