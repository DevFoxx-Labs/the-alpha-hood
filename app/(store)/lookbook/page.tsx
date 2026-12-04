import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Holding } from "@/components/store/holding";
import { getLookbookIndex, storefrontAvailable } from "@/lib/storefront";

export const metadata: Metadata = {
  title: "Lookbook",
  description: "Every lookbook from The Alpha Hood — the current collections and the archive.",
  alternates: { canonical: "/lookbook" },
};

/**
 * LB-D3 `/lookbook`: the published lookbooks (newest first) and the archive. Each card opens `/lookbook/<slug>`.
 * Drafts never appear. Server-rendered and cached like the homepage.
 */
export default async function LookbookIndexPage() {
  if (!storefrontAvailable()) return <Holding />;
  const list = (await getLookbookIndex()) ?? [];
  const live = list.filter((l) => l.status === "published");
  const archive = list.filter((l) => l.status === "archived");
  return (
    <div className="mx-auto max-w-[1440px] px-4 py-8 lg:px-10 lg:py-14">
      <h1 className="font-display text-[44px] uppercase leading-[0.92] lg:text-[80px]">Lookbook</h1>
      {list.length === 0 ? <p className="mt-6 text-[14px] text-ink-2">No lookbooks yet. The first one lands with the next drop.</p> : null}
      <Shelf title="Now showing" items={live} priority />
      <Shelf title="Archive" items={archive} />
    </div>
  );
}

function Shelf({ title, items, priority = false }: { title: string; items: NonNullable<Awaited<ReturnType<typeof getLookbookIndex>>>; priority?: boolean }) {
  if (!items.length) return null;
  return (
    <section aria-labelledby={`lb-${title}`} className="mt-10">
      <h2 id={`lb-${title}`} className="text-[12px] font-bold uppercase tracking-[0.14em]">
        {title} · {items.length}
      </h2>
      <ul className="mt-4 grid grid-cols-2 gap-x-3 gap-y-8 lg:grid-cols-4 lg:gap-x-5">
        {items.map((l, i) => (
          <li key={l.slug}>
            <Link href={`/lookbook/${l.slug}`} className="group block">
              <div className="relative aspect-[3/4] overflow-hidden bg-soft">
                {l.cover ? <Image src={l.cover} alt="" fill sizes="(max-width: 1024px) 50vw, 25vw" priority={priority && i < 2} className="object-contain object-bottom transition-transform duration-500 group-hover:scale-[1.03]" /> : null}
              </div>
              <p className="mt-3 text-[13px] font-semibold uppercase tracking-[0.06em] group-hover:underline">{l.title}</p>
              <p className="mt-1 text-[12px] text-ink-2">
                {l.looks} looks{l.status === "archived" ? " · Archive" : ""}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
