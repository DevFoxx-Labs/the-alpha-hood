/**
 * LB-A10: what the Admin → Homepage → Runway lookbook card says about each picked piece, from the live stock the
 * homepage view already loads (`homepageView().stock`, keyed by the picked product id). Pure, so it is tested.
 */
export interface PickedColourStock {
  id: string;
  status: string;
  soldOutHold: boolean;
  sizes: { label: string; stock: number }[];
}

export type PieceWarning = { label: string; tone: "danger" | "warning" | "success" | "neutral" };

/** Units at or below which the admin is warned (same as the store's "Only N left"). */
const LOW_AT = 3;

export function pieceWarning(id: string, colours: readonly PickedColourStock[] | undefined): PieceWarning {
  const c = colours?.find((x) => x.id === id);
  if (!c) return { label: "Save to see stock", tone: "neutral" };
  if (c.status === "archived") return { label: "Archived — not shown on the store", tone: "danger" };
  if (c.status !== "active") return { label: "Draft — not shown on the store", tone: "danger" };
  if (c.soldOutHold) return { label: "Shown as sold out", tone: "warning" };
  const left = c.sizes.reduce((n, s) => n + Math.max(0, s.stock), 0);
  if (left === 0) return { label: "Sold out", tone: "danger" };
  if (left <= LOW_AT) return { label: `Only ${left} left`, tone: "warning" };
  return { label: `In stock · ${left}`, tone: "success" };
}
