/** Stock ledger vocabulary (INV-01). Pure — safe for client components (no database imports). */
export const MOVE_REASONS = ["opening", "sale", "restock", "adjust", "receive", "count", "damage", "found", "transfer_in", "transfer_out"] as const;
export type MoveReason = (typeof MOVE_REASONS)[number];

/** Reasons staff may pick for a manual change at a store / outlet (sign decided by the reason where it's obvious). */
export const MANUAL_REASONS = ["receive", "count", "damage", "found"] as const;
export type ManualReason = (typeof MANUAL_REASONS)[number];
export const REASON_LABEL: Record<MoveReason, string> = {
  opening: "Opening stock",
  sale: "Sold online",
  restock: "Back in stock (cancel / return)",
  adjust: "Adjusted",
  receive: "Received",
  count: "Stock count",
  damage: "Damaged / lost",
  found: "Found",
  transfer_in: "Transfer in",
  transfer_out: "Transfer out",
};

export interface StockLevel {
  locationCode: string;
  productId: string;
  size: string;
  onHand: number;
}

export interface StockMove {
  locationCode: string;
  productId: string;
  size: string;
  /** Non-zero whole number. */
  delta: number;
  reason: MoveReason;
}

export interface StockMovement extends StockMove {
  ref: string;
  onHandAfter: number;
  actor: string | null;
  note: string;
  createdAt: string;
}
