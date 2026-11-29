import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { getImageProps } from "next/image";
import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import { getFilm } from "@/lib/brand/films";
import type { HomeBlock } from "@/lib/cms/types";
import { FilmPlayer } from "./film-player";

type FilmBlock = Extract<HomeBlock, { type: "brand_film" }>;

/**
 * Brand film band (web-performance §6b "video"): the server renders only the poster still (lazy, sized → no layout
 * shift, never the LCP). <FilmPlayer> fetches the film after `load`, while the band is on screen, and not for reduced
 * motion or Data-Saver unless the visitor presses play. 16:9 from 768 px, a 4:5 centre crop on phones.
 */
export function BrandFilm({ block }: { block: FilmBlock }) {
  const film = getFilm(block.film);
  if (!film) return null;
  const wide = film["16x9"];
  const tall = film["4x5"];
  const common = { alt: "", sizes: "100vw", loading: "lazy" as const };
  const { props: wideImg } = getImageProps({ ...common, src: wide.poster.src, width: 1920, height: 1080 });
  const { props: tallImg } = getImageProps({ ...common, src: tall.poster.src, width: 864, height: 1080 });

  return (
    <section aria-label={block.label} className="bg-black text-white">
      <div className="relative mx-auto aspect-[4/5] w-full max-w-[1920px] overflow-hidden md:aspect-video md:max-h-[85svh]">
        <picture>
          <source media="(min-width: 768px)" srcSet={wideImg.srcSet} sizes={wideImg.sizes} />
          {/* Decorative still (alt=""); the section carries the label. */}
          <img {...tallImg} alt="" className="absolute inset-0 size-full object-cover" />
        </picture>
        <FilmPlayer
          wide={{ webm: wide.webm.src, mp4: wide.mp4.src }}
          tall={{ webm: tall.webm.src, mp4: tall.mp4.src }}
        />
      </div>
      {block.eyebrow || block.cta ? (
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-5 lg:px-10 lg:py-6">
          {block.eyebrow ? <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/70">{block.eyebrow}</p> : <span />}
          {block.cta ? (
            <Link
              href={block.cta.href}
              prefetch={false}
              className="inline-flex min-h-11 items-center gap-2 border border-volt px-5 text-xs font-semibold uppercase tracking-[0.08em] text-volt transition-colors hover:bg-volt hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-volt"
            >
              {block.cta.label}
              <Icon icon={ArrowRight01Icon} size={16} />
            </Link>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
