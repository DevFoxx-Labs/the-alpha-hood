import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RunwayLookbook } from "@/components/store/runway-lookbook";
import { DEMO_RUNWAY_LOOKS } from "@/components/store/runway-lookbook-demo";
import { devPagesEnabled } from "@/lib/dev-tools";

export const metadata: Metadata = {
  title: "Runway lookbook — landing usage (demo)",
  robots: { index: false, follow: false },
};

/**
 * Dev-only: <RunwayLookbook> as it would sit on the landing page — between other sections, `loop={false}` so the
 * page scrolls on past it, and without its own header (the store header is the page's header).
 */
export default function RunwayLookbookLandingDemoPage() {
  if (!devPagesEnabled()) notFound();
  return (
    <main>
      <section className="grid min-h-[70svh] place-items-center bg-soft px-6 text-center">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-ink-2">Section above</p>
          <h1 className="mt-3 font-display text-[48px] uppercase leading-[0.9] lg:text-[96px]">Scroll down</h1>
        </div>
      </section>
      <RunwayLookbook looks={DEMO_RUNWAY_LOOKS} loop={false} header={false} title="The Alpha Hood — Lookbook" />
      <section className="on-dark grid min-h-[70svh] place-items-center bg-black px-6 text-center text-white">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-volt">Section below</p>
          <h2 className="mt-3 font-display text-[48px] uppercase leading-[0.9] lg:text-[96px]">The page goes on</h2>
        </div>
      </section>
    </main>
  );
}
