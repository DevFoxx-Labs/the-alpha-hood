import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { StoreLive, StoreMapInView } from "@/components/stores/store-detail";
import { DynamicMarker } from "@/components/store/dynamic-marker";
import { STORE_CONFIG } from "@/lib/config/store";
import { getPublicStore, getPublicStores, storeJsonLd } from "@/lib/locations/public";
import { AMENITY_LABEL } from "@/lib/locations/types";
import { breadcrumbJsonLd, toJsonLd } from "@/lib/seo/json-ld";
import { siteUrl } from "@/lib/seo/site";

export async function generateStaticParams(): Promise<{ slug: string }[]> {
  const stores = await getPublicStores();
  return stores.length ? stores.map((s) => ({ slug: s.slug })) : [{ slug: "placeholder" }];
}

export async function generateMetadata({ params }: PageProps<"/stores/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const s = await getPublicStore(slug);
  if (!s) return {};
  const title = `${STORE_CONFIG.name} ${s.name}, ${s.address.city}`;
  return {
    title,
    description: `${STORE_CONFIG.name} store at ${[s.address.line1, s.address.line2, s.address.city].filter(Boolean).join(", ")} — opening hours, phone and directions.`.slice(0, 160),
    alternates: { canonical: `/stores/${s.slug}` },
    openGraph: { title, type: "website", url: `/stores/${s.slug}` },
  };
}

/** SL-11 store page: address, hours, contact, map, amenities + ClothingStore JSON-LD. */
export default function StorePage({ params }: PageProps<"/stores/[slug]">) {
  return (
    <>
      <DynamicMarker />
      <Suspense fallback={<div className="mx-auto h-[720px] max-w-[1440px] px-4 py-10 lg:px-10" aria-busy="true" />}>
        <StoreContent params={params} />
      </Suspense>
    </>
  );
}

async function StoreContent({ params }: Pick<PageProps<"/stores/[slug]">, "params">) {
  const { slug } = await params;
  const s = await getPublicStore(slug);
  if (!s) notFound();
  const url = siteUrl(`/stores/${s.slug}`);
  const crumbs = [
    { name: "Home", url: siteUrl("/") },
    { name: "Stores", url: siteUrl("/stores") },
    { name: s.name, url },
  ];
  return (
    <div className="mx-auto max-w-[1440px] px-4 py-10 lg:px-10 lg:py-14">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: toJsonLd([storeJsonLd(s, url, STORE_CONFIG.name), breadcrumbJsonLd(crumbs)]) }} />
      <nav aria-label="Breadcrumb" className="mb-5 text-[12px] text-ink-2">
        <Link href="/" className="hover:underline">
          Home
        </Link>{" "}
        /{" "}
        <Link href="/stores" className="hover:underline">
          Stores
        </Link>{" "}
        / <span className="text-ink">{s.name}</span>
      </nav>
      <div className="grid gap-10 lg:grid-cols-2">
        <div>
          <p className="text-[12px] font-bold uppercase tracking-[0.1em] text-ink-2">{s.address.city}</p>
          <h1 className="type-section mt-2">{s.name}</h1>
          <address className="mt-4 text-[15px] not-italic leading-[1.6] text-ink-2">
            {s.address.line1}
            <br />
            {[s.address.line2, s.address.landmark].filter(Boolean).join(", ")}
            {s.address.line2 || s.address.landmark ? <br /> : null}
            {s.address.city}, {s.address.state} {s.address.pincode}
          </address>
          <div className="mt-4">
            <StoreLive store={s} />
          </div>
          {s.description ? <p className="mt-8 max-w-[560px] text-[15px] leading-[1.6]">{s.description}</p> : null}
          {s.amenities.length ? (
            <>
              <h2 className="mt-8 text-[12px] font-bold uppercase tracking-[0.1em]">At this store</h2>
              <ul className="mt-3 flex flex-wrap gap-2">
                {s.amenities.map((a) => (
                  <li key={a} className="border border-line px-3 py-1.5 text-[13px]">
                    {AMENITY_LABEL[a]}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
        <StoreMapInView store={s} />
      </div>
    </div>
  );
}
