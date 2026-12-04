import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { RunwayLookbookBand } from "@/components/home/runway-lookbook-band";
import { DynamicMarker } from "@/components/store/dynamic-marker";
import { Holding } from "@/components/store/holding";
import { getLookbookPage, lookbookParams, storefrontAvailable } from "@/lib/storefront";

export const generateStaticParams = lookbookParams;

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const data = await getLookbookPage(slug);
  if (!data) return {};
  const title = `${data.block.title} · Lookbook`;
  const description = (data.block.blurb || `${data.looks.length} looks from The Alpha Hood.`).slice(0, 160);
  return { title, description, alternates: { canonical: `/lookbook/${slug}` }, openGraph: { title, description, type: "website", url: `/lookbook/${slug}` } };
}

/**
 * LB-D3 a library lookbook as its own page: the runway (same section as the homepage, with rail, pieces, add the
 * look, save, share and the discount when published) and a way back to the list. Archived lookbooks stay readable,
 * marked as archive, without a discount. `?look=N` opens at that look.
 */
export default function LookbookPage({ params }: Props) {
  if (!storefrontAvailable()) {
    return (
      <>
        <DynamicMarker />
        <Holding />
      </>
    );
  }
  return (
    <>
      <DynamicMarker />
      <Suspense fallback={<div className="h-[80svh] animate-pulse bg-soft" aria-busy="true" />}>
        <Content params={params} />
      </Suspense>
    </>
  );
}

async function Content({ params }: Props) {
  const { slug } = await params;
  const data = await getLookbookPage(slug);
  if (!data) notFound();
  return (
    <>
      <h1 className="sr-only">{data.block.title}</h1>
      {data.archived ? <p className="bg-soft px-4 py-2 text-center text-[12px] font-semibold uppercase tracking-[0.1em]">From the archive · pieces may be sold out</p> : null}
      <RunwayLookbookBand block={data.block} looks={data.looks} layout={`lb-${slug}`} />
      <div className="mx-auto max-w-[1440px] px-4 py-8 lg:px-10">
        <Link href="/lookbook" className="border-b border-black pb-0.5 text-[12px] font-bold uppercase tracking-[0.12em]">
          All lookbooks
        </Link>
      </div>
    </>
  );
}
