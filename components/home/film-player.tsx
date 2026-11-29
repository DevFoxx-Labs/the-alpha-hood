"use client";

import { PauseIcon, PlayIcon, VolumeHighIcon, VolumeOffIcon } from "@hugeicons/core-free-icons";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";

/** One version of the film. `media` = when it is used; the first match wins, the last one (no `media`) is the fallback. */
export interface FilmSource {
  media?: string;
  webm: string;
  mp4: string;
}

/**
 * Muted looping film over a server-rendered poster. Nothing is downloaded until it should play.
 * `audio`: the film has a soundtrack — it still starts muted (browsers only autoplay muted), and a "Sound on" button
 * unmutes it (and starts it, if it was held for reduced motion / Data-Saver). Off screen it pauses as before.
 */
export function FilmPlayer({ sources, audio = false }: { sources: FilmSource[]; audio?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [inView, setInView] = useState(false);
  /** Visitor's choice. Starts paused for reduced motion and Data-Saver (they can still press play). */
  const [paused, setPaused] = useState(true);
  const [src, setSrc] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [shown, setShown] = useState(false);
  const [muted, setMuted] = useState(true);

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

  // First play: pick one file (shape by screen — the same media queries as the poster, WebM where supported). Setting
  // `src` starts the download.
  useEffect(() => {
    if (!want || src) return;
    const v = ref.current;
    if (!v || sources.length === 0) return;
    const set = sources.find((s) => !s.media || matchMedia(s.media).matches) ?? sources[sources.length - 1];
    setSrc(v.canPlayType('video/webm; codecs="vp9"') ? set.webm : set.mp4);
  }, [want, src, sources]);

  useEffect(() => {
    const v = ref.current;
    if (!v || !src) return;
    if (want) {
      v.play().catch(() => {
        // Unmuted play refused (no user gesture any more): fall back to muted, then to paused.
        if (!v.muted) {
          v.muted = true;
          setMuted(true);
          v.play().catch(() => setPaused(true));
        } else setPaused(true);
      });
    } else v.pause();
  }, [want, src]);

  /** Tap = user gesture, so the browser allows sound. The DOM property is set directly (React's `muted` is initial only). */
  function toggleSound() {
    const v = ref.current;
    if (!v) return;
    const next = !muted;
    v.muted = next;
    setMuted(next);
    if (!next) {
      setPaused(false);
      if (src && inView) v.play().catch(() => undefined);
    }
  }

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
      <div className="absolute bottom-3 right-3 z-[1] flex gap-2 lg:bottom-5 lg:right-5">
        {audio ? (
          <button
            type="button"
            onClick={toggleSound}
            aria-pressed={!muted}
            aria-label={muted ? "Turn sound on" : "Turn sound off"}
            className={`${control} ${muted ? "" : "border-volt text-volt"}`}
          >
            <Icon icon={muted ? VolumeOffIcon : VolumeHighIcon} size={18} />
          </button>
        ) : null}
        <button type="button" onClick={() => setPaused(playing)} aria-label={playing ? "Pause film" : "Play film"} className={control}>
          <Icon icon={playing ? PauseIcon : PlayIcon} size={18} />
        </button>
      </div>
    </>
  );
}

const control =
  "grid size-11 place-items-center border border-white/30 bg-black/60 text-white backdrop-blur-sm transition-colors hover:border-volt hover:text-volt focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-volt";
