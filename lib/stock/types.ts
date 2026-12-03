/** Stock ledger vocabulary (INV-01). Pure — safe for client components (no database imports). */
export const MOVE_REASONS = ["opening", "sale", "restock", "adjust", "receive", "count", "damage", "found", "transfer_in", "transfer_out", "void", "return"] as const;
export type MoveReason = (typeof MOVE_REASONS)[number];

/** Reasons staff may pick for a manual change at a store / outlet (sign decided by the reason where it's obvious). */
export const MANUAL_REASONS = ["receive", "count", "damage", "found"] as const;
export type ManualReason = (typeof MANUAL_REASONS)[number];
export const REASON_LABEL: Record<MoveReason, string> = {
  opening: "Opening stock",
  sale: "Sold",
  restock: "Back in stock (cancel / return)",
  adjust: "Adjusted",
  receive: "Received",
  count: "Stock count",
  damage: "Damaged / lost",
  found: "Found",
  transfer_in: "Transfer in",
  transfer_out: "Transfer out",
  void: "Bill voided (back on the shelf)",
  return: "Returned at the counter",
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

// ── Transfers (INV-05) ────────────────────────────────────────────────────────────────────────────

/** requested → dispatched (stock left the source: in transit) → received; cancelled only before dispatch. */
export const TRANSFER_STATUSES = ["requested", "dispatched", "received", "cancelled"] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];
export const TRANSFER_STATUS_LABEL: Record<TransferStatus, string> = {
  requested: "Requested",
  dispatched: "In transit",
  received: "Received",
  cancelled: "Cancelled",
};

export interface TransferLine {
  productId: string;
  size: string;
  /** Units sent. */
  qty: number;
  /** Units that arrived (set on receive). qty − received = written off as lost in transit. */
  received: number | null;
}

export interface TransferEvent {
  at: string;
  actor: string | null;
  action: "requested" | "dispatched" | "received" | "cancelled";
  note: string;
}

export interface Transfer {
  id: string;
  /** TRF-000123 — on the delivery challan / packing slip. */
  number: string;
  fromCode: string;
  toCode: string;
  status: TransferStatus;
  lines: TransferLine[];
  /** Source and destination are in different states (different GSTIN): tax invoice + e-way bill, not a challan. */
  interState: boolean;
  events: TransferEvent[];
  version: number;
  createdAt: string;
  updatedAt: string;
}
