import type { OtpStore } from "@/lib/auth/otp";
import type { SessionStore } from "@/lib/auth/session";
import type { CommerceAdapter } from "@/lib/commerce/types";
import type { KeyedLock } from "@/lib/concurrency/lock";
import type { ConsentLedger } from "@/lib/consent/ledger";
import type { CustomerStore } from "@/lib/customers/store";
import type { GiftCardStore } from "@/lib/giftcards/store";
import type { LoyaltyStore } from "@/lib/loyalty/store";
import type { OrderStore } from "@/lib/orders/store";
import type { NewsletterStore } from "@/lib/newsletter/service";
import type { GrievanceInbox } from "@/lib/privacy/requests";
import type { PhotoStore } from "@/lib/returns/photos";
import type { ReturnStore } from "@/lib/returns/service";
import type { CartRepo } from "@/lib/commerce/cart-engine";
import type { AuditLog } from "@/lib/admin/audit";
import type { StaffStore } from "@/lib/admin/staff";
import type { AlertStore } from "@/lib/alerts/service";
import type { FlowStore } from "@/lib/flows/service";
import type { RateCounterStore } from "@/lib/http/rate-limit";
import type { LookbookCountStore } from "@/lib/cms/lookbook-stats";
import { createMongoLookbookCounts, createSqlLookbookCounts } from "./stores/lookbook";
import type { OutboxStore } from "@/lib/notify/outbox";
import type { UgcStore } from "@/lib/ugc/service";
import { createSecretBox } from "./secret-box";
import type { MediaStore } from "@/lib/catalog/media";
import type { Maintenance } from "./retention";
import { createMongoMaintenance, createSqlMaintenance } from "./stores/maintenance";
import { createMongoMediaStore, createSqlMediaStore } from "./stores/media";
import { withObjectStorage } from "@/lib/storage/media";
import type { SettingsStore } from "@/lib/settings/store";
import { createMongoSettingsStore, createSqlSettingsStore } from "./stores/settings";
import type { ProviderStore } from "@/lib/providers/store";
import { createMongoProviderStore, createSqlProviderStore } from "./stores/providers";
import type { SocialIdentityStore } from "@/lib/auth/social-identities";
import { createMongoSocialIdentityStore, createSqlSocialIdentityStore } from "./stores/social-identities";
import type { CredentialStore } from "@/lib/auth/passwords";
import { createMongoCredentialStore, createSqlCredentialStore } from "./stores/credentials";
import type { SubmissionStore } from "@/lib/submissions/store";
import { createMongoSubmissionStore, createSqlSubmissionStore } from "./stores/submissions";
import type { LocationStore } from "@/lib/locations/store";
import { createMongoLocationStore, createSqlLocationStore } from "./stores/locations";
import type { StockLedger } from "@/lib/stock/ledger";
import { createMongoStockLedger, createSqlStockLedger } from "./stores/stock";
import type { TransferStore } from "@/lib/stock/transfers";
import { createMongoTransferStore, createSqlTransferStore } from "./stores/transfers";
import type { LabelJobStore } from "@/lib/codes/labels";
import { createMongoLabelJobStore, createSqlLabelJobStore } from "./stores/labels";
import type { PosStore } from "@/lib/pos/store";
import { createMongoPosStore, createSqlPosStore } from "./stores/pos";
import type { ShiftStore } from "@/lib/pos/shift-store";
import { createMongoShiftStore, createSqlShiftStore } from "./stores/shifts";
import type { SaleStore } from "@/lib/pos/sale-store";
import { createMongoSaleStore, createSqlSaleStore } from "./stores/sales";
import type { DepositStore, PaymentStore } from "@/lib/pos/records-store";
import { createMongoAttendanceStore, createMongoDepositStore, createMongoPaymentStore, createSqlAttendanceStore, createSqlDepositStore, createSqlPaymentStore } from "./stores/pos-records";
import type { AttendanceStore } from "@/lib/pos/records-store";
import { createMongoDisplayStore, createSqlDisplayStore } from "./stores/pos-displays";
import type { DisplayStore } from "@/lib/pos/display-store";
import { createMongoOfflineStore, createSqlOfflineStore } from "./stores/pos-offline";
import type { OfflineStore } from "@/lib/pos/offline-store";
import type { PosReturnStore } from "@/lib/pos/return-store";
import { createMongoPosReturnStore, createSqlPosReturnStore } from "./stores/pos-returns";
import { createMongoAudit, createMongoRateCounters, createMongoStaffStore, createSqlAudit, createSqlRateCounters, createSqlStaffStore } from "./stores/admin";
import {
  createMongoAlertStore,
  createMongoFlowStore,
  createMongoOutbox,
  createMongoUgcStore,
  createSqlAlertStore,
  createSqlFlowStore,
  createSqlOutbox,
  createSqlUgcStore,
} from "./stores/growth";
import { holdInventory } from "@/lib/catalog/hold-inventory";
import { createOwnCatalog } from "@/lib/catalog/own";
import type { CatalogStore } from "@/lib/catalog/store";
import { type ReviewStore, reviewsFromStore } from "@/lib/reviews/store";
import type { ReviewsAdapter } from "@/lib/reviews/types";
import { createMongoCatalogStore, createMongoReviewStore, createSqlCatalogStore, createSqlReviewStore } from "./stores/catalog";
import type { StoreCreditLedger } from "@/lib/wallet/store-credit";
import {
  createMongoInbox,
  createMongoNewsletterStore,
  createMongoPhotoStore,
  createMongoReturnStore,
  createSqlInbox,
  createSqlNewsletterStore,
  createSqlPhotoStore,
  createSqlReturnStore,
} from "./stores/aftersales";
import { type DbConfig, readDbConfig } from "./config";
import { getMongo } from "./mongo";
import { createMongoPrimitives, createSqlPrimitives, type Primitives } from "./primitives";
import { getSqlDb } from "./sql";
import { createMongoOtpStore, createMongoSessionStore, createSqlOtpStore, createSqlSessionStore } from "./stores/auth";
import { createDbCommerce, createMongoCartRepo, createMongoInventory, createSqlCartRepo, createSqlInventory } from "./stores/commerce";
import { createMongoLedger, createSqlLedger } from "./stores/consent";
import { createMongoCustomerStore, createSqlCustomerStore } from "./stores/customers";
import { createMongoOrderStore, createSqlOrderStore } from "./stores/orders";
import { createDbCreditLedger, createMongoGiftCardStore, createMongoLoyaltyStore, createSqlGiftCardStore, createSqlLoyaltyStore } from "./stores/wallet";

/**
 * Own backend: the database-backed stores for the configured engine (DATABASE_DRIVER + DATABASE_URL), or null when
 * no database is configured (then each `resolveX()` keeps its memory-in-dev / refuse-in-production behaviour).
 * Each lib/* service still owns its business rules; this only swaps where the data lives.
 *
 * Phase 1: consent ledger, customers, sessions, OTP.
 * Phase 2: locks, orders + payments + invoice series, carts + inventory (catalogue still from the adapter),
 *          store credit, Hood Coins + Alpha Club, gift cards.
 * Phase 3: returns + return photos, DPDP grievance inbox, newsletter subscribers.
 * Phase 4: products, category tree + collections, reviews (COMMERCE_PROVIDER=own).
 * Phase 5: staff + MFA (TOTP secrets sealed), audit log, shared rate limits, product alerts, #WearTheHood posts,
 *          notification outbox, scheduled-flow state.
 */
export interface DbStores {
  config: DbConfig;
  primitives: Primitives;
  locks: KeyedLock;
  ledger: ConsentLedger;
  customers: CustomerStore;
  sessions: SessionStore;
  otp: OtpStore;
  orders: OrderStore;
  credit: StoreCreditLedger;
  loyalty: LoyaltyStore;
  giftCards: GiftCardStore;
  /** Wraps a catalogue adapter with database carts + inventory. */
  commerce(catalog: CommerceAdapter): CommerceAdapter;
  returns: ReturnStore;
  photos: PhotoStore;
  inbox: GrievanceInbox;
  newsletter: NewsletterStore;
  catalog: CatalogStore;
  reviewStore: ReviewStore;
  reviews: ReviewsAdapter;
  staff: StaffStore;
  audit: AuditLog;
  rateCounters: RateCounterStore;
  alerts: AlertStore;
  ugc: UgcStore;
  /** LB-D4 runway lookbook counts (no personal data). */
  lookbookCounts: LookbookCountStore;
  outbox: OutboxStore;
  flows: FlowStore;
  media: MediaStore;
  /** Admin → Settings: sealed overrides of environment variables. */
  settings: SettingsStore;
  /** Admin-managed providers (SMS): sealed documents, one active per kind. */
  providers: ProviderStore;
  /** Google / Facebook sign-in links to phone-based customers. */
  socialIdentities: SocialIdentityStore;
  /** Customer password hashes (kept apart from customers). */
  credentials: CredentialStore;
  /** Customer reviews (moderated) and feedback / help requests. */
  submissions: SubmissionStore;
  /** OMNI-M0: warehouse, stores, outlets (LOC-01). */
  locations: LocationStore;
  /** INV-01: stock per store / outlet (WH-01 changes only through commerce.inventory). */
  stock: StockLedger;
  /** INV-05: stock transfers between locations. */
  transfers: TransferStore;
  /** CODE-30: printed barcode label jobs. */
  labelJobs: LabelJobStore;
  /** POS-M1a: registers, POS staff, register sessions. */
  pos: PosStore;
  /** POS-M1b: register shifts & cash. */
  shifts: ShiftStore;
  /** POS-M1c: counter bills. */
  sales: SaleStore;
  /** POS-M1d: UPI QR payments and bank deposits. */
  posPayments: PaymentStore;
  deposits: DepositStore;
  /** POS-M3a: returns at the counter (credit notes). */
  posReturns: PosReturnStore;
  /** POS-M6: clock-in / out. */
  attendance: AttendanceStore;
  /** POS-M7a: tablets as customer screens. */
  displays: DisplayStore;
  /** POS-M7d: offline packs + offline bill series. */
  offline: OfflineStore;
  maintenance: Maintenance;
  /** COMMERCE_PROVIDER=own: catalogue, bag and stock all on this database (built once, cached). */
  own(): OwnCommerce;
}

export interface OwnCommerce {
  commerce: CommerceAdapter;
  /** Drops this server's catalogue snapshot after an admin edit. */
  invalidate(): void;
}

type Env = Record<string, string | undefined>;
// Per module instance (not globalThis): a hot reload or a new deploy builds fresh store objects from the current
// code instead of reusing ones built by older code. The expensive parts — connection pools — are cached
// separately (lib/db/sql.ts, lib/db/mongo.ts) and stay shared.
const storeCache = new Map<string, DbStores>();
const cache = () => storeCache;

function catalogParts(
  catalog: CatalogStore,
  reviewStore: ReviewStore,
  bag: (catalog: CommerceAdapter) => { repo: CartRepo; inventory: CommerceAdapter["inventory"] },
): Pick<DbStores, "catalog" | "reviewStore" | "reviews" | "own"> {
  let own: OwnCommerce | null = null;
  return {
    catalog,
    reviewStore,
    reviews: reviewsFromStore(reviewStore),
    own() {
      if (own) return own;
      const cat = createOwnCatalog(catalog, reviewStore);
      // The reader is the catalogue; bag + stock wrap it. The inventory reads the REAL stock (it seeds a new SKU from
      // the product's stock, and Admin → Inventory lists it); the store's inventory sells nothing of a product on
      // "Show as sold out" (lib/catalog/hold.ts).
      const readOnly = { ...cat.reader, name: "own" } as CommerceAdapter;
      const { repo, inventory } = bag({ ...cat.stockReader, name: "own" } as CommerceAdapter);
      own = { commerce: { ...createDbCommerce(readOnly, repo, holdInventory(inventory, cat.isHeld)), name: "own" }, invalidate: cat.invalidate };
      return own;
    },
  };
}

export function createDbStores(cfg: DbConfig): DbStores {
  if (cfg.driver === "mongodb") {
    const conn = getMongo(cfg);
    const p = createMongoPrimitives(conn);
    return {
      config: cfg,
      primitives: p,
      locks: p.lock,
      ledger: createMongoLedger(conn),
      customers: createMongoCustomerStore(conn),
      sessions: createMongoSessionStore(conn),
      otp: createMongoOtpStore(conn),
      orders: createMongoOrderStore(conn, p),
      credit: createDbCreditLedger(p),
      loyalty: createMongoLoyaltyStore(conn, p),
      giftCards: createMongoGiftCardStore(conn, p),
      commerce: (catalog) => createDbCommerce(catalog, createMongoCartRepo(conn), createMongoInventory(conn, p, catalog)),
      returns: createMongoReturnStore(conn),
      photos: createMongoPhotoStore(conn),
      inbox: createMongoInbox(conn),
      newsletter: createMongoNewsletterStore(conn),
      staff: createMongoStaffStore(conn, createSecretBox()),
      audit: createMongoAudit(conn),
      rateCounters: createMongoRateCounters(conn),
      alerts: createMongoAlertStore(conn),
      ugc: createMongoUgcStore(conn),
      lookbookCounts: createMongoLookbookCounts(conn),
      outbox: createMongoOutbox(conn),
      flows: createMongoFlowStore(conn, p),
      media: withObjectStorage(createMongoMediaStore(conn)),
      settings: createMongoSettingsStore(conn, createSecretBox()),
      providers: createMongoProviderStore(conn, createSecretBox()),
      socialIdentities: createMongoSocialIdentityStore(conn),
      credentials: createMongoCredentialStore(conn),
      submissions: createMongoSubmissionStore(conn),
      locations: createMongoLocationStore(conn),
      stock: createMongoStockLedger(conn),
      transfers: createMongoTransferStore(conn, p),
      labelJobs: createMongoLabelJobStore(conn),
      pos: createMongoPosStore(conn),
      shifts: createMongoShiftStore(conn),
      sales: createMongoSaleStore(conn),
      posPayments: createMongoPaymentStore(conn),
      deposits: createMongoDepositStore(conn),
      posReturns: createMongoPosReturnStore(conn),
      attendance: createMongoAttendanceStore(conn),
      displays: createMongoDisplayStore(conn),
      offline: createMongoOfflineStore(conn),
      maintenance: createMongoMaintenance(conn),
      ...catalogParts(createMongoCatalogStore(conn, p), createMongoReviewStore(conn), (catalog) => ({ repo: createMongoCartRepo(conn), inventory: createMongoInventory(conn, p, catalog) })),
    };
  }
  const db = getSqlDb(cfg);
  const p = createSqlPrimitives(db);
  return {
    config: cfg,
    primitives: p,
    locks: p.lock,
    ledger: createSqlLedger(db),
    customers: createSqlCustomerStore(db),
    sessions: createSqlSessionStore(db),
    otp: createSqlOtpStore(db),
    orders: createSqlOrderStore(db, p),
    credit: createDbCreditLedger(p),
    loyalty: createSqlLoyaltyStore(db, p),
    giftCards: createSqlGiftCardStore(db, p),
    commerce: (catalog) => createDbCommerce(catalog, createSqlCartRepo(db), createSqlInventory(db, p, catalog)),
    returns: createSqlReturnStore(db),
    photos: createSqlPhotoStore(db),
    inbox: createSqlInbox(db),
    newsletter: createSqlNewsletterStore(db),
    staff: createSqlStaffStore(db, createSecretBox()),
    audit: createSqlAudit(db),
    rateCounters: createSqlRateCounters(db),
    alerts: createSqlAlertStore(db),
    ugc: createSqlUgcStore(db),
    lookbookCounts: createSqlLookbookCounts(db),
    outbox: createSqlOutbox(db),
    flows: createSqlFlowStore(db, p),
    media: withObjectStorage(createSqlMediaStore(db)),
    settings: createSqlSettingsStore(db, createSecretBox()),
    providers: createSqlProviderStore(db, createSecretBox()),
    socialIdentities: createSqlSocialIdentityStore(db),
    credentials: createSqlCredentialStore(db),
    submissions: createSqlSubmissionStore(db),
    locations: createSqlLocationStore(db),
    stock: createSqlStockLedger(db),
    transfers: createSqlTransferStore(db, p),
    labelJobs: createSqlLabelJobStore(db),
    pos: createSqlPosStore(db),
    shifts: createSqlShiftStore(db),
    sales: createSqlSaleStore(db),
    posPayments: createSqlPaymentStore(db),
    deposits: createSqlDepositStore(db),
    posReturns: createSqlPosReturnStore(db),
    attendance: createSqlAttendanceStore(db),
    displays: createSqlDisplayStore(db),
    offline: createSqlOfflineStore(db),
    maintenance: createSqlMaintenance(db),
    ...catalogParts(createSqlCatalogStore(db, p), createSqlReviewStore(db), (catalog) => ({ repo: createSqlCartRepo(db), inventory: createSqlInventory(db, p, catalog) })),
  };
}

/** Forgets cached store sets (call after closing a connection, e.g. in test teardown). */
export function forgetDbStores(): void {
  cache().clear();
}

export function dbStores(env: Env = process.env): DbStores | null {
  const cfg = readDbConfig(env);
  if (!cfg) return null;
  const key = `${cfg.driver}|${cfg.url}`;
  const hit = cache().get(key);
  if (hit) return hit;
  const stores = createDbStores(cfg);
  cache().set(key, stores);
  return stores;
}
