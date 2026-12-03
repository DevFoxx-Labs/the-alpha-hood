import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { DynamicMarker } from "@/components/store/dynamic-marker";
import { Holding } from "@/components/store/holding";
import { ProductCard } from "@/components/store/product-card";
import { ProductGrid } from "@/components/home/product-grid";
import { getLookPage, lookParams, storefrontAvailable } from "@/lib/storefront";

export const generateStaticParams = lookParams;

type LookProps = { params: Promise<{ n: string }> };

/** `n` must be the plain look number (1–999); anything else is a 404. */
const lookNumber = (n: string) => (/^\d{1,3}$/.test(n) ? Number(n) : NaN);

export async function generateMetadata({ params }: LookProps): Promise<Metadata> {
  const { n } = await params;
  const data = await getLookPage(lookNumber(n));
  if (!data) return {};
  const { block, look } = data;
  const title = `Look ${look.number}${look.name ? ` — ${look.name}` : ""} · ${block.title}`;
  const description = (look.story ?? `${look.pieces.map((p) => p.name.split(" — ")[0]).join(", ") || look.alt}.`).slice(0, 160);
  return { title, description, alternates: { canonical: `/look/${look.number}` }, openGraph: { title, description, type: "website", url: `/look/${look.number}` } };
}

/**
 * LB-D1 share page for one runway look: what a shared link opens (and what WhatsApp / Instagram preview, via the
 * per-look Open Graph image next to this file). The look, its name, styling note, model line and pieces as product
 * cards; "See it on the runway" opens the homepage at this look. Only looks live on the homepage right now exist here.
 */
export default function LookPage({ params }: LookProps) {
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
      <Suspense fallback={<div className="mx-auto h-[70svh] max-w-[1440px] animate-pulse bg-soft" aria-busy="true" />}>
        <LookContent params={params} />
      </Suspense>
    </>
  );
}

async function LookContent({ params }: LookProps) {
  const { n } = await params;
  const data = await getLookPage(lookNumber(n));
  if (!data) notFound();
  const { block, look } = data;
  return (
    <div className="mx-auto max-w-[1440px] px-4 py-8 lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12 lg:px-10 lg:py-14">
      <div className="relative mx-auto aspect-[5/9] w-full max-w-[420px] bg-soft">
        <Image src={look.src} alt={look.alt} fill priority sizes="(max-width: 1024px) 90vw, 420px" className="object-contain object-bottom" />
      </div>
      <div className="mt-8 lg:mt-0">
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-ink-2">{block.title}</p>
        <h1 className="mt-2 font-display text-[44px] uppercase leading-[0.92] lg:text-[72px]">
          Look {look.number}
          {look.name ? <span className="block text-[0.6em]">{look.name}</span> : null}
        </h1>
        {look.story ? <p className="mt-4 max-w-prose text-[14px] leading-relaxed text-ink-2">{look.story}</p> : null}
        {look.model ? <p className="mt-2 text-[12px] text-ink-2">{look.model}</p> : null}
        <Link href={`/?look=${look.number}#${block.id}`} className="mt-6 inline-block border-b border-black pb-0.5 text-[12px] font-bold uppercase tracking-[0.12em]">
          See it on the runway
        </Link>
        {look.pieces.length ? (
          <>
            <h2 className="mt-10 text-[12px] font-bold uppercase tracking-[0.12em]">In this look · {look.pieces.length}</h2>
            <ProductGrid className="mt-4">
              {look.pieces.map((p, i) => (
                <ProductCard key={p.id} product={p.product} listName={`Look ${look.number}`} index={i} />
              ))}
            </ProductGrid>
          </>
        ) : null}
      </div>
    </div>
  );
}
