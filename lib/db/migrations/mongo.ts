import type { Db } from "mongodb";
import { normaliseSize, recordCodes, SKU_RE } from "../../codes/format.ts";

/**
 * MongoDB "migrations": collections + indexes (the constraints MongoDB enforces), versioned in `_migrations`.
 * Idempotent: createCollection skips existing ones and createIndex with the same spec is a no-op.
 * The same uniqueness rules as SQL (one customer per phone, one row per id) live in UNIQUE indexes.
 */
export interface MongoMigration {
  name: string;
  up(db: Db): Promise<void>;
  down(db: Db): Promise<void>;
}

const MONEY_COLLECTIONS = [
  "app_locks",
  "markers",
  "counters",
  "carts",
  "orders",
  "inventory_skus",
  "inventory_reservations",
  "ledger_owners",
  "ledger_entries",
  "loyalty_members",
  "loyalty_referrals",
  "gift_cards",
];

const ADMIN_COLLECTIONS = ["staff", "staff_invites", "staff_tickets", "staff_sessions", "audit_log", "rate_limits", "product_alerts", "ugc_posts", "notify_outbox", "flow_checkouts"];
const CATALOG_COLLECTIONS =["products", "catalog_documents", "reviews", "review_votes"];
const AFTERSALES_COLLECTIONS =["returns", "return_photos", "privacy_requests", "newsletter_subscribers"];

async function ensureCollection(db: Db, name: string) {
  const exists = await db.listCollections({ name }, { nameOnly: true }).hasNext();
  if (!exists) await db.createCollection(name);
}

export const MONGO_MIGRATIONS: MongoMigration[] = [
  {
    name: "2026_11_26_001_core_identity",
    async up(db) {
      for (const c of ["consent_records", "customers", "sessions", "otp_challenges", "otp_sends"]) await ensureCollection(db, c);
      await db.collection("consent_records").createIndexes([
        { key: { user_id: 1, created_at: 1 }, name: "consent_records_user_idx" },
        { key: { visitor_id: 1, created_at: 1 }, name: "consent_records_visitor_idx" },
        { key: { subscriber_id: 1, created_at: 1 }, name: "consent_records_subscriber_idx" },
      ]);
      await db.collection("customers").createIndexes([
        { key: { phone: 1 }, name: "customers_phone_uq", unique: true },
        { key: { created_at: -1 }, name: "customers_created_idx" },
        { key: { "addresses.id": 1 }, name: "customers_address_id_idx", sparse: true },
      ]);
      await db.collection("sessions").createIndexes([
        { key: { customer_id: 1 }, name: "sessions_customer_idx" },
        // MongoDB removes expired sessions on its own (TTL index); reads still check expires_at.
        { key: { expires_at: 1 }, name: "sessions_expires_ttl", expireAfterSeconds: 0 },
      ]);
      await db.collection("otp_challenges").createIndexes([
        { key: { phone: 1 }, name: "otp_challenges_phone_idx" },
        { key: { expires_at: 1 }, name: "otp_challenges_expires_ttl", expireAfterSeconds: 3600 },
      ]);
      await db.collection("otp_sends").createIndexes([
        { key: { phone: 1, sent_at: 1 }, name: "otp_sends_phone_idx" },
        { key: { sent_at: 1 }, name: "otp_sends_ttl", expireAfterSeconds: 2 * 86_400 },
      ]);
    },
    async down(db) {
      for (const c of ["otp_sends", "otp_challenges", "sessions", "customers", "consent_records"]) {
        if (await db.listCollections({ name: c }, { nameOnly: true }).hasNext()) await db.collection(c).drop();
      }
    },
  },
  {
    name: "2026_11_26_002_money",
    async up(db) {
      for (const c of MONEY_COLLECTIONS) await ensureCollection(db, c);
      await db.collection("app_locks").createIndexes([{ key: { expires_at: 1 }, name: "app_locks_expires_idx" }]);
      await db.collection("orders").createIndexes([
        { key: { customerId: 1, idempotencyKey: 1 }, name: "orders_idem_uq", unique: true },
        { key: { customerId: 1, createdAt: -1 }, name: "orders_customer_idx" },
        { key: { status: 1 }, name: "orders_status_idx" },
        { key: { createdAt: -1 }, name: "orders_created_idx" },
        { key: { id: 1 }, name: "orders_id_uq", unique: true },
        // One order per gateway payment id across all orders (multikey UNIQUE).
        { key: { "attempts.paymentId": 1 }, name: "orders_payment_uq", unique: true, partialFilterExpression: { "attempts.paymentId": { $exists: true } } },
      ]);
      await db.collection("inventory_reservations").createIndexes([
        { key: { state: 1, expires_at: 1 }, name: "inventory_res_state_idx" },
        { key: { "items.key": 1 }, name: "inventory_res_items_idx" },
      ]);
      await db.collection("ledger_entries").createIndexes([
        { key: { ledger: 1, reference: 1 }, name: "ledger_entries_ref_uq", unique: true },
        { key: { ledger: 1, owner: 1, created_at: 1 }, name: "ledger_entries_owner_idx" },
      ]);
      await db.collection("loyalty_members").createIndexes([{ key: { referral_code: 1 }, name: "loyalty_members_code_uq", unique: true }]);
      await db.collection("loyalty_referrals").createIndexes([{ key: { referrer_id: 1 }, name: "loyalty_referrals_referrer_idx" }]);
      await db.collection("gift_cards").createIndexes([{ key: { issued_at: -1 }, name: "gift_cards_issued_idx" }]);
    },
    async down(db) {
      for (const c of MONEY_COLLECTIONS) {
        if (await db.listCollections({ name: c }, { nameOnly: true }).hasNext()) await db.collection(c).drop();
      }
    },
  },
  {
    name: "2026_11_26_003_aftersales",
    async up(db) {
      for (const c of AFTERSALES_COLLECTIONS) await ensureCollection(db, c);
      await db.collection("returns").createIndexes([
        { key: { orderNumber: 1 }, name: "returns_order_idx" },
        { key: { customerId: 1, createdAt: -1 }, name: "returns_customer_idx" },
        { key: { createdAt: -1 }, name: "returns_created_idx" },
      ]);
      await db.collection("return_photos").createIndexes([{ key: { owner_id: 1, created_at: -1 }, name: "return_photos_owner_idx" }]);
      await db.collection("privacy_requests").createIndexes([
        { key: { contact: 1, createdAt: -1 }, name: "privacy_requests_contact_idx" },
        { key: { createdAt: -1 }, name: "privacy_requests_created_idx" },
      ]);
      await db.collection("newsletter_subscribers").createIndexes([
        { key: { channel: 1, contact: 1 }, name: "newsletter_contact_uq", unique: true },
        { key: { id: 1 }, name: "newsletter_id_uq", unique: true },
      ]);
    },
    async down(db) {
      for (const c of AFTERSALES_COLLECTIONS) {
        if (await db.listCollections({ name: c }, { nameOnly: true }).hasNext()) await db.collection(c).drop();
      }
    },
  },
  {
    name: "2026_11_26_004_catalog",
    async up(db) {
      for (const c of CATALOG_COLLECTIONS) await ensureCollection(db, c);
      await db.collection("products").createIndexes([
        { key: { handle: 1 }, name: "products_handle_uq", unique: true },
        { key: { sku: 1 }, name: "products_sku_uq", unique: true },
        { key: { status: 1 }, name: "products_status_idx" },
        { key: { styleId: 1 }, name: "products_style_idx" },
      ]);
      await db.collection("reviews").createIndexes([
        { key: { styleId: 1 }, name: "reviews_style_idx" },
        { key: { category: 1 }, name: "reviews_category_idx" },
      ]);
    },
    async down(db) {
      for (const c of CATALOG_COLLECTIONS) {
        if (await db.listCollections({ name: c }, { nameOnly: true }).hasNext()) await db.collection(c).drop();
      }
    },
  },
  {
    name: "2026_11_26_005_admin_growth",
    async up(db) {
      for (const c of ADMIN_COLLECTIONS) await ensureCollection(db, c);
      await db.collection("staff").createIndexes([{ key: { email: 1 }, name: "staff_email_uq", unique: true }]);
      await db.collection("staff_sessions").createIndexes([
        { key: { staffId: 1 }, name: "staff_sessions_staff_idx" },
        { key: { expiresAtDate: 1 }, name: "staff_sessions_ttl", expireAfterSeconds: 0 },
      ]);
      await db.collection("staff_tickets").createIndexes([{ key: { expiresAtDate: 1 }, name: "staff_tickets_ttl", expireAfterSeconds: 0 }]);
      await db.collection("audit_log").createIndexes([
        { key: { at: -1 }, name: "audit_log_at_idx" },
        { key: { actorId: 1, at: -1 }, name: "audit_log_actor_idx" },
        { key: { target: 1, at: -1 }, name: "audit_log_target_idx" },
      ]);
      // Expired windows are removed by MongoDB itself.
      await db.collection("rate_limits").createIndexes([{ key: { resetAtDate: 1 }, name: "rate_limits_ttl", expireAfterSeconds: 0 }]);
      await db.collection("product_alerts").createIndexes([
        { key: { openKey: 1 }, name: "product_alerts_open_uq", unique: true, partialFilterExpression: { openKey: { $type: "string" } } },
        { key: { customerId: 1 }, name: "product_alerts_customer_idx" },
        { key: { productId: 1, firedAt: 1 }, name: "product_alerts_product_idx" },
      ]);
      await db.collection("ugc_posts").createIndexes([
        { key: { status: 1, createdAt: -1 }, name: "ugc_posts_status_idx" },
        { key: { customerId: 1 }, name: "ugc_posts_customer_idx" },
      ]);
      await db.collection("notify_outbox").createIndexes([
        { key: { customerId: 1, createdAt: -1 }, name: "notify_outbox_customer_idx" },
        { key: { status: 1, createdAt: 1 }, name: "notify_outbox_status_idx" },
      ]);
    },
    async down(db) {
      for (const c of ADMIN_COLLECTIONS) {
        if (await db.listCollections({ name: c }, { nameOnly: true }).hasNext()) await db.collection(c).drop();
      }
    },
  },
  {
    name: "2026_11_27_006_switch_over",
    async up(db) {
      await ensureCollection(db, "product_media");
      await db.collection("carts").createIndexes([{ key: { updated_at: 1 }, name: "carts_updated_idx" }]);
      await db.collection("return_photos").createIndexes([{ key: { attached_to: 1, created_at: 1 }, name: "return_photos_orphan_idx" }]);
      await db.collection("inventory_reservations").createIndexes([{ key: { expires_at: 1 }, name: "inventory_res_expires_idx" }]);
    },
    async down(db) {
      if (await db.listCollections({ name: "product_media" }, { nameOnly: true }).hasNext()) await db.collection("product_media").drop();
    },
  },
  {
    name: "2026_11_27_007_outbox_delivery",
    async up(db) {
      // Existing queued messages become deliverable; the worker claims by (status, nextAttemptAt).
      await db.collection("notify_outbox").updateMany({ attempts: { $exists: false } }, { $set: { attempts: 0, nextAttemptAt: 0, claimedAt: 0, results: {} } });
      await db.collection("notify_outbox").createIndexes([{ key: { status: 1, nextAttemptAt: 1 }, name: "notify_outbox_due_idx" }]);
    },
    async down() {
      // additive only — nothing to undo
    },
  },
  {
    name: "2026_11_28_008_staff_password_reset",
    async up() {
      // Schemaless: `resetFor` is an optional field on staff_invites; documents without it read as join invites.
    },
    async down() {
      // additive only — nothing to undo
    },
  },
  {
    name: "2026_11_28_009_app_settings",
    async up(db) {
      // Admin → Settings: _id is the overridden environment variable; `value` is sealed (AES-256-GCM).
      await ensureCollection(db, "app_settings");
    },
    async down(db) {
      if (await db.listCollections({ name: "app_settings" }, { nameOnly: true }).hasNext()) await db.collection("app_settings").drop();
    },
  },
  {
    name: "2026_11_28_010_providers",
    async up(db) {
      // Admin-managed providers (SMS first): sealed document; at most one active per kind.
      await ensureCollection(db, "providers");
      await db.collection("providers").createIndexes([{ key: { kind: 1, active: 1 }, name: "providers_one_active_uq", unique: true, partialFilterExpression: { active: true } }]);
    },
    async down(db) {
      if (await db.listCollections({ name: "providers" }, { nameOnly: true }).hasNext()) await db.collection("providers").drop();
    },
  },
  {
    name: "2026_11_29_011_media_storage_key",
    async up() {
      // Schemaless: `storageKey` is an optional field on product_media; documents without it keep their bytes.
    },
    async down() {
      // additive only — nothing to undo
    },
  },
  {
    name: "2026_11_29_012_customer_identities",
    async up(db) {
      // Google / Facebook sign-in links; _id = "<provider>|<subject>" (one social account → one customer).
      await ensureCollection(db, "customer_identities");
      await db.collection("customer_identities").createIndexes([{ key: { customerId: 1 }, name: "customer_identities_customer_idx" }]);
    },
    async down(db) {
      if (await db.listCollections({ name: "customer_identities" }, { nameOnly: true }).hasNext()) await db.collection("customer_identities").drop();
    },
  },
  {
    name: "2026_11_30_013_customer_email_verified",
    async up() {
      // Schemaless: `emailVerifiedAt` is optional on customers; documents without it read as not verified.
    },
    async down() {
      // additive only — nothing to undo
    },
  },
  {
    name: "2026_11_30_014_address_details",
    async up() {
      // Schemaless: addresses are embedded; the new fields are optional and read as empty / false / no pin.
    },
    async down() {
      // additive only — nothing to undo
    },
  },
  {
    name: "2026_11_30_015_customer_submissions",
    async up(db) {
      await ensureCollection(db, "customer_submissions");
      await db.collection("customer_submissions").createIndexes([
        { key: { uniqueKey: 1 }, name: "customer_submissions_unique_uq", unique: true, partialFilterExpression: { uniqueKey: { $type: "string" } } },
        { key: { kind: 1, status: 1, createdAt: -1 }, name: "customer_submissions_queue_idx" },
        { key: { customerId: 1, kind: 1 }, name: "customer_submissions_customer_idx" },
      ]);
    },
    async down(db) {
      if (await db.listCollections({ name: "customer_submissions" }, { nameOnly: true }).hasNext()) await db.collection("customer_submissions").drop();
    },
  },
  {
    name: "2026_12_01_016_customer_login",
    async up(db) {
      // Email sign-in: UNIQUE verified sign-in email (partial: only documents that have one), and passwords in their
      // own collection. Phoneless accounts hold `phone: "none:<id>"`, so the existing phone index stays as it is.
      await db.collection("customers").createIndex({ login_email: 1 }, { name: "customers_login_email_uq", unique: true, partialFilterExpression: { login_email: { $type: "string" } } });
      await ensureCollection(db, "customer_credentials");
      // Backfill: an already-verified email becomes the sign-in email; a duplicate address is skipped (first verified wins).
      const customers = db.collection<{ _id: string; email?: string | null; emailVerifiedAt?: Date | null; erased_at?: Date | null; login_email?: string | null }>("customers");
      const cursor = customers.find({ emailVerifiedAt: { $type: "date" }, email: { $type: "string" }, erased_at: null, login_email: { $exists: false } }).sort({ emailVerifiedAt: 1 });
      for await (const d of cursor) {
        try {
          await customers.updateOne({ _id: d._id, login_email: { $exists: false } }, { $set: { login_email: d.email!.trim().toLowerCase() } });
        } catch (e) {
          if ((e as { code?: number }).code !== 11000) throw e;
        }
      }
    },
    async down(db) {
      if (await db.listCollections({ name: "customer_credentials" }, { nameOnly: true }).hasNext()) await db.collection("customer_credentials").drop();
      await db.collection("customers").dropIndex("customers_login_email_uq").catch(() => undefined);
      await db.collection("customers").updateMany({}, { $unset: { login_email: "" } });
    },
  },
  {
    name: "2026_12_02_017_locations",
    async up(db) {
      // OMNI-M0 (LOC-01): the same UNIQUE rules as SQL — code and slug.
      await ensureCollection(db, "locations");
      await db.collection("locations").createIndexes([
        { key: { code: 1 }, name: "locations_code_uq", unique: true },
        { key: { slug: 1 }, name: "locations_slug_uq", unique: true },
        { key: { showOnLocator: 1, status: 1 }, name: "locations_public_idx" },
      ]);
    },
    async down(db) {
      if (await db.listCollections({ name: "locations" }, { nameOnly: true }).hasNext()) await db.collection("locations").drop();
    },
  },
  {
    name: "2026_12_03_018_stock_by_location",
    async up(db) {
      // OMNI-M0 INV-01: levels keyed `<location>::<product>::<size>`; movements keyed by their unique ref.
      await ensureCollection(db, "stock_levels");
      await ensureCollection(db, "stock_movements");
      await db.collection("stock_levels").createIndexes([{ key: { product_id: 1 }, name: "stock_levels_product_idx" }]);
      await db.collection("stock_movements").createIndexes([
        { key: { location_code: 1, product_id: 1, size: 1, created_at: -1 }, name: "stock_movements_sku_idx" },
        { key: { created_at: -1 }, name: "stock_movements_created_idx" },
      ]);
      // Copy the single pool into WH-01 (insert-if-absent: re-running never overwrites a level that has moved on).
      const at = new Date();
      for await (const d of db.collection<{ _id: string; product_id: string; size: string; on_hand: number }>("inventory_skus").find()) {
        const onHand = Math.max(0, d.on_hand);
        const r = await db.collection<{ _id: string }>("stock_levels").updateOne(
          { _id: `WH-01::${d.product_id}::${d.size}` },
          { $setOnInsert: { location_code: "WH-01", product_id: d.product_id, size: d.size, on_hand: onHand, v: 0 } },
          { upsert: true },
        );
        if (r.upsertedCount !== 1) continue;
        await db
          .collection<{ _id: string; [k: string]: unknown }>("stock_movements")
          .insertOne({ _id: `opening:WH-01:${d.product_id}:${d.size}`, location_code: "WH-01", product_id: d.product_id, size: d.size, delta: onHand, on_hand_after: onHand, reason: "opening", actor: null, note: "Copied from the single stock pool (INV-01)", created_at: at })
          .catch((e: { code?: number }) => {
            if (e.code !== 11000) throw e;
          });
      }
    },
    async down(db) {
      for (const name of ["stock_movements", "stock_levels"]) if (await db.listCollections({ name }, { nameOnly: true }).hasNext()) await db.collection(name).drop();
    },
  },
  {
    name: "2026_12_04_019_stock_transfers",
    async up(db) {
      // OMNI-M2 INV-05: same UNIQUE number and filters as SQL.
      await ensureCollection(db, "stock_transfers");
      await db.collection("stock_transfers").createIndexes([
        { key: { number: 1 }, name: "stock_transfers_number_uq", unique: true },
        { key: { status: 1, createdAt: -1 }, name: "stock_transfers_status_idx" },
        { key: { fromCode: 1, createdAt: -1 }, name: "stock_transfers_from_idx" },
        { key: { toCode: 1, createdAt: -1 }, name: "stock_transfers_to_idx" },
      ]);
    },
    async down(db) {
      if (await db.listCollections({ name: "stock_transfers" }, { nameOnly: true }).hasNext()) await db.collection("stock_transfers").drop();
    },
  },
  {
    name: "2026_12_05_020_product_codes",
    async up(db) {
      // CODE-M0: `_id` = the code (unique by construction); the same backfill rules as SQL.
      await ensureCollection(db, "product_codes");
      await db.collection("product_codes").createIndexes([{ key: { productId: 1 }, name: "product_codes_product_idx" }]);
      type Rec = { _id: string; id: string; sku: string; version: number; updatedAt: string; sizes: { label: string; sku?: string; barcode?: string }[] };
      const products = db.collection<Rec>("products");
      const codes = db.collection<{ _id: string; productId: string; [k: string]: unknown }>("product_codes");
      for await (const rec of products.find().sort({ _id: 1 })) {
        let changed = 0;
        for (const s of rec.sizes) {
          if (s.sku) continue;
          const sku = `${rec.sku}-${normaliseSize(s.label)}`;
          if (sku.length > 40 || !SKU_RE.test(sku)) continue;
          s.sku = sku;
          changed++;
        }
        if (changed) await products.updateOne({ _id: rec._id, version: rec.version }, { $set: { sizes: rec.sizes, version: rec.version + 1, updatedAt: new Date().toISOString() } });
        const now = new Date();
        for (const c of recordCodes({ id: rec._id, sku: rec.sku, sizes: rec.sizes })) {
          const owner = await codes.findOne({ _id: c.code });
          if (owner && owner.productId !== rec._id) throw new Error(`product_codes backfill stopped: code ${c.code} is on ${owner.productId} and ${rec._id}.`);
          if (!owner) await codes.insertOne({ _id: c.code, kind: c.kind, productId: rec._id, size: c.size, status: "active", lockedAt: null, createdAt: now, updatedAt: now });
        }
      }
    },
    async down(db) {
      if (await db.listCollections({ name: "product_codes" }, { nameOnly: true }).hasNext()) await db.collection("product_codes").drop();
    },
  },
  {
    name: "2026_12_06_021_label_jobs",
    async up(db) {
      await ensureCollection(db, "label_jobs");
      await db.collection("label_jobs").createIndexes([
        { key: { actor: 1, createdAt: -1 }, name: "label_jobs_actor_idx" },
        { key: { createdAt: -1 }, name: "label_jobs_created_idx" },
      ]);
    },
    async down(db) {
      if (await db.listCollections({ name: "label_jobs" }, { nameOnly: true }).hasNext()) await db.collection("label_jobs").drop();
    },
  },
  {
    name: "2026_12_07_022_pos_auth",
    async up(db) {
      for (const n of ["pos_staff", "pos_devices", "pos_sessions"]) await ensureCollection(db, n);
      await db.collection("pos_devices").createIndexes([
        { key: { credentialHash: 1 }, name: "pos_devices_credential_uq", unique: true, partialFilterExpression: { credentialHash: { $type: "string" } } },
        { key: { pairingHash: 1 }, name: "pos_devices_pairing_uq", unique: true, partialFilterExpression: { pairingHash: { $type: "string" } } },
        { key: { storeCode: 1 }, name: "pos_devices_store_idx" },
      ]);
      await db.collection("pos_sessions").createIndexes([
        { key: { staffId: 1 }, name: "pos_sessions_staff_idx" },
        { key: { deviceId: 1 }, name: "pos_sessions_device_idx" },
        // Expired sessions are removed by MongoDB itself (TTL index on a Date field).
        { key: { expiresAtDate: 1 }, name: "pos_sessions_ttl", expireAfterSeconds: 0 },
      ]);
    },
    async down(db) {
      for (const n of ["pos_sessions", "pos_devices", "pos_staff"]) if (await db.listCollections({ name: n }, { nameOnly: true }).hasNext()) await db.collection(n).drop();
    },
  },
  {
    name: "2026_12_08_023_pos_shifts",
    async up(db) {
      await ensureCollection(db, "pos_shifts");
      await db.collection("pos_shifts").createIndexes([
        { key: { openDevice: 1 }, name: "pos_shifts_open_uq", unique: true, partialFilterExpression: { openDevice: { $type: "string" } } },
        { key: { storeCode: 1, businessDate: 1 }, name: "pos_shifts_store_idx" },
        { key: { deviceId: 1, "close.at": -1 }, name: "pos_shifts_device_idx" },
      ]);
    },
    async down(db) {
      if (await db.listCollections({ name: "pos_shifts" }, { nameOnly: true }).hasNext()) await db.collection("pos_shifts").drop();
    },
  },
  {
    name: "2026_12_09_024_pos_sales",
    async up(db) {
      await ensureCollection(db, "pos_sales");
      await db.collection("pos_sales").createIndexes([
        { key: { number: 1 }, name: "pos_sales_number_uq", unique: true },
        { key: { deviceId: 1, key: 1 }, name: "pos_sales_key_uq", unique: true },
        { key: { storeCode: 1, businessDate: 1 }, name: "pos_sales_store_idx" },
        { key: { shiftId: 1 }, name: "pos_sales_shift_idx" },
      ]);
    },
    async down(db) {
      if (await db.listCollections({ name: "pos_sales" }, { nameOnly: true }).hasNext()) await db.collection("pos_sales").drop();
    },
  },
  {
    name: "2026_12_10_025_pos_payments_deposits",
    async up(db) {
      await ensureCollection(db, "pos_payments");
      await db.collection("pos_payments").createIndexes([
        { key: { paymentId: 1 }, name: "pos_payments_payment_uq", unique: true },
        { key: { deviceId: 1, key: 1 }, name: "pos_payments_key_idx" },
        { key: { storeCode: 1, status: 1 }, name: "pos_payments_store_idx" },
      ]);
      await ensureCollection(db, "pos_deposits");
      await db.collection("pos_deposits").createIndexes([
        { key: { storeCode: 1, slipNo: 1 }, name: "pos_deposits_slip_uq", unique: true },
        { key: { storeCode: 1, businessDate: 1 }, name: "pos_deposits_store_idx" },
      ]);
    },
    async down(db) {
      for (const n of ["pos_deposits", "pos_payments"]) if (await db.listCollections({ name: n }, { nameOnly: true }).hasNext()) await db.collection(n).drop();
    },
  },
  {
    name: "2026_12_11_026_pos_sales_customer",
    async up(db) {
      await db.collection("pos_sales").createIndex({ "customer.id": 1 }, { name: "pos_sales_customer_idx", sparse: true });
    },
    async down(db) {
      if (await db.listCollections({ name: "pos_sales" }, { nameOnly: true }).hasNext()) await db.collection("pos_sales").dropIndex("pos_sales_customer_idx").catch(() => undefined);
    },
  },
  {
    name: "2026_12_12_027_pos_returns",
    async up(db) {
      await ensureCollection(db, "pos_returns");
      await db.collection("pos_returns").createIndexes([
        { key: { number: 1 }, name: "pos_returns_number_uq", unique: true },
        { key: { deviceId: 1, key: 1 }, name: "pos_returns_key_uq", unique: true },
        { key: { saleId: 1 }, name: "pos_returns_sale_idx" },
        { key: { storeCode: 1, businessDate: 1 }, name: "pos_returns_store_idx" },
      ]);
    },
    async down(db) {
      if (await db.listCollections({ name: "pos_returns" }, { nameOnly: true }).hasNext()) await db.collection("pos_returns").drop();
    },
  },
  {
    name: "2026_12_13_028_lookbook_counts",
    async up(db) {
      // LB-D4: _id = "place|look|kind" is the unique key; an index for per-place reads and the "since" sort.
      await ensureCollection(db, "lookbook_counts");
      await db.collection("lookbook_counts").createIndexes([
        { key: { place: 1 }, name: "lookbook_counts_place_idx" },
        { key: { createdAt: 1 }, name: "lookbook_counts_created_idx" },
      ]);
    },
    async down(db) {
      if (await db.listCollections({ name: "lookbook_counts" }, { nameOnly: true }).hasNext()) await db.collection("lookbook_counts").drop();
    },
  },
  {
    name: "2026_12_14_029_pos_attendance",
    async up(db) {
      await ensureCollection(db, "pos_attendance");
      await db.collection("pos_attendance").createIndexes([
        { key: { openStaff: 1 }, name: "pos_attendance_open_uq", unique: true, partialFilterExpression: { openStaff: { $type: "string" } } },
        { key: { storeCode: 1, day: 1 }, name: "pos_attendance_store_idx" },
        { key: { staffId: 1, day: 1 }, name: "pos_attendance_staff_idx" },
      ]);
    },
    async down(db) {
      if (await db.listCollections({ name: "pos_attendance" }, { nameOnly: true }).hasNext()) await db.collection("pos_attendance").drop();
    },
  },
  {
    name: "2026_12_15_030_pos_displays",
    async up(db) {
      await ensureCollection(db, "pos_displays");
      await db.collection("pos_displays").createIndexes([
        { key: { credentialHash: 1 }, name: "pos_displays_credential_uq", unique: true, partialFilterExpression: { credentialHash: { $type: "string" } } },
        { key: { pairingHash: 1 }, name: "pos_displays_pairing_uq", unique: true, partialFilterExpression: { pairingHash: { $type: "string" } } },
        { key: { deviceId: 1, createdAt: 1 }, name: "pos_displays_device_idx" },
        { key: { storeCode: 1, createdAt: -1 }, name: "pos_displays_store_idx" },
      ]);
    },
    async down(db) {
      if (await db.listCollections({ name: "pos_displays" }, { nameOnly: true }).hasNext()) await db.collection("pos_displays").drop();
    },
  },
  {
    name: "2026_12_16_031_orders_pickup_store",
    async up(db) {
      await db.collection("orders").createIndex({ "collect.storeCode": 1, status: 1, fulfilment: 1, createdAt: 1 }, { name: "orders_pickup_idx", partialFilterExpression: { "collect.storeCode": { $type: "string" } } });
    },
    async down(db) {
      if (await db.listCollections({ name: "orders" }, { nameOnly: true }).hasNext()) {
        const names = (await db.collection("orders").indexes()).map((i) => i.name);
        if (names.includes("orders_pickup_idx")) await db.collection("orders").dropIndex("orders_pickup_idx");
      }
    },
  },
  {
    name: "2026_12_17_032_pos_offline",
    async up(db) {
      await ensureCollection(db, "pos_offline_series");
      await db.collection("pos_offline_series").createIndexes([{ key: { prefix: 1 }, name: "pos_offline_series_prefix_uq", unique: true }]);
      await ensureCollection(db, "pos_offline_packs");
      await db.collection("pos_offline_packs").createIndexes([
        { key: { openDevice: 1 }, name: "pos_offline_packs_open_uq", unique: true, partialFilterExpression: { openDevice: { $type: "string" } } },
        { key: { deviceId: 1, issuedAt: -1 }, name: "pos_offline_packs_device_idx" },
        { key: { storeCode: 1, issuedAt: -1 }, name: "pos_offline_packs_store_idx" },
      ]);
    },
    async down(db) {
      for (const n of ["pos_offline_packs", "pos_offline_series"]) if (await db.listCollections({ name: n }, { nameOnly: true }).hasNext()) await db.collection(n).drop();
    },
  },
];
