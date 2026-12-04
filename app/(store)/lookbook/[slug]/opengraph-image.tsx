import { STORE_CONFIG } from "@/lib/config/store";
import { OG_SIZE, ogCard, ogLookCard } from "@/lib/seo/og";
import { getLookbookPage, lookbookParams } from "@/lib/storefront";

export const alt = `A lookbook from ${STORE_CONFIG.name}`;
export const size = OG_SIZE;
export const contentType = "image/png";
export const generateStaticParams = lookbookParams;

/** LB-D3 share card for a library lookbook: its first look, the title and the number of looks. */
export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const data = await getLookbookPage(slug);
  if (!data || !data.looks[0]) return ogCard({ eyebrow: "The Alpha Hood", title: STORE_CONFIG.tagline });
  return ogLookCard({ eyebrow: "Lookbook", title: data.block.title, subtitle: `${data.looks.length} looks`, image: data.looks[0].src });
}
