"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import mark from "@/lib/brand/loader-mark.json";
import { AlphaLoader } from "./alpha-loader";

const SHOW_AFTER_MS = 300; // fast navigations never flash the loader
const GIVE_UP_MS = 12_000; // a navigation that never lands (offline, cancelled) must not leave it on screen

/** Should a click on this anchor start an in-app page navigation? (exported for tests) */
export function isPageNavigation(a: { href: string; target?: string; hasDownload?: boolean }, current: string, origin: string): boolean {
  if (a.hasDownload || (a.target && a.target !== "_self")) return false;
  let next: URL;
  try {
    next = new URL(a.href, current);
  } catch {
    return false;
  }
  if (next.origin !== origin || !/^https?:$/.test(next.protocol)) return false;
  const now = new URL(current);
  return next.pathname !== now.pathname || next.search !== now.search; // a hash-only jump is not a page load
}

/**
 * Page loading (storefront + checkout): when a link click or back/forward takes more than 300 ms, the brand loader
 * (wolf with blinking, glowing eyes) floats in the middle of the screen until the new URL lands. It is fixed, does not
 * block clicks and is not in the server HTML, so it never affects LCP or CLS. Pages keep their own skeletons; this only
 * covers the gap between the click and the next page's first paint.
 */
export function NavigationLoader() {
  const pathname = usePathname();
  const search = useSearchParams();
  const here = `${pathname}?${search.toString()}`;
  // The URL the navigation started from; the loader shows only while we are still on it.
  const [from, setFrom] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const timers = useRef<number[]>([]);
  const hereRef = useRef(here);
  useEffect(() => {
    hereRef.current = here;
  }, [here]);

  useEffect(() => {
    const clear = () => {
      timers.current.forEach((t) => window.clearTimeout(t));
      timers.current = [];
    };
    const start = () => {
      clear();
      setVisible(false);
      setFrom(hereRef.current);
      timers.current.push(
        window.setTimeout(() => setVisible(true), SHOW_AFTER_MS),
        window.setTimeout(() => setFrom(null), GIVE_UP_MS),
      );
    };
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!(a instanceof HTMLAnchorElement)) return;
      if (isPageNavigation({ href: a.href, target: a.target, hasDownload: a.hasAttribute("download") }, location.href, location.origin)) start();
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", start);
    // Warm the cache once the page is idle, so the first loader paints the wolf at once.
    const warm = window.setTimeout(() => {
      new Image().src = mark.body.src;
    }, 4000);
    return () => {
      clear();
      window.clearTimeout(warm);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", start);
    };
  }, []);

  // The new page landed: reset during render (no effect), so a later return to the old URL can't revive the loader.
  if (from !== null && from !== here) {
    setFrom(null);
    setVisible(false);
  }
  if (!visible || from === null || from !== here) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[60] grid place-items-center">
      <div className="border border-line bg-white/95 px-6 py-5 shadow-[0_8px_30px_rgba(0,0,0,0.12)]">
        <AlphaLoader size={64} label="Loading page" showLabel delay={false} />
      </div>
    </div>
  );
}
