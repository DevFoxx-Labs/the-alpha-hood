/**
 * ADM-08 staff roles (PRD §3) → permissions. The ONE source for both server authorization
 * (`await requireStaff(request, permission)`) and which nav items a role sees. Hiding a link is never the control;
 * every /api/admin route checks its permission on the server.
 */
export const ROLES = ["owner", "store_manager", "catalog_editor", "support", "warehouse", "marketing", "finance"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "dashboard",
  "orders.read",
  "orders.write", // hold / release / confirm high-risk COD / cancel
  "orders.ship", // pack, ship, delivery status, labels, manifest
  "returns.read",
  "returns.qc", // pickup + quality check (settles the return)
  "refunds.issue", // COD refund payouts, up to the role's limit
  "customers.read",
  "customers.write", // block COD, store credit adjustments
  "inventory.read",
  "inventory.write",
  "catalog.read",
  "catalog.write", // create / edit / archive products (own backend only)
  "promotions.read",
  "reports.read",
  "privacy.read",
  "privacy.write",
  "staff.manage",
  "audit.read",
  "ugc.moderate",
  "giftcards.issue",
  "subscribers.read", // newsletter list (masked) + full-contact CSV export (audited)
  "settings.manage", // store settings, kill switches, integration keys and SMS providers — owner only
  "feedback.manage", // read and answer customers' help & feedback messages
  "locations.read", // OMNI-M0: warehouse, stores, outlets (LOC-01)
  "locations.write", // create / edit locations and what the public store locator shows (audited)
  "catalog.labels", // CODE-30: print barcode labels (capped per job / day, audited, locks the SKUs)
  "orders.pack_override", // CODE-41: pack without a full scan when scanning is required — with a reason, audited
  "pos.manage", // POS-M1a: registers (enrol / revoke) and POS staff (create, stores, unlock, PIN reset) — audited
  "pos.deposits", // POS-M1d: reconcile / dispute store bank deposits (finance, owner) — audited
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL = [...PERMISSIONS];
// "settings.manage" is deliberately in no list below: only the owner (ALL) holds it.

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: ALL,
  store_manager: [
    "dashboard", "orders.read", "orders.write", "orders.ship", "returns.read", "returns.qc", "refunds.issue",
    "customers.read", "customers.write", "inventory.read", "inventory.write", "catalog.read", "catalog.write", "promotions.read",
    "reports.read", "privacy.read", "ugc.moderate", "feedback.manage", "locations.read", "locations.write", "catalog.labels", "orders.pack_override", "pos.manage",
  ],
  catalog_editor: ["dashboard", "catalog.read", "catalog.write", "inventory.read", "promotions.read", "catalog.labels"],
  support: ["dashboard", "orders.read", "orders.write", "returns.read", "refunds.issue", "customers.read", "privacy.read", "privacy.write", "feedback.manage"],
  warehouse: ["dashboard", "orders.read", "orders.ship", "returns.read", "returns.qc", "inventory.read", "inventory.write", "locations.read", "catalog.labels"],
  marketing: ["dashboard", "catalog.read", "promotions.read", "reports.read", "ugc.moderate", "subscribers.read", "feedback.manage"],
  finance: ["dashboard", "orders.read", "returns.read", "refunds.issue", "customers.read", "reports.read", "giftcards.issue", "locations.read", "pos.deposits"],
};

/** Money limits per action (paise). Above the limit the action needs an owner or finance. */
export const MONEY_LIMITS: Partial<Record<Role, { refund: number; credit: number }>> = {
  owner: { refund: Number.MAX_SAFE_INTEGER, credit: Number.MAX_SAFE_INTEGER },
  finance: { refund: Number.MAX_SAFE_INTEGER, credit: 0 },
  store_manager: { refund: 1_000_000, credit: 200_000 },
  support: { refund: 500_000, credit: 0 },
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export const ROLE_META: Record<Role, { label: string; color: string; subtitle: string }> = {
  owner: { label: "Owner", color: "bg-red-500/10 text-red-600 dark:text-red-400", subtitle: "Everything, including staff and audit." },
  store_manager: { label: "Store manager", color: "bg-blue-500/10 text-blue-600 dark:text-blue-400", subtitle: "Orders, returns, stock and customers." },
  catalog_editor: { label: "Catalog editor", color: "bg-purple-500/10 text-purple-600 dark:text-purple-400", subtitle: "Products and stock levels." },
  support: { label: "Customer support", color: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400", subtitle: "Orders, returns, refunds and privacy requests." },
  warehouse: { label: "Warehouse", color: "bg-amber-500/10 text-amber-600 dark:text-amber-400", subtitle: "Pick, pack, ship and quality checks." },
  marketing: { label: "Marketing", color: "bg-pink-500/10 text-pink-600 dark:text-pink-400", subtitle: "Catalogue, promotions, subscribers and reports." },
  finance: { label: "Finance", color: "bg-slate-500/10 text-slate-600 dark:text-slate-400", subtitle: "Payouts, refunds and reports." },
};
