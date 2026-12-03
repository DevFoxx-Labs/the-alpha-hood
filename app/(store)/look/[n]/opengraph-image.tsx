import { STORE_CONFIG } from "@/lib/config/store";
import { OG_SIZE, ogCard, ogLookCard } from "@/lib/seo/og";
import { getLookPage, lookParams } from "@/lib/storefront";

export const alt = `A look from the ${STORE_CONFIG.name} lookbook`;
export const size = OG_SIZE;
export const contentType = "image/png";
export const generateStaticParams = lookParams;

/** LB-D1 per-look share card: the cut-out figure beside the look number, name and lookbook title. */
export default async function Image({ params }: { params: Promise<{ n: string }> }) {
  const { n } = await params;
  const data = /^\d{1,3}$/.test(n) ? await getLookPage(Number(n)) : null;
  if (!data) return ogCard({ eyebrow: "The Alpha Hood", title: STORE_CONFIG.tagline });
  const { block, look } = data;
  return ogLookCard({ eyebrow: block.title, title: `Look ${look.number}`, subtitle: look.name ?? undefined, image: look.src });
}
