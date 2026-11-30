"use client";

import { Camera01Icon, Cancel01Icon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { AButton, AIcon, AInput } from "../ui";
import { useBarcodeScanner } from "./use-barcode-scanner";

/**
 * CODE-40 ScanBox: one input for every scan screen. A USB scanner works anywhere on the page (the hook); typing a
 * code + Enter works in the box; the camera button uses the browser's BarcodeDetector where it exists (Chrome on
 * Android). The camera is asked for only on tap, frames stay on the device and are never uploaded. No decoder
 * library is loaded (a ZXing fallback for iPhones needs the owner's OK — BARCODES.md §12 Q8).
 */
type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };
type DetectorCtor = new (opts: { formats: string[] }) => Detector;

export function ScanBox({ onScan, last, disabled }: { onScan: (code: string) => void; last?: { ok: boolean; text: string } | null; disabled?: boolean }) {
  const [value, setValue] = useState("");
  const [camera, setCamera] = useState<"off" | "on" | "unsupported">("off");
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const handle = useCallback(
    (code: string) => {
      const c = code.trim();
      if (c) onScan(c);
    },
    [onScan],
  );
  useBarcodeScanner(handle, !disabled);

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setCamera((c) => (c === "unsupported" ? c : "off"));
  }, []);
  useEffect(() => stop, [stop]);

  const start = async () => {
    const Ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
    if (!Ctor || !navigator.mediaDevices?.getUserMedia) return setCamera("unsupported");
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      setCamera("on");
      const v = video.current!;
      v.srcObject = stream.current;
      await v.play();
      const detector = new Ctor({ formats: ["code_128", "ean_13", "qr_code"] });
      let lastCode = "";
      let lastAt = 0;
      const tick = async () => {
        if (!stream.current) return;
        try {
          const found = await detector.detect(v);
          const code = found[0]?.rawValue;
          // The same code seen again within 1.5 s is the same piece still in front of the camera.
          if (code && (code !== lastCode || performance.now() - lastAt > 1_500)) {
            lastCode = code;
            lastAt = performance.now();
            handle(code);
          }
        } catch {
          // a frame that can't be read
        }
        requestAnimationFrame(() => void tick());
      };
      void tick();
    } catch {
      stop();
      setCamera("unsupported");
    }
  };

  return (
    <div className="space-y-2">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          handle(value);
          setValue("");
        }}
      >
        <AInput data-scan-input aria-label="Scan or type a code" placeholder="Scan with the scanner, or type a code + Enter" value={value} onChange={(e) => setValue(e.target.value.slice(0, 128))} disabled={disabled} autoComplete="off" autoCapitalize="characters" spellCheck={false} className="h-11 font-mono" />
        {camera === "on" ? (
          <AButton type="button" variant="outline" className="h-11" onClick={stop} aria-label="Stop the camera">
            <AIcon icon={Cancel01Icon} />
          </AButton>
        ) : (
          <AButton type="button" variant="outline" className="h-11" onClick={() => void start()} disabled={disabled} aria-label="Scan with the camera">
            <AIcon icon={Camera01Icon} />
          </AButton>
        )}
      </form>
      {camera === "on" ? <video ref={video} className="aspect-video w-full max-w-sm rounded-md bg-black object-cover" muted playsInline aria-label="Camera preview" /> : <video ref={video} className="hidden" muted playsInline />}
      {camera === "unsupported" ? <p className="text-xs text-muted-foreground">This browser can&apos;t read barcodes from the camera — use a USB scanner or type the code.</p> : null}
      <p className={cn("min-h-5 text-sm", last ? (last.ok ? "text-emerald-700 dark:text-emerald-400" : "font-semibold text-red-600 dark:text-red-400") : "text-muted-foreground")} role="status" aria-live="polite">
        {last?.text ?? "Ready to scan."}
      </p>
    </div>
  );
}

/** Calls the one resolver on the server for live feedback (the final check is always on the server too). */
export async function resolveScan(code: string): Promise<{ kind: string; productId?: string; size?: string; title?: string }> {
  const res = await fetch(`/api/admin/codes/resolve?code=${encodeURIComponent(code.slice(0, 128))}`, { cache: "no-store" });
  if (!res.ok) return { kind: "error" };
  const data = (await res.json()) as { result: { kind: string; productId?: string; size?: string }; product?: { title: string } | null };
  return { ...data.result, title: data.product?.title };
}
