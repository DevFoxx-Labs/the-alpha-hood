/**
 * POS roles & permissions (POS.md §1, POS-M0). Kept apart from the admin roles (`lib/admin/permissions.ts`):
 * POS staff sign in on an enrolled register with a PIN (POS-AUTH, M1), and every POS permission is **store-scoped** —
 * a role applies only at the stores the person is assigned to. Hiding a button is never the control: every
 * `/api/pos/*` route will call `posCan(assignments, storeCode, permission)` on the server.
 *
 * Money limits are in basis points (1% = 100 bp) so they stay integers; the server compares them with the
 * discount the price engine computes, never a client value. Values are proposals until the owner sets them
 * (POS.md §13 Q7); they move to Admin → Settings in M2.
 */
export const POS_ROLES = ["pos_associate", "pos_cashier", "store_lead"] as const;
export type PosRole = (typeof POS_ROLES)[number];

export const POS_PERMISSIONS = [
  "pos.lookup", // products, sizes, stock here / other stores / online
  "pos.bag", // build, park and recall a bag; salesperson attribution
  "pos.customer", // attach a customer (masked), start OTP sign-up at the counter
  "pos.shift", // open / close own shift, cash movements, X report
  "pos.tender", // take payment, print / send the bill
  "pos.return_receipt", // return / exchange WITH the bill, within policy
  "pos.discount", // manual discount up to the role's limit
  "pos.approve", // second-person approval: discount above limit, price override, void, no-receipt return, cash variance
  "pos.override_price", // never above MRP
  "pos.void", // same shift, before the customer leaves
  "pos.return_no_receipt",
  "pos.stock", // receive transfers, stock count at own store
  "pos.devices", // enrol / revoke registers of own store
  "pos.reports", // own store's reports and Z history
] as const;
export type PosPermission = (typeof POS_PERMISSIONS)[number];

const ASSOCIATE: readonly PosPermission[] = ["pos.lookup", "pos.bag", "pos.customer"];
const CASHIER: readonly PosPermission[] = [...ASSOCIATE, "pos.shift", "pos.tender", "pos.return_receipt", "pos.discount"];
const LEAD: readonly PosPermission[] = [...CASHIER, "pos.approve", "pos.override_price", "pos.void", "pos.return_no_receipt", "pos.stock", "pos.devices", "pos.reports"];

export const POS_ROLE_PERMISSIONS: Record<PosRole, readonly PosPermission[]> = {
  pos_associate: ASSOCIATE,
  pos_cashier: CASHIER,
  store_lead: LEAD,
};

/** Manual discount a role may give without a second person (basis points of the line / bag). Proposal — owner to set. */
export const POS_DISCOUNT_LIMIT_BP: Record<PosRole, number> = {
  pos_associate: 0,
  pos_cashier: 0,
  store_lead: 1_000, // 10%
};

export const POS_ROLE_META: Record<PosRole, { label: string; subtitle: string }> = {
  pos_associate: { label: "Sales associate", subtitle: "Finds products, builds bags, attaches customers." },
  pos_cashier: { label: "Cashier", subtitle: "Takes payment, prints bills, returns with a bill, runs the shift." },
  store_lead: { label: "Store lead", subtitle: "Approvals, stock and devices for their own store." },
};

/** One person's role at one store (`store_staff` in M1). A person may work at several stores with different roles. */
export interface StoreAssignment {
  storeCode: string;
  role: PosRole;
}

/** Store-scoped check: the permission counts only at a store the person is assigned to. */
export function posCan(assignments: readonly StoreAssignment[], storeCode: string, permission: PosPermission): boolean {
  return assignments.some((a) => a.storeCode === storeCode && (POS_ROLE_PERMISSIONS[a.role] ?? []).includes(permission));
}

/** Highest discount (bp) the person may give alone at this store; 0 when not assigned there. */
export function discountLimitBp(assignments: readonly StoreAssignment[], storeCode: string): number {
  return assignments.filter((a) => a.storeCode === storeCode).reduce((m, a) => Math.max(m, POS_DISCOUNT_LIMIT_BP[a.role] ?? 0), 0);
}

/**
 * Does a manual discount need a second person? `discount` and `base` are paise from the price engine (server).
 * An approver can never approve their own request (POS.md §1: "never self-approved").
 */
export function discountNeedsApproval(discount: number, base: number, limitBp: number): boolean {
  if (!Number.isSafeInteger(discount) || !Number.isSafeInteger(base) || discount < 0 || base <= 0) return true;
  return discount * 10_000 > base * limitBp;
}

export function canApprove(approver: { id: string; assignments: readonly StoreAssignment[] }, requesterId: string, storeCode: string): boolean {
  return approver.id !== requesterId && posCan(approver.assignments, storeCode, "pos.approve");
}
