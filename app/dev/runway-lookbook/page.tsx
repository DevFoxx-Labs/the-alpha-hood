import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RunwayLookbook } from "@/components/store/runway-lookbook";
import { DEMO_RUNWAY_LOOKS } from "@/components/store/runway-lookbook-demo";
import { devPagesEnabled } from "@/lib/dev-tools";

export const metadata: Metadata = {
  title: "Runway lookbook (demo)",
  robots: { index: false, follow: false },
};

/**
 * Dev-only demo of <RunwayLookbook>, exactly as the owner's brief (docs/runway-lookbook.md): the lookbook is the
 * whole page, looping forever. For the landing-page usage (between other sections, no loop) see ./landing.
 */
export default function RunwayLookbookDemoPage() {
  if (!devPagesEnabled()) notFound();
  return <RunwayLookbook looks={DEMO_RUNWAY_LOOKS} firstNumber={21} />;
}
