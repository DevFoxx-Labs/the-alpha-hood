"use client";

import { PauseIcon, PlayIcon } from "@hugeicons/core-free-icons";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";

interface Sources {
  webm: string;
  mp4: string;
}

/** Muted looping film over a server-rendered poster. Nothing is downloaded until it should play. */
export function FilmPlayer({ wide, tall }: { wide: Sources; tall: Sources }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [inView, setInView] = useState(false);
  /** Visitor's choice. Starts paused for reduced motion and Data-Saver (they can still press play). */
  const [paused, setPaused] = useState(true);
  const [src, setSrc] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [shown, setShown] = useState(false);

  // Wait for the page's own `load`, then watch the band.
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const calm =
      matchMedia("(prefers-reduced-motion: reduce)").matches ||
      (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    setPaused(calm);
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.35 });
    const start = () => {
      setLoaded(true);
      io.observe(v);
    };
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
    return () => {
      window.removeEventListener("load", start);
      io.disconnect();
    };
  }, []);

  const want = loaded && inView && !paused;

  // First play: pick one file (shape by screen, WebM where supported). Setting `src` starts the download.
  useEffect(() => {
    if (!want || src) return;
    const v = ref.current;
    if (!v) return;
    const set = matchMedia("(min-width: 768px)").matches ? wide : tall;
    setSrc(v.canPlayType('video/webm; codecs="vp9"') ? set.webm : set.mp4);
  }, [want, src, wide, tall]);

  useEffect(() => {
    const v = ref.current;
    if (!v || !src) return;
    if (want) v.play().catch(() => setPaused(true));
    else v.pause();
  }, [want, src]);

  return (
    <>
      <video
        ref={ref}
        src={src ?? undefined}
        muted
        loop
        playsInline
        preload="none"
        disablePictureInPicture
        aria-hidden="true"
        tabIndex={-1}
        onPlaying={() => {
          setPlaying(true);
          setShown(true);
        }}
        onPause={() => setPlaying(false)}
        className={`absolute inset-0 size-full object-cover transition-opacity duration-500 ${shown ? "opacity-100" : "opacity-0"}`}
      />
      <button
        type="button"
        onClick={() => setPaused(playing)}
        aria-label={playing ? "Pause film" : "Play film"}
        className="absolute bottom-3 right-3 z-[1] grid size-11 place-items-center border border-white/30 bg-black/60 text-white backdrop-blur-sm transition-colors hover:border-volt hover:text-volt focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-volt lg:bottom-5 lg:right-5"
      >
        <Icon icon={playing ? PauseIcon : PlayIcon} size={18} />
      </button>
    </>
  );
}
