import type { Metadata } from "next";
import Link from "next/link";
import { StoreFinder } from "@/components/stores/store-finder";
import { STORE_CONFIG } from "@/lib/config/store";
import { getPublicStores } from "@/lib/locations/public";
import { breadcrumbJsonLd, toJsonLd } from "@/lib/seo/json-ld";
import { siteUrl } from "@/lib/seo/site";

export const metadata: Metadata = {
  title: "Find a store",
  description: `Visit ${STORE_CONFIG.name} in person — store addresses, opening hours and directions.`,
  alternates: { canonical: "/stores" },
};

/**
 * SL-10 store locator. The list is cached server HTML (refreshed when an admin saves a location); "Open now",
 * "Near me" and the map run in the browser.
 */
export default async function StoresPage() {
  const stores = await getPublicStores();
  const crumbs = [
    { name: "Home", url: siteUrl("/") },
    { name: "Stores", url: siteUrl("/stores") },
  ];
  return (
    <div className="mx-auto max-w-[1440px] px-4 py-10 lg:px-10 lg:py-14">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: toJsonLd(breadcrumbJsonLd(crumbs)) }} />
      <nav aria-label="Breadcrumb" className="mb-5 text-[12px] text-ink-2">
        <Link href="/" className="hover:underline">
          Home
        </Link>{" "}
        / <span className="text-ink">Stores</span>
      </nav>
      <h1 className="type-section">Find a store</h1>
      <p className="mt-3 max-w-[640px] text-[15px] leading-[1.6] text-ink-2">
        {stores.length > 0 ? `${stores.length === 1 ? "Our store" : `Our ${stores.length} stores`} — try the fit, pick up your size, and return or exchange online orders.` : "We’re online-first for now. Our first store is on its way."}
      </p>
      <div className="mt-8">
        <StoreFinder stores={stores} />
      </div>
    </div>
  );
}
