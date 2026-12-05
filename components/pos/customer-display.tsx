"use client";

import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { formatINR } from "@/lib/format";

/**
 * POS-DEV-05 customer-facing display: a second window of the register (second monitor), fed by the register through a
 * same-origin BroadcastChannel — no server, no sign-in, no customer data beyond what the customer sees at the counter
 * (items, prices, total, savings, the UPI QR, and the masked number they gave). Read-only: nothing here can change the
 * bill. When the register closes, the screen goes back to the welcome message.
 */
export const DISPLAY_CHANNEL = "ah-pos-display";

export type DisplayState =
  | { kind: "idle" }
  | { kind: "bag"; lines: { title: string; size: string; qty: number; net: number; mrp: number }[]; total: number; savings: number; customer: string | null }
  | { kind: "upi"; amount: number; qr: string; expiresAt: string }
  | { kind: "done"; number: string; total: number; savings: number; change: number };

/** Register side: send the current state to the display window (no-op where BroadcastChannel isn't available). */
export function publishDisplay(state: DisplayState) {
  if (typeof BroadcastChannel === "undefined") return;
  const ch = new BroadcastChannel(DISPLAY_CHANNEL);
  ch.postMessage(state);
  ch.close();
}

/** Display side (`/pos/display`). */
export function CustomerDisplay() {
  const [state, setState] = useState<DisplayState>({ kind: "idle" });
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(DISPLAY_CHANNEL);
    ch.onmessage = (e: MessageEvent<DisplayState>) => {
      const s = e.data;
      if (s && typeof s === "object" && ["idle", "bag", "upi", "done"].includes((s as { kind?: string }).kind ?? "")) setState(s);
    };
    return () => ch.close();
  }, []);

  return (
    <div className="flex min-h-dvh flex-col bg-black text-white">
      <header className="px-8 py-6 font-display text-3xl tracking-wide">THE ALPHA HOOD</header>
      <main className="flex flex-1 items-center justify-center p-8">
        {state.kind === "idle" ? (
          <p className="text-center text-2xl text-white/80">Welcome · स्वागत है</p>
        ) : state.kind === "bag" ? (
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
        ) : state.kind === "upi" ? (
          <div className="flex flex-col items-center gap-4">
            <p className="text-2xl">Scan to pay · स्कैन करके भुगतान करें</p>
            <div className="bg-white p-4">
              <QRCodeSVG value={state.qr} size={320} level="M" marginSize={2} title={`UPI QR for ${formatINR(state.amount)}`} />
            </div>
            <p className="text-4xl font-bold tabular-nums">{formatINR(state.amount)}</p>
          </div>
        ) : (
          <div className="space-y-3 text-center">
            <p className="text-3xl">Thank you · धन्यवाद</p>
            <p className="text-xl text-white/80">
              Bill {state.number} · {formatINR(state.total)}
            </p>
            {state.change > 0 ? <p className="text-2xl">Change · बाकी {formatINR(state.change)}</p> : null}
            {state.savings > 0 ? <p className="text-xl text-volt">You saved {formatINR(state.savings)}</p> : null}
          </div>
        )}
      </main>
    </div>
  );
}
