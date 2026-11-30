"use client";

import { useEffect, useRef } from "react";

/**
 * CODE-40: USB / Bluetooth scanners in HID (keyboard) mode "type" a code very fast and end with Enter. Keys < 30 ms
 * apart ending in Enter = one scan. Listens on the whole page while `enabled`, but ignores keys typed into other
 * inputs / textareas (except the scan box itself, marked `data-scan-input`), so it never steals normal typing.
 * Shared with the POS (POS-NFR-05).
 */
const GAP_MS = 30;
const MIN_LEN = 3;

export function useBarcodeScanner(onScan: (code: string) => void, enabled = true) {
  const cb = useRef(onScan);
  useEffect(() => {
    cb.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled) return;
    let buf = "";
    let last = 0;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable) && !t.hasAttribute("data-scan-input");
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      const now = performance.now();
      if (now - last > GAP_MS * 4) buf = ""; // a slow key = a person typing: start over
      last = now;
      if (e.key === "Enter") {
        if (buf.length >= MIN_LEN) {
          e.preventDefault();
          const code = buf;
          buf = "";
          cb.current(code);
        }
        buf = "";
        return;
      }
      if (e.key.length === 1) buf = (buf + e.key).slice(-128);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled]);
}

/** Short OK / error tones + a vibration on phones (no audio files). */
export function scanFeedback(ok: boolean) {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AC) {
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = ok ? 1_320 : 220;
      gain.gain.value = 0.08;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + (ok ? 0.08 : 0.3));
      osc.onended = () => void ctx.close();
    }
    navigator.vibrate?.(ok ? 30 : [60, 40, 60]);
  } catch {
    // feedback is a nicety; never break scanning
  }
}
