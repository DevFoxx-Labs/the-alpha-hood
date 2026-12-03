/** A rating chip is shown only with enough reviews to mean something (CARD-01; also the lookbook rail, LB-C2). */
export const MIN_REVIEWS_FOR_CHIP = 3;

/** "4.6 ★ (12)" for a product rating, or null when there are too few reviews. */
export function ratingChip(rating: { average: number; count: number } | undefined | null): { text: string; label: string } | null {
  if (!rating || rating.count < MIN_REVIEWS_FOR_CHIP || !Number.isFinite(rating.average)) return null;
  const avg = Math.min(5, Math.max(0, rating.average)).toFixed(1);
  return { text: `${avg} ★ (${rating.count})`, label: `Rated ${avg} out of 5 from ${rating.count} reviews` };
}
