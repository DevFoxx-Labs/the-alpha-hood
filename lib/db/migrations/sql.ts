import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";
import type { Driver } from "../config.ts";
import { normaliseSize, recordCodes, SKU_RE } from "../../codes/format.ts";

/**
 * SQL migrations, shared by MySQL 8 and PostgreSQL. Rules (database-safety): additive only, `IF NOT EXISTS`
 * (idempotent / resumable), reversible `down()` (local _dev/_test only — guarded by the runner), never edit a
 * migration once it has run anywhere shared: add a new one. InnoDB + utf8mb4 on MySQL.
 */
type AnyDb = Kysely<unknown>;

// Engine-specific column types.
const t = (d: Driver) => ({
  ts: d === "postgres" ? sql`timestamptz(3)` : sql`datetime(3)`,
  json: d === "postgres" ? sql`jsonb` : sql`json`,
  bool: d === "postgres" ? sql`boolean` : sql`tinyint(1)`,
  falseDefault: d === "postgres" ? sql`false` : sql`0`,
});

const mysqlTable = (d: Driver) => (d === "mysql" ? sql`ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci` : sql``);

async function createIndex(db: AnyDb, d: Driver, name: string, table: string, cols: string[], unique = false) {
  if (d === "postgres") {
    await db.schema.createIndex(name).ifNotExists().on(table).columns(cols).$call((b) => (unique ? b.unique() : b)).execute();
    return;
  }
  // MySQL has no CREATE INDEX IF NOT EXISTS: check information_schema first (idempotent re-run).
  const exists = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = ${table} AND index_name = ${name}`.execute(db);
  if (Number(exists.rows[0]?.n ?? 0) > 0) return;
  await db.schema.createIndex(name).on(table).columns(cols).$call((b) => (unique ? b.unique() : b)).execute();
}

async function hasColumn(db: AnyDb, d: Driver, table: string, column: string): Promise<boolean> {
  const r =
    d === "postgres"
      ? await sql<{ n: number }>`SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_name = ${table} AND column_name = ${column}`.execute(db)
      : await sql<{ n: number }>`SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ${table} AND column_name = ${column}`.execute(db);
  return Number(r.rows[0]?.n ?? 0) > 0;
}

export function sqlMigrations(d: Driver): Record<string, Migration> {
  const c = t(d);
  return {
    "2026_11_26_001_core_identity": {
      async up(db: AnyDb) {
        // DPDP consent ledger — append-only (no update/delete in the app; erasure is its own audited job).
        await db.schema
          .createTable("consent_records")
          .ifNotExists()
          .addColumn("id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("user_id", "varchar(64)")
          .addColumn("visitor_id", "varchar(64)")
          .addColumn("subscriber_id", "varchar(64)")
          .addColumn("purpose", "varchar(40)", (col) => col.notNull())
          .addColumn("status", "varchar(16)", (col) => col.notNull())
          .addColumn("method", "varchar(24)", (col) => col.notNull())
          .addColumn("source", "varchar(12)", (col) => col.notNull())
          .addColumn("notice_version", "varchar(200)", (col) => col.notNull())
          .addColumn("ip_address", "varchar(45)", (col) => col.notNull())
          .addColumn("user_agent", "varchar(300)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "consent_records_user_idx", "consent_records", ["user_id", "created_at"]);
        await createIndex(db, d, "consent_records_visitor_idx", "consent_records", ["visitor_id", "created_at"]);
        await createIndex(db, d, "consent_records_subscriber_idx", "consent_records", ["subscriber_id", "created_at"]);

        await db.schema
          .createTable("customers")
          .ifNotExists()
          .addColumn("id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("phone", "varchar(64)", (col) => col.notNull().unique())
          .addColumn("name", "varchar(80)")
          .addColumn("email", "varchar(254)")
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("order_count", "integer", (col) => col.notNull().defaultTo(0))
          .addColumn("coupon_uses", c.json, (col) => col.notNull())
          .addColumn("cod_blocked", c.bool, (col) => col.notNull().defaultTo(c.falseDefault))
          .addColumn("rto_count", "integer", (col) => col.notNull().defaultTo(0))
          .addColumn("erased_at", c.ts)
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "customers_created_idx", "customers", ["created_at"]);

        await db.schema
          .createTable("customer_addresses")
          .ifNotExists()
          .addColumn("id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("customer_id", "varchar(64)", (col) => col.notNull().references("customers.id").onDelete("cascade"))
          .addColumn("position", "integer", (col) => col.notNull())
          .addColumn("name", "varchar(80)", (col) => col.notNull())
          .addColumn("phone", "varchar(16)", (col) => col.notNull())
          .addColumn("pincode", "varchar(6)", (col) => col.notNull())
          .addColumn("line1", "varchar(160)", (col) => col.notNull())
          .addColumn("line2", "varchar(160)", (col) => col.notNull())
          .addColumn("landmark", "varchar(120)", (col) => col.notNull())
          .addColumn("city", "varchar(80)", (col) => col.notNull())
          .addColumn("state", "varchar(60)", (col) => col.notNull())
          .addColumn("type", "varchar(10)", (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "customer_addresses_customer_idx", "customer_addresses", ["customer_id", "position"]);

        // Sessions: only the SHA-256 of the token is stored (a leaked table can't be replayed).
        await db.schema
          .createTable("sessions")
          .ifNotExists()
          .addColumn("token_hash", "char(64)", (col) => col.primaryKey())
          .addColumn("customer_id", "varchar(64)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("expires_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "sessions_customer_idx", "sessions", ["customer_id"]);
        await createIndex(db, d, "sessions_expires_idx", "sessions", ["expires_at"]);

        // OTP: only an HMAC of the code; attempts/used changed by conditional updates (no double use).
        await db.schema
          .createTable("otp_challenges")
          .ifNotExists()
          .addColumn("id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("phone", "varchar(16)", (col) => col.notNull())
          .addColumn("code_hash", "char(64)", (col) => col.notNull())
          .addColumn("expires_at", c.ts, (col) => col.notNull())
          .addColumn("attempts", "integer", (col) => col.notNull().defaultTo(0))
          .addColumn("used", c.bool, (col) => col.notNull().defaultTo(c.falseDefault))
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "otp_challenges_phone_idx", "otp_challenges", ["phone"]);

        await db.schema
          .createTable("otp_sends")
          .ifNotExists()
          .addColumn("id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("phone", "varchar(16)", (col) => col.notNull())
          .addColumn("sent_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "otp_sends_phone_idx", "otp_sends", ["phone", "sent_at"]);
      },
      async down(db: AnyDb) {
        for (const table of ["otp_sends", "otp_challenges", "sessions", "customer_addresses", "customers", "consent_records"]) {
          await db.schema.dropTable(table).ifExists().execute();
        }
      },
    },

    "2026_11_26_002_money": {
      async up(db: AnyDb) {
        const table = (name: string) => db.schema.createTable(name).ifNotExists();
        const end = mysqlTable(d);

        // Distributed mutex (replaces the in-process KeyedLock when a database is configured).
        await table("app_locks")
          .addColumn("lock_key", "varchar(190)", (col) => col.primaryKey())
          .addColumn("owner", "varchar(64)", (col) => col.notNull())
          .addColumn("expires_at", c.ts, (col) => col.notNull())
          .modifyEnd(end)
          .execute();

        // "Seen once" markers: processed webhook events, restock references … (UNIQUE = idempotency).
        await table("markers")
          .addColumn("namespace", "varchar(40)", (col) => col.notNull())
          .addColumn("marker_key", "varchar(190)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addPrimaryKeyConstraint("markers_pk", ["namespace", "marker_key"])
          .modifyEnd(end)
          .execute();

        // Gap-free counters (GST invoice series per financial year).
        await table("counters")
          .addColumn("name", "varchar(100)", (col) => col.primaryKey())
          .addColumn("value", "bigint", (col) => col.notNull())
          .modifyEnd(end)
          .execute();

        await table("carts")
          .addColumn("id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("doc", c.json, (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .modifyEnd(end)
          .execute();

        // Orders: indexed columns for every lookup + the full order document (JSON).
        await table("orders")
          .addColumn("number", "varchar(32)", (col) => col.primaryKey())
          .addColumn("id", "varchar(64)", (col) => col.notNull().unique())
          .addColumn("customer_id", "varchar(64)", (col) => col.notNull())
          .addColumn("status", "varchar(24)", (col) => col.notNull())
          .addColumn("idempotency_key", "varchar(100)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("doc", c.json, (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "orders_idem_uq", "orders", ["customer_id", "idempotency_key"], true);
        await createIndex(db, d, "orders_customer_idx", "orders", ["customer_id", "created_at"]);
        await createIndex(db, d, "orders_status_idx", "orders", ["status"]);
        await createIndex(db, d, "orders_created_idx", "orders", ["created_at"]);

        // One order per gateway payment id (UNIQUE) — a payment can never be attached to two orders.
        await table("order_payments")
          .addColumn("payment_id", "varchar(100)", (col) => col.primaryKey())
          .addColumn("order_number", "varchar(32)", (col) => col.notNull().references("orders.number").onDelete("restrict"))
          .modifyEnd(end)
          .execute();

        await table("inventory_skus")
          .addColumn("product_id", "varchar(64)", (col) => col.notNull())
          .addColumn("size", "varchar(16)", (col) => col.notNull())
          .addColumn("on_hand", "integer", (col) => col.notNull())
          .addPrimaryKeyConstraint("inventory_skus_pk", ["product_id", "size"])
          .modifyEnd(end)
          .execute();

        await table("inventory_reservations")
          .addColumn("reference", "varchar(100)", (col) => col.primaryKey())
          .addColumn("state", "varchar(12)", (col) => col.notNull())
          .addColumn("expires_at", c.ts, (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await table("inventory_reservation_items")
          .addColumn("reference", "varchar(100)", (col) => col.notNull().references("inventory_reservations.reference").onDelete("cascade"))
          .addColumn("product_id", "varchar(64)", (col) => col.notNull())
          .addColumn("size", "varchar(16)", (col) => col.notNull())
          .addColumn("quantity", "integer", (col) => col.notNull())
          .addPrimaryKeyConstraint("inventory_reservation_items_pk", ["reference", "product_id", "size"])
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "inventory_res_items_sku_idx", "inventory_reservation_items", ["product_id", "size"]);

        // Append-only money ledgers (store credit, Hood Coins, gift cards): UNIQUE(ledger, reference) makes every
        // credit / debit idempotent; the owner balance row is locked to keep balances from going negative.
        await table("ledger_owners")
          .addColumn("ledger", "varchar(20)", (col) => col.notNull())
          .addColumn("owner", "varchar(100)", (col) => col.notNull())
          .addColumn("balance", "bigint", (col) => col.notNull())
          .addPrimaryKeyConstraint("ledger_owners_pk", ["ledger", "owner"])
          .modifyEnd(end)
          .execute();
        await table("ledger_entries")
          .addColumn("id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("ledger", "varchar(20)", (col) => col.notNull())
          .addColumn("owner", "varchar(100)", (col) => col.notNull())
          .addColumn("amount", "bigint", (col) => col.notNull())
          .addColumn("reference", "varchar(190)", (col) => col.notNull())
          .addColumn("meta", c.json, (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "ledger_entries_ref_uq", "ledger_entries", ["ledger", "reference"], true);
        await createIndex(db, d, "ledger_entries_owner_idx", "ledger_entries", ["ledger", "owner", "created_at"]);

        await table("loyalty_members")
          .addColumn("customer_id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("joined_at", c.ts, (col) => col.notNull())
          .addColumn("referral_code", "varchar(16)", (col) => col.notNull().unique())
          .addColumn("visitor_id", "varchar(64)")
          .modifyEnd(end)
          .execute();
        await table("loyalty_referrals")
          .addColumn("order_number", "varchar(32)", (col) => col.primaryKey())
          .addColumn("code", "varchar(16)", (col) => col.notNull())
          .addColumn("referrer_id", "varchar(64)", (col) => col.notNull())
          .addColumn("friend_id", "varchar(64)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "loyalty_referrals_referrer_idx", "loyalty_referrals", ["referrer_id"]);

        // Gift cards: only the SHA-256 of the code is stored.
        await table("gift_cards")
          .addColumn("hash", "char(64)", (col) => col.primaryKey())
          .addColumn("last4", "varchar(4)", (col) => col.notNull())
          .addColumn("initial", "integer", (col) => col.notNull())
          .addColumn("issued_at", c.ts, (col) => col.notNull())
          .addColumn("expires_at", c.ts, (col) => col.notNull())
          .addColumn("issued_by", "varchar(254)", (col) => col.notNull())
          .addColumn("note", "varchar(200)", (col) => col.notNull())
          .addColumn("disabled", c.bool, (col) => col.notNull().defaultTo(c.falseDefault))
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "gift_cards_issued_idx", "gift_cards", ["issued_at"]);
      },
      async down(db: AnyDb) {
        for (const t of [
          "gift_cards",
          "loyalty_referrals",
          "loyalty_members",
          "ledger_entries",
          "ledger_owners",
          "inventory_reservation_items",
          "inventory_reservations",
          "inventory_skus",
          "order_payments",
          "orders",
          "carts",
          "counters",
          "markers",
          "app_locks",
        ]) {
          await db.schema.dropTable(t).ifExists().execute();
        }
      },
    },

    "2026_11_26_003_aftersales": {
      async up(db: AnyDb) {
        const table = (name: string) => db.schema.createTable(name).ifNotExists();
        const end = mysqlTable(d);
        const blob = d === "postgres" ? sql`bytea` : sql`mediumblob`; // ≤ 16 MB; photos are capped at 5 MB

        // Returns: indexed lookup columns + the full request document; updates under FOR UPDATE.
        await table("returns")
          .addColumn("number", "varchar(32)", (col) => col.primaryKey())
          .addColumn("order_number", "varchar(32)", (col) => col.notNull())
          .addColumn("customer_id", "varchar(64)", (col) => col.notNull())
          .addColumn("status", "varchar(24)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("doc", c.json, (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "returns_order_idx", "returns", ["order_number"]);
        await createIndex(db, d, "returns_customer_idx", "returns", ["customer_id", "created_at"]);
        await createIndex(db, d, "returns_created_idx", "returns", ["created_at"]);

        // Return photos (private): EXIF already stripped before insert; only reachable through an owner check.
        await table("return_photos")
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("owner_id", "varchar(64)", (col) => col.notNull())
          .addColumn("type", "varchar(16)", (col) => col.notNull())
          .addColumn("bytes", blob, (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("attached_to", "varchar(32)")
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "return_photos_owner_idx", "return_photos", ["owner_id", "created_at"]);

        // DPDP grievance inbox: requests are compliance records (kept; not erased with the account).
        await table("privacy_requests")
          .addColumn("reference", "varchar(16)", (col) => col.primaryKey())
          .addColumn("type", "varchar(32)", (col) => col.notNull())
          .addColumn("contact", "varchar(254)", (col) => col.notNull())
          .addColumn("status", "varchar(16)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("doc", c.json, (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "privacy_requests_contact_idx", "privacy_requests", ["contact", "created_at"]);
        await createIndex(db, d, "privacy_requests_created_idx", "privacy_requests", ["created_at"]);

        // Newsletter: one current subscriber per (channel, contact) — UNIQUE, so racing sign-ups can't duplicate.
        await table("newsletter_subscribers")
          .addColumn("id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("channel", "varchar(10)", (col) => col.notNull())
          .addColumn("contact", "varchar(254)", (col) => col.notNull())
          .addColumn("status", "varchar(24)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "newsletter_contact_uq", "newsletter_subscribers", ["channel", "contact"], true);
      },
      async down(db: AnyDb) {
        for (const t of ["newsletter_subscribers", "privacy_requests", "return_photos", "returns"]) {
          await db.schema.dropTable(t).ifExists().execute();
        }
      },
    },

    "2026_11_26_004_catalog": {
      async up(db: AnyDb) {
        const table = (name: string) => db.schema.createTable(name).ifNotExists();
        const end = mysqlTable(d);

        // Products: indexed / UNIQUE columns + the full product document; edits are version-checked.
        await table("products")
          .addColumn("id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("handle", "varchar(120)", (col) => col.notNull().unique())
          .addColumn("sku", "varchar(40)", (col) => col.notNull().unique())
          .addColumn("style_id", "varchar(64)", (col) => col.notNull())
          .addColumn("category", "varchar(64)", (col) => col.notNull())
          .addColumn("status", "varchar(12)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          .addColumn("doc", c.json, (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "products_status_idx", "products", ["status"]);
        await createIndex(db, d, "products_style_idx", "products", ["style_id"]);

        // Category tree, homepage rail and collection rules (one versioned document).
        await table("catalog_documents")
          .addColumn("name", "varchar(40)", (col) => col.primaryKey())
          .addColumn("doc", c.json, (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .modifyEnd(end)
          .execute();

        await table("reviews")
          .addColumn("id", "varchar(80)", (col) => col.primaryKey())
          .addColumn("style_id", "varchar(64)", (col) => col.notNull())
          .addColumn("category", "varchar(64)", (col) => col.notNull())
          .addColumn("rating", "integer", (col) => col.notNull())
          .addColumn("helpful", "integer", (col) => col.notNull().defaultTo(0))
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("doc", c.json, (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "reviews_style_idx", "reviews", ["style_id"]);
        await createIndex(db, d, "reviews_category_idx", "reviews", ["category"]);

        // One helpful vote per (review, voter): the PK makes a second vote fail.
        await table("review_votes")
          .addColumn("review_id", "varchar(80)", (col) => col.notNull().references("reviews.id").onDelete("cascade"))
          .addColumn("voter_id", "varchar(64)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addPrimaryKeyConstraint("review_votes_pk", ["review_id", "voter_id"])
          .modifyEnd(end)
          .execute();
      },
      async down(db: AnyDb) {
        for (const t of ["review_votes", "reviews", "catalog_documents", "products"]) await db.schema.dropTable(t).ifExists().execute();
      },
    },

    "2026_11_26_005_admin_growth": {
      async up(db: AnyDb) {
        const table = (name: string) => db.schema.createTable(name).ifNotExists();
        const end = mysqlTable(d);

        // Staff: UNIQUE email; TOTP secret stored sealed (AES-256-GCM, lib/db/secret-box.ts).
        await table("staff")
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("email", "varchar(254)", (col) => col.notNull().unique())
          .addColumn("name", "varchar(80)", (col) => col.notNull())
          .addColumn("role", "varchar(24)", (col) => col.notNull())
          .addColumn("password_hash", "varchar(300)")
          .addColumn("totp_secret_sealed", "varchar(300)")
          .addColumn("totp_enabled", c.bool, (col) => col.notNull().defaultTo(c.falseDefault))
          .addColumn("last_totp_step", "bigint", (col) => col.notNull().defaultTo(-1))
          .addColumn("disabled", c.bool, (col) => col.notNull().defaultTo(c.falseDefault))
          .addColumn("failed_logins", "integer", (col) => col.notNull().defaultTo(0))
          .addColumn("locked_until", "bigint", (col) => col.notNull().defaultTo(0))
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("last_login_at", c.ts)
          .modifyEnd(end)
          .execute();

        await table("staff_invites")
          .addColumn("token_hash", "char(64)", (col) => col.primaryKey())
          .addColumn("email", "varchar(254)", (col) => col.notNull())
          .addColumn("name", "varchar(80)", (col) => col.notNull())
          .addColumn("role", "varchar(24)", (col) => col.notNull())
          .addColumn("invited_by", "varchar(40)", (col) => col.notNull())
          .addColumn("expires_at", "bigint", (col) => col.notNull())
          .addColumn("used", c.bool, (col) => col.notNull().defaultTo(c.falseDefault))
          .modifyEnd(end)
          .execute();

        await table("staff_tickets")
          .addColumn("token_hash", "char(64)", (col) => col.primaryKey())
          .addColumn("staff_id", "varchar(40)", (col) => col.notNull())
          .addColumn("expires_at", "bigint", (col) => col.notNull())
          .addColumn("attempts", "integer", (col) => col.notNull().defaultTo(0))
          .addColumn("pending_secret_sealed", "varchar(300)")
          .modifyEnd(end)
          .execute();

        await table("staff_sessions")
          .addColumn("token_hash", "char(64)", (col) => col.primaryKey())
          .addColumn("staff_id", "varchar(40)", (col) => col.notNull())
          .addColumn("created_at", "bigint", (col) => col.notNull())
          .addColumn("last_seen", "bigint", (col) => col.notNull())
          .addColumn("expires_at", "bigint", (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "staff_sessions_staff_idx", "staff_sessions", ["staff_id"]);

        // Append-only audit log (no update / delete in the app).
        await table("audit_log")
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("at", c.ts, (col) => col.notNull())
          .addColumn("actor_id", "varchar(40)", (col) => col.notNull())
          .addColumn("actor_email", "varchar(254)", (col) => col.notNull())
          .addColumn("action", "varchar(60)", (col) => col.notNull())
          .addColumn("target", "varchar(190)", (col) => col.notNull())
          .addColumn("details", c.json, (col) => col.notNull())
          .addColumn("ip", "varchar(45)", (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "audit_log_at_idx", "audit_log", ["at"]);
        await createIndex(db, d, "audit_log_actor_idx", "audit_log", ["actor_id", "at"]);
        await createIndex(db, d, "audit_log_target_idx", "audit_log", ["target", "at"]);

        // Shared rate-limit windows; keys are SHA-256 hashes (no IPs / phone numbers stored).
        await table("rate_limits")
          .addColumn("key_hash", "char(64)", (col) => col.primaryKey())
          .addColumn("count", "integer", (col) => col.notNull())
          .addColumn("reset_at", "bigint", (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "rate_limits_reset_idx", "rate_limits", ["reset_at"]);

        await table("product_alerts")
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("customer_id", "varchar(64)", (col) => col.notNull())
          .addColumn("product_id", "varchar(64)", (col) => col.notNull())
          .addColumn("size", "varchar(16)")
          .addColumn("kind", "varchar(16)", (col) => col.notNull())
          .addColumn("price_at_set", "integer", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("fired_at", c.ts)
          // One open alert per (customer, product, kind, size): the app writes '' for "no size" in this key.
          .addColumn("open_key", "varchar(200)")
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "product_alerts_open_uq", "product_alerts", ["open_key"], true);
        await createIndex(db, d, "product_alerts_customer_idx", "product_alerts", ["customer_id"]);
        await createIndex(db, d, "product_alerts_product_idx", "product_alerts", ["product_id", "fired_at"]);

        await table("ugc_posts")
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("customer_id", "varchar(64)", (col) => col.notNull())
          .addColumn("status", "varchar(12)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("doc", c.json, (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "ugc_posts_status_idx", "ugc_posts", ["status", "created_at"]);
        await createIndex(db, d, "ugc_posts_customer_idx", "ugc_posts", ["customer_id"]);

        // Notification outbox: template + references only (no message bodies, no personal data).
        await table("notify_outbox")
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("customer_id", "varchar(64)", (col) => col.notNull())
          .addColumn("template", "varchar(40)", (col) => col.notNull())
          .addColumn("marketing", c.bool, (col) => col.notNull().defaultTo(c.falseDefault))
          .addColumn("status", "varchar(12)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("doc", c.json, (col) => col.notNull())
          .modifyEnd(end)
          .execute();
        await createIndex(db, d, "notify_outbox_customer_idx", "notify_outbox", ["customer_id", "created_at"]);
        await createIndex(db, d, "notify_outbox_status_idx", "notify_outbox", ["status", "created_at"]);

        await table("flow_checkouts")
          .addColumn("customer_id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("cart_id", "varchar(64)", (col) => col.notNull())
          .addColumn("started_at", "varchar(30)", (col) => col.notNull())
          .addColumn("sent_h1", c.bool, (col) => col.notNull().defaultTo(c.falseDefault))
          .addColumn("sent_h24", c.bool, (col) => col.notNull().defaultTo(c.falseDefault))
          .modifyEnd(end)
          .execute();
      },
      async down(db: AnyDb) {
        for (const t of ["flow_checkouts", "notify_outbox", "ugc_posts", "product_alerts", "rate_limits", "audit_log", "staff_sessions", "staff_tickets", "staff_invites", "staff"]) {
          await db.schema.dropTable(t).ifExists().execute();
        }
      },
    },

    "2026_11_27_006_switch_over": {
      async up(db: AnyDb) {
        const blob = d === "postgres" ? sql`bytea` : sql`mediumblob`; // ≤ 16 MB; photos are capped at 8 MB
        // Product photos: immutable, public (served from /api/media/<id>), metadata stripped before insert.
        await db.schema
          .createTable("product_media")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("type", "varchar(16)", (col) => col.notNull())
          .addColumn("width", "integer", (col) => col.notNull())
          .addColumn("height", "integer", (col) => col.notNull())
          .addColumn("bytes", blob, (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("created_by", "varchar(64)", (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        // Retention clean-up scans (cron sweep) by expiry column.
        await createIndex(db, d, "otp_challenges_expires_idx", "otp_challenges", ["expires_at"]);
        await createIndex(db, d, "otp_sends_sent_idx", "otp_sends", ["sent_at"]);
        await createIndex(db, d, "app_locks_expires_idx", "app_locks", ["expires_at"]);
        await createIndex(db, d, "inventory_res_expires_idx", "inventory_reservations", ["expires_at"]);
        await createIndex(db, d, "carts_updated_idx", "carts", ["updated_at"]);
        await createIndex(db, d, "return_photos_orphan_idx", "return_photos", ["attached_to", "created_at"]);
        await createIndex(db, d, "staff_tickets_expires_idx", "staff_tickets", ["expires_at"]);
        await createIndex(db, d, "staff_invites_expires_idx", "staff_invites", ["expires_at"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("product_media").ifExists().execute();
        for (const [t, i] of [["otp_challenges", "otp_challenges_expires_idx"], ["otp_sends", "otp_sends_sent_idx"], ["app_locks", "app_locks_expires_idx"], ["inventory_reservations", "inventory_res_expires_idx"], ["carts", "carts_updated_idx"], ["return_photos", "return_photos_orphan_idx"], ["staff_tickets", "staff_tickets_expires_idx"], ["staff_invites", "staff_invites_expires_idx"]]) {
          await (d === "postgres" ? db.schema.dropIndex(i).ifExists() : db.schema.dropIndex(i).on(t)).execute().catch(() => {});
        }
      },
    },

    "2026_11_27_007_outbox_delivery": {
      async up(db: AnyDb) {
        // Additive: delivery state for the notification worker (defaults keep existing rows valid).
        const cols: [string, string, ReturnType<typeof sql>][] = [
          ["attempts", "integer", sql`0`],
          ["next_attempt_at", "bigint", sql`0`],
          ["claimed_at", "bigint", sql`0`],
        ];
        for (const [name, type, def] of cols) {
          if (!(await hasColumn(db, d, "notify_outbox", name))) {
            await db.schema.alterTable("notify_outbox").addColumn(name, type as "integer", (col) => col.notNull().defaultTo(def)).execute();
          }
        }
        if (!(await hasColumn(db, d, "notify_outbox", "results"))) await db.schema.alterTable("notify_outbox").addColumn("results", c.json).execute();
        await createIndex(db, d, "notify_outbox_due_idx", "notify_outbox", ["status", "next_attempt_at"]);
      },
      async down(db: AnyDb) {
        for (const name of ["results", "claimed_at", "next_attempt_at", "attempts"]) {
          if (await hasColumn(db, d, "notify_outbox", name)) await db.schema.alterTable("notify_outbox").dropColumn(name).execute();
        }
      },
    },

    "2026_11_28_008_staff_password_reset": {
      async up(db: AnyDb) {
        // Additive + nullable: existing invite rows stay join invites (reset_for = NULL).
        if (!(await hasColumn(db, d, "staff_invites", "reset_for"))) {
          await db.schema.alterTable("staff_invites").addColumn("reset_for", "varchar(40)").execute();
        }
      },
      async down(db: AnyDb) {
        if (await hasColumn(db, d, "staff_invites", "reset_for")) await db.schema.alterTable("staff_invites").dropColumn("reset_for").execute();
      },
    },

    "2026_11_28_009_app_settings": {
      async up(db: AnyDb) {
        // Admin → Settings: one row per overridden environment variable; `value` is sealed (AES-256-GCM).
        await db.schema
          .createTable("app_settings")
          .ifNotExists()
          .addColumn("key", "varchar(64)", (col) => col.primaryKey())
          .addColumn("value", "text", (col) => col.notNull())
          .addColumn("updated_by", "varchar(64)", (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("app_settings").ifExists().execute();
      },
    },

    "2026_11_28_010_providers": {
      async up(db: AnyDb) {
        // Admin-managed providers (SMS first). `doc` is sealed; one active row per kind is a UNIQUE index:
        // inactive rows hold NULL in is_active, and NULLs never collide in MySQL or PostgreSQL.
        await db.schema
          .createTable("providers")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("kind", "varchar(16)", (col) => col.notNull())
          .addColumn("is_active", c.bool)
          .addColumn("doc", "text", (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "providers_one_active_uq", "providers", ["kind", "is_active"], true);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("providers").ifExists().execute();
      },
    },

    "2026_11_29_011_media_storage_key": {
      async up(db: AnyDb) {
        // Additive + nullable: existing photos keep their bytes in the row (storage_key = NULL).
        if (!(await hasColumn(db, d, "product_media", "storage_key"))) {
          await db.schema.alterTable("product_media").addColumn("storage_key", "varchar(200)").execute();
        }
      },
      async down(db: AnyDb) {
        if (await hasColumn(db, d, "product_media", "storage_key")) await db.schema.alterTable("product_media").dropColumn("storage_key").execute();
      },
    },

    "2026_11_29_012_customer_identities": {
      async up(db: AnyDb) {
        // Google / Facebook sign-in links. Primary key (provider, subject): one social account → one customer.
        await db.schema
          .createTable("customer_identities")
          .ifNotExists()
          .addColumn("provider", "varchar(16)", (col) => col.notNull())
          .addColumn("subject", "varchar(128)", (col) => col.notNull())
          .addColumn("customer_id", "varchar(40)", (col) => col.notNull())
          .addColumn("email", "varchar(254)")
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addPrimaryKeyConstraint("customer_identities_pk", ["provider", "subject"])
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "customer_identities_customer_idx", "customer_identities", ["customer_id"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("customer_identities").ifExists().execute();
      },
    },

    "2026_11_30_013_customer_email_verified": {
      async up(db: AnyDb) {
        // Additive + nullable: existing emails read as not verified until the customer confirms them.
        if (!(await hasColumn(db, d, "customers", "email_verified_at"))) {
          await db.schema.alterTable("customers").addColumn("email_verified_at", c.ts).execute();
        }
      },
      async down(db: AnyDb) {
        if (await hasColumn(db, d, "customers", "email_verified_at")) await db.schema.alterTable("customers").dropColumn("email_verified_at").execute();
      },
    },

    "2026_11_30_014_address_details": {
      async up(db: AnyDb) {
        // Additive, every column defaulted: existing addresses read as before (no pin, not default).
        // Idempotent per column (MySQL DDL is not transactional: a re-run skips what a failed run already added).
        const add = async (name: string, type: "varchar(16)" | "varchar(240)" | "integer" | ReturnType<typeof sql>, def?: ReturnType<typeof sql>) => {
          if (await hasColumn(db, d, "customer_addresses", name)) return;
          await db.schema
            .alterTable("customer_addresses")
            .addColumn(name, type as "integer", (col) => (def === undefined ? col : col.notNull().defaultTo(def)))
            .execute();
        };
        await add("alt_phone", "varchar(16)", sql`''`);
        await add("instructions", "varchar(240)", sql`''`);
        await add("for_other", c.bool, c.falseDefault);
        await add("is_default", c.bool, c.falseDefault);
        await add("lat_e6", "integer");
        await add("lng_e6", "integer");
      },
      async down(db: AnyDb) {
        for (const name of ["lng_e6", "lat_e6", "is_default", "for_other", "instructions", "alt_phone"]) {
          if (await hasColumn(db, d, "customer_addresses", name)) await db.schema.alterTable("customer_addresses").dropColumn(name).execute();
        }
      },
    },

    "2026_11_30_015_customer_submissions": {
      async up(db: AnyDb) {
        // Product reviews (moderated) and feedback / help requests. unique_key: one review per customer per product.
        await db.schema
          .createTable("customer_submissions")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("kind", "varchar(16)", (col) => col.notNull())
          .addColumn("customer_id", "varchar(64)", (col) => col.notNull())
          .addColumn("status", "varchar(16)", (col) => col.notNull())
          .addColumn("unique_key", "varchar(160)")
          .addColumn("doc", "text", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "customer_submissions_unique_uq", "customer_submissions", ["unique_key"], true);
        await createIndex(db, d, "customer_submissions_queue_idx", "customer_submissions", ["kind", "status", "created_at"]);
        await createIndex(db, d, "customer_submissions_customer_idx", "customer_submissions", ["customer_id", "kind"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("customer_submissions").ifExists().execute();
      },
    },

    "2026_12_01_016_customer_login": {
      async up(db: AnyDb) {
        // Email sign-in. Additive only: a nullable UNIQUE column (NULLs never collide in MySQL or PostgreSQL) and a
        // new table. Accounts started by email or Google keep the `phone` column NOT NULL + UNIQUE by holding
        // `none:<customer id>` until a mobile number is verified (the same convention as `erased:<id>`).
        if (!(await hasColumn(db, d, "customers", "login_email"))) {
          await db.schema.alterTable("customers").addColumn("login_email", "varchar(254)").execute();
        }
        await createIndex(db, d, "customers_login_email_uq", "customers", ["login_email"], true);

        // Password hashes live apart from `customers`, so no customer read (admin search, export) can carry one.
        await db.schema
          .createTable("customer_credentials")
          .ifNotExists()
          .addColumn("customer_id", "varchar(64)", (col) => col.primaryKey())
          .addColumn("password_hash", "varchar(255)", (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();

        // Backfill (batched, resumable): an email the customer already verified becomes their sign-in email. If two
        // customers verified the same address, the first to verify keeps it; the other row is skipped (no error).
        const q = db as unknown as Kysely<{ customers: { id: string; email: string | null; email_verified_at: Date | null; erased_at: Date | null; login_email: string | null } }>;
        let skipped = new Set<string>();
        for (;;) {
          const rows = await q
            .selectFrom("customers")
            .select(["id", "email"])
            .where("email_verified_at", "is not", null)
            .where("erased_at", "is", null)
            .where("email", "is not", null)
            .where("login_email", "is", null)
            .$call((b) => (skipped.size ? b.where("id", "not in", [...skipped]) : b))
            .orderBy("email_verified_at")
            .limit(500)
            .execute();
          if (rows.length === 0) break;
          for (const r of rows) {
            try {
              await q.updateTable("customers").set({ login_email: r.email!.trim().toLowerCase() }).where("id", "=", r.id).where("login_email", "is", null).execute();
            } catch (e) {
              const code = (e as { code?: string }).code;
              if (code !== "ER_DUP_ENTRY" && code !== "23505") throw e;
              skipped = new Set([...skipped, r.id]);
            }
          }
        }
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("customer_credentials").ifExists().execute();
        if (await hasColumn(db, d, "customers", "login_email")) {
          if (d === "mysql") await sql`DROP INDEX customers_login_email_uq ON customers`.execute(db).catch(() => undefined);
          else await sql`DROP INDEX IF EXISTS customers_login_email_uq`.execute(db);
          await db.schema.alterTable("customers").dropColumn("login_email").execute();
        }
      },
    },

    "2026_12_02_017_locations": {
      async up(db: AnyDb) {
        // OMNI-M0 (OMNICHANNEL.md LOC-01). New table only (additive). Rows are never deleted: bills, stock movements
        // and transfers will point at them. UNIQUE code (goes into invoice numbers) and slug (public page address).
        await db.schema
          .createTable("locations")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("code", "varchar(8)", (col) => col.notNull())
          .addColumn("slug", "varchar(80)", (col) => col.notNull())
          .addColumn("type", "varchar(16)", (col) => col.notNull())
          .addColumn("status", "varchar(24)", (col) => col.notNull())
          .addColumn("show_on_locator", c.bool, (col) => col.notNull().defaultTo(c.falseDefault))
          .addColumn("doc", "text", (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "locations_code_uq", "locations", ["code"], true);
        await createIndex(db, d, "locations_slug_uq", "locations", ["slug"], true);
        await createIndex(db, d, "locations_public_idx", "locations", ["show_on_locator", "status"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("locations").ifExists().execute();
      },
    },

    "2026_12_03_018_stock_by_location": {
      async up(db: AnyDb) {
        // OMNI-M0 INV-01. Additive: two new tables, then today's single stock pool (`inventory_skus`) is COPIED into
        // the online warehouse WH-01 with one "opening" movement per SKU. `inventory_skus` is left untouched (no
        // longer written by the app; dropped in a later release — expand → migrate → contract).
        await db.schema
          .createTable("stock_levels")
          .ifNotExists()
          .addColumn("location_code", "varchar(8)", (col) => col.notNull())
          .addColumn("product_id", "varchar(64)", (col) => col.notNull())
          .addColumn("size", "varchar(16)", (col) => col.notNull())
          .addColumn("on_hand", "integer", (col) => col.notNull())
          .addPrimaryKeyConstraint("stock_levels_pk", ["location_code", "product_id", "size"])
          .addCheckConstraint("stock_levels_on_hand_ck", sql`on_hand >= 0`)
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "stock_levels_product_idx", "stock_levels", ["product_id"]);

        // Append-only. `ref` is the primary key: every movement has a unique, idempotent reference
        // (sale:<reservation>:<sku>, restock:<ref>:<sku>, <batch>#<line>, opening:<location>:<sku>…).
        await db.schema
          .createTable("stock_movements")
          .ifNotExists()
          .addColumn("ref", "varchar(200)", (col) => col.primaryKey())
          .addColumn("location_code", "varchar(8)", (col) => col.notNull())
          .addColumn("product_id", "varchar(64)", (col) => col.notNull())
          .addColumn("size", "varchar(16)", (col) => col.notNull())
          .addColumn("delta", "integer", (col) => col.notNull())
          .addColumn("on_hand_after", "integer", (col) => col.notNull())
          .addColumn("reason", "varchar(16)", (col) => col.notNull())
          .addColumn("actor", "varchar(64)")
          .addColumn("note", "varchar(200)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "stock_movements_sku_idx", "stock_movements", ["location_code", "product_id", "size", "created_at"]);
        await createIndex(db, d, "stock_movements_created_idx", "stock_movements", ["created_at"]);

        // Backfill, batched and resumable (keyset pagination; an already-copied SKU is skipped).
        type Old = { inventory_skus: { product_id: string; size: string; on_hand: number }; stock_levels: { location_code: string; product_id: string; size: string; on_hand: number }; stock_movements: { ref: string; location_code: string; product_id: string; size: string; delta: number; on_hand_after: number; reason: string; actor: string | null; note: string; created_at: Date } };
        const q = db as unknown as Kysely<Old>;
        let after: { product_id: string; size: string } | null = null;
        const at = new Date();
        for (;;) {
          let sel = q.selectFrom("inventory_skus").selectAll().orderBy("product_id").orderBy("size").limit(500);
          if (after) {
            const a: { product_id: string; size: string } = after;
            sel = sel.where((eb) => eb.or([eb("product_id", ">", a.product_id), eb.and([eb("product_id", "=", a.product_id), eb("size", ">", a.size)])]));
          }
          const rows = await sel.execute();
          if (rows.length === 0) break;
          for (const r of rows) {
            const exists = await q.selectFrom("stock_levels").select("on_hand").where("location_code", "=", "WH-01").where("product_id", "=", r.product_id).where("size", "=", r.size).executeTakeFirst();
            if (exists) continue;
            const onHand = Math.max(0, Number(r.on_hand));
            await q.transaction().execute(async (trx) => {
              await trx.insertInto("stock_levels").values({ location_code: "WH-01", product_id: r.product_id, size: r.size, on_hand: onHand }).execute();
              await trx
                .insertInto("stock_movements")
                .values({ ref: `opening:WH-01:${r.product_id}:${r.size}`, location_code: "WH-01", product_id: r.product_id, size: r.size, delta: onHand, on_hand_after: onHand, reason: "opening", actor: null, note: "Copied from the single stock pool (INV-01)", created_at: at })
                .execute();
            });
          }
          after = { product_id: rows[rows.length - 1].product_id, size: rows[rows.length - 1].size };
        }
      },
      async down(db: AnyDb) {
        // Local _dev/_test only (runner-guarded). inventory_skus was never changed, so nothing is lost there.
        await db.schema.dropTable("stock_movements").ifExists().execute();
        await db.schema.dropTable("stock_levels").ifExists().execute();
      },
    },

    "2026_12_04_019_stock_transfers": {
      async up(db: AnyDb) {
        // OMNI-M2 INV-05. New table only. Never deleted (the movements point at it); status changes are conditional
        // on (status, version). Lines + events live in `doc`.
        await db.schema
          .createTable("stock_transfers")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("number", "varchar(16)", (col) => col.notNull())
          .addColumn("from_code", "varchar(8)", (col) => col.notNull())
          .addColumn("to_code", "varchar(8)", (col) => col.notNull())
          .addColumn("status", "varchar(16)", (col) => col.notNull())
          .addColumn("doc", "text", (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .addCheckConstraint("stock_transfers_route_ck", sql`from_code <> to_code`)
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "stock_transfers_number_uq", "stock_transfers", ["number"], true);
        await createIndex(db, d, "stock_transfers_status_idx", "stock_transfers", ["status", "created_at"]);
        await createIndex(db, d, "stock_transfers_from_idx", "stock_transfers", ["from_code", "created_at"]);
        await createIndex(db, d, "stock_transfers_to_idx", "stock_transfers", ["to_code", "created_at"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("stock_transfers").ifExists().execute();
      },
    },

    "2026_12_05_020_product_codes": {
      async up(db: AnyDb) {
        // CODE-M0 (BARCODES.md CODE-04/11). Additive: one new table, then a batched, resumable backfill.
        await db.schema
          .createTable("product_codes")
          .ifNotExists()
          .addColumn("code", "varchar(64)", (col) => col.primaryKey())
          .addColumn("kind", "varchar(12)", (col) => col.notNull())
          .addColumn("product_id", "varchar(64)", (col) => col.notNull())
          .addColumn("size", "varchar(16)")
          .addColumn("status", "varchar(10)", (col) => col.notNull())
          .addColumn("locked_at", c.ts)
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "product_codes_product_idx", "product_codes", ["product_id"]);
        await backfillProductCodes(db);
      },
      async down(db: AnyDb) {
        // Size SKUs written into product docs stay (the field existed before and old code ignores it).
        await db.schema.dropTable("product_codes").ifExists().execute();
      },
    },

    "2026_12_06_021_label_jobs": {
      async up(db: AnyDb) {
        // CODE-M1 (CODE-30): one row per print job. Kept as the record of which tags exist (never deleted by the app).
        await db.schema
          .createTable("label_jobs")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("actor", "varchar(64)", (col) => col.notNull())
          .addColumn("template", "varchar(16)", (col) => col.notNull())
          .addColumn("total", "integer", (col) => col.notNull())
          .addColumn("doc", "text", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addCheckConstraint("label_jobs_total_ck", sql`total > 0 AND total <= 500`)
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "label_jobs_actor_idx", "label_jobs", ["actor", "created_at"]);
        await createIndex(db, d, "label_jobs_created_idx", "label_jobs", ["created_at"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("label_jobs").ifExists().execute();
      },
    },

    "2026_12_07_022_pos_auth": {
      async up(db: AnyDb) {
        // POS-M1a (POS-DEV-07, POS-AUTH-01…05). New tables only. Secrets are stored as SHA-256 / scrypt hashes.
        await db.schema
          .createTable("pos_staff")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("status", "varchar(12)", (col) => col.notNull())
          .addColumn("doc", "text", (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await db.schema
          .createTable("pos_devices")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("store_code", "varchar(8)", (col) => col.notNull())
          .addColumn("status", "varchar(12)", (col) => col.notNull())
          .addColumn("credential_hash", "varchar(64)")
          .addColumn("pairing_hash", "varchar(64)")
          .addColumn("doc", "text", (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "pos_devices_credential_uq", "pos_devices", ["credential_hash"], true);
        await createIndex(db, d, "pos_devices_pairing_uq", "pos_devices", ["pairing_hash"], true);
        await createIndex(db, d, "pos_devices_store_idx", "pos_devices", ["store_code"]);
        await db.schema
          .createTable("pos_sessions")
          .ifNotExists()
          .addColumn("token_hash", "varchar(64)", (col) => col.primaryKey())
          .addColumn("device_id", "varchar(40)", (col) => col.notNull())
          .addColumn("staff_id", "varchar(40)", (col) => col.notNull())
          .addColumn("store_code", "varchar(8)", (col) => col.notNull())
          .addColumn("staff_version", "integer", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("last_seen_at", c.ts, (col) => col.notNull())
          .addColumn("expires_at", c.ts, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "pos_sessions_staff_idx", "pos_sessions", ["staff_id"]);
        await createIndex(db, d, "pos_sessions_device_idx", "pos_sessions", ["device_id"]);
        await createIndex(db, d, "pos_sessions_expires_idx", "pos_sessions", ["expires_at"]);
      },
      async down(db: AnyDb) {
        for (const t of ["pos_sessions", "pos_devices", "pos_staff"]) await db.schema.dropTable(t).ifExists().execute();
      },
    },

    "2026_12_08_023_pos_shifts": {
      async up(db: AnyDb) {
        // POS-M1b (POS-SHIFT-01…05). New table only. Never deleted: Z reports are accounting records.
        await db.schema
          .createTable("pos_shifts")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("store_code", "varchar(8)", (col) => col.notNull())
          .addColumn("device_id", "varchar(40)", (col) => col.notNull())
          .addColumn("open_device", "varchar(40)")
          .addColumn("status", "varchar(8)", (col) => col.notNull())
          .addColumn("business_date", "varchar(10)", (col) => col.notNull())
          .addColumn("opened_at", c.ts, (col) => col.notNull())
          .addColumn("closed_at", c.ts)
          .addColumn("version", "integer", (col) => col.notNull())
          .addColumn("doc", "text", (col) => col.notNull())
          .addCheckConstraint("pos_shifts_open_ck", sql`(status = 'open' AND open_device = device_id) OR (status = 'closed' AND open_device IS NULL)`)
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "pos_shifts_open_uq", "pos_shifts", ["open_device"], true);
        await createIndex(db, d, "pos_shifts_store_idx", "pos_shifts", ["store_code", "business_date"]);
        await createIndex(db, d, "pos_shifts_device_idx", "pos_shifts", ["device_id", "closed_at"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("pos_shifts").ifExists().execute();
      },
    },

    "2026_12_09_024_pos_sales": {
      async up(db: AnyDb) {
        // POS-M1c (POS-SALE / PAY / BILL). New table only. Bills are tax records: never updated or deleted.
        await db.schema
          .createTable("pos_sales")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("number", "varchar(16)", (col) => col.notNull())
          .addColumn("store_code", "varchar(8)", (col) => col.notNull())
          .addColumn("device_id", "varchar(40)", (col) => col.notNull())
          .addColumn("shift_id", "varchar(40)", (col) => col.notNull())
          .addColumn("idem_key", "varchar(64)", (col) => col.notNull())
          .addColumn("business_date", "varchar(10)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("total", "bigint", (col) => col.notNull())
          .addColumn("doc", "text", (col) => col.notNull())
          .addCheckConstraint("pos_sales_total_ck", sql`total >= 0`)
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "pos_sales_number_uq", "pos_sales", ["number"], true);
        await createIndex(db, d, "pos_sales_key_uq", "pos_sales", ["device_id", "idem_key"], true);
        await createIndex(db, d, "pos_sales_store_idx", "pos_sales", ["store_code", "business_date"]);
        await createIndex(db, d, "pos_sales_shift_idx", "pos_sales", ["shift_id"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("pos_sales").ifExists().execute();
      },
    },

    "2026_12_10_025_pos_payments_deposits": {
      async up(db: AnyDb) {
        // POS-M1d (POS-PAY-02 UPI QR, POS-SHIFT-04 bank deposits). New tables only.
        await db.schema
          .createTable("pos_payments")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("device_id", "varchar(40)", (col) => col.notNull())
          .addColumn("store_code", "varchar(8)", (col) => col.notNull())
          .addColumn("idem_key", "varchar(64)", (col) => col.notNull())
          .addColumn("payment_id", "varchar(64)", (col) => col.notNull())
          .addColumn("status", "varchar(16)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          .addColumn("doc", "text", (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "pos_payments_payment_uq", "pos_payments", ["payment_id"], true);
        await createIndex(db, d, "pos_payments_key_idx", "pos_payments", ["device_id", "idem_key"]);
        await createIndex(db, d, "pos_payments_store_idx", "pos_payments", ["store_code", "status"]);
        await db.schema
          .createTable("pos_deposits")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("store_code", "varchar(8)", (col) => col.notNull())
          .addColumn("slip_no", "varchar(40)", (col) => col.notNull())
          .addColumn("business_date", "varchar(10)", (col) => col.notNull())
          .addColumn("status", "varchar(12)", (col) => col.notNull())
          .addColumn("amount", "bigint", (col) => col.notNull())
          .addColumn("recorded_at", c.ts, (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          .addColumn("doc", "text", (col) => col.notNull())
          .addCheckConstraint("pos_deposits_amount_ck", sql`amount > 0`)
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "pos_deposits_slip_uq", "pos_deposits", ["store_code", "slip_no"], true);
        await createIndex(db, d, "pos_deposits_store_idx", "pos_deposits", ["store_code", "business_date"]);
      },
      async down(db: AnyDb) {
        for (const t of ["pos_deposits", "pos_payments"]) await db.schema.dropTable(t).ifExists().execute();
      },
    },

    "2026_12_11_026_pos_sales_customer": {
      async up(db: AnyDb) {
        // POS-M2a: which customer a counter bill belongs to (account "store bills", data export, erasure). Nullable.
        if (!(await hasColumn(db, d, "pos_sales", "customer_id"))) await db.schema.alterTable("pos_sales").addColumn("customer_id", "varchar(64)").execute();
        await createIndex(db, d, "pos_sales_customer_idx", "pos_sales", ["customer_id"]);
      },
      async down(db: AnyDb) {
        if (await hasColumn(db, d, "pos_sales", "customer_id")) {
          await sql`DROP INDEX pos_sales_customer_idx ${sql.raw(d === "postgres" ? "" : "ON pos_sales")}`.execute(db);
          await db.schema.alterTable("pos_sales").dropColumn("customer_id").execute();
        }
      },
    },

    "2026_12_12_027_pos_returns": {
      async up(db: AnyDb) {
        // POS-M3a (POS-RET-01/03/04/06). New table only. Credit notes are tax records: never updated or deleted
        // (except a UPI refund part's status).
        await db.schema
          .createTable("pos_returns")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("number", "varchar(16)", (col) => col.notNull())
          .addColumn("store_code", "varchar(8)", (col) => col.notNull())
          .addColumn("device_id", "varchar(40)", (col) => col.notNull())
          .addColumn("shift_id", "varchar(40)", (col) => col.notNull())
          .addColumn("sale_id", "varchar(40)", (col) => col.notNull())
          .addColumn("idem_key", "varchar(64)", (col) => col.notNull())
          .addColumn("business_date", "varchar(10)", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("amount", "bigint", (col) => col.notNull())
          .addColumn("doc", "text", (col) => col.notNull())
          .addCheckConstraint("pos_returns_amount_ck", sql`amount >= 0`)
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "pos_returns_number_uq", "pos_returns", ["number"], true);
        await createIndex(db, d, "pos_returns_key_uq", "pos_returns", ["device_id", "idem_key"], true);
        await createIndex(db, d, "pos_returns_sale_idx", "pos_returns", ["sale_id"]);
        await createIndex(db, d, "pos_returns_store_idx", "pos_returns", ["store_code", "business_date"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("pos_returns").ifExists().execute();
      },
    },

    "2026_12_13_028_lookbook_counts": {
      async up(db: AnyDb) {
        // LB-D4 runway lookbook counts. New table only; no personal data (place, look key, kind, count).
        await db.schema
          .createTable("lookbook_counts")
          .ifNotExists()
          .addColumn("place", "varchar(60)", (col) => col.notNull())
          .addColumn("look", "varchar(16)", (col) => col.notNull())
          .addColumn("kind", "varchar(12)", (col) => col.notNull())
          .addColumn("count", "bigint", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("updated_at", c.ts, (col) => col.notNull())
          .addPrimaryKeyConstraint("lookbook_counts_pk", ["place", "look", "kind"])
          .addCheckConstraint("lookbook_counts_count_ck", sql`count >= 0`)
          .modifyEnd(mysqlTable(d))
          .execute();
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("lookbook_counts").ifExists().execute();
      },
    },

    "2026_12_14_029_pos_attendance": {
      async up(db: AnyDb) {
        // POS-M6 (POS-AUTH-06). New table only.
        await db.schema
          .createTable("pos_attendance")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("staff_id", "varchar(40)", (col) => col.notNull())
          .addColumn("open_staff", "varchar(40)")
          .addColumn("store_code", "varchar(8)", (col) => col.notNull())
          .addColumn("day", "varchar(10)", (col) => col.notNull())
          .addColumn("in_at", c.ts, (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          .addColumn("doc", "text", (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "pos_attendance_open_uq", "pos_attendance", ["open_staff"], true);
        await createIndex(db, d, "pos_attendance_store_idx", "pos_attendance", ["store_code", "day"]);
        await createIndex(db, d, "pos_attendance_staff_idx", "pos_attendance", ["staff_id", "day"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("pos_attendance").ifExists().execute();
      },
    },

    "2026_12_15_030_pos_displays": {
      async up(db: AnyDb) {
        // POS-M7a (POS-DEV-05, POS-CUS-03): tablets as customer screens. New table only.
        await db.schema
          .createTable("pos_displays")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("device_id", "varchar(40)", (col) => col.notNull())
          .addColumn("store_code", "varchar(8)", (col) => col.notNull())
          .addColumn("status", "varchar(12)", (col) => col.notNull())
          .addColumn("credential_hash", "varchar(64)")
          .addColumn("pairing_hash", "varchar(64)")
          .addColumn("version", "integer", (col) => col.notNull())
          .addColumn("created_at", c.ts, (col) => col.notNull())
          .addColumn("doc", "text", (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "pos_displays_credential_uq", "pos_displays", ["credential_hash"], true);
        await createIndex(db, d, "pos_displays_pairing_uq", "pos_displays", ["pairing_hash"], true);
        await createIndex(db, d, "pos_displays_device_idx", "pos_displays", ["device_id", "created_at"]);
        await createIndex(db, d, "pos_displays_store_idx", "pos_displays", ["store_code", "created_at"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("pos_displays").ifExists().execute();
      },
    },

    "2026_12_16_031_orders_pickup_store": {
      async up(db: AnyDb) {
        // POS-M7c (POS-SALE-10): additive, nullable column for the store pickup queue. Existing orders stay NULL
        // (no click & collect orders exist before this migration).
        if (!(await hasColumn(db, d, "orders", "pickup_store"))) {
          await db.schema.alterTable("orders").addColumn("pickup_store", "varchar(8)").execute();
        }
        await createIndex(db, d, "orders_pickup_idx", "orders", ["pickup_store", "created_at"]);
      },
      async down(db: AnyDb) {
        await (d === "postgres" ? db.schema.dropIndex("orders_pickup_idx").ifExists() : db.schema.dropIndex("orders_pickup_idx").on("orders")).execute().catch(() => {});
        if (await hasColumn(db, d, "orders", "pickup_store")) await db.schema.alterTable("orders").dropColumn("pickup_store").execute();
      },
    },

    "2026_12_17_032_pos_offline": {
      async up(db: AnyDb) {
        // POS-M7d (POS-NFR-02): offline packs + each register's offline bill series. New tables only.
        await db.schema
          .createTable("pos_offline_series")
          .ifNotExists()
          .addColumn("device_id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("prefix", "varchar(4)", (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          .addColumn("doc", "text", (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "pos_offline_series_prefix_uq", "pos_offline_series", ["prefix"], true);
        await db.schema
          .createTable("pos_offline_packs")
          .ifNotExists()
          .addColumn("id", "varchar(40)", (col) => col.primaryKey())
          .addColumn("device_id", "varchar(40)", (col) => col.notNull())
          .addColumn("open_device", "varchar(40)")
          .addColumn("store_code", "varchar(8)", (col) => col.notNull())
          .addColumn("status", "varchar(8)", (col) => col.notNull())
          .addColumn("issued_at", c.ts, (col) => col.notNull())
          .addColumn("version", "integer", (col) => col.notNull())
          // A pack holds the store's price list (can exceed 64 KB): JSON (MySQL up to 1 GB; jsonb on PostgreSQL).
          .addColumn("doc", c.json, (col) => col.notNull())
          .modifyEnd(mysqlTable(d))
          .execute();
        await createIndex(db, d, "pos_offline_packs_open_uq", "pos_offline_packs", ["open_device"], true);
        await createIndex(db, d, "pos_offline_packs_device_idx", "pos_offline_packs", ["device_id", "issued_at"]);
        await createIndex(db, d, "pos_offline_packs_store_idx", "pos_offline_packs", ["store_code", "issued_at"]);
      },
      async down(db: AnyDb) {
        await db.schema.dropTable("pos_offline_packs").ifExists().execute();
        await db.schema.dropTable("pos_offline_series").ifExists().execute();
      },
    },
  };
}

type BackfillDb = Kysely<{
  products: { id: string; sku: string; doc: unknown; version: number; updated_at: Date };
  product_codes: { code: string; kind: string; product_id: string; size: string | null; status: string; locked_at: Date | null; created_at: Date; updated_at: Date };
}>;

/**
 * CODE-04 backfill, one product per transaction, keyset by id (resumable; a re-run only fills what is missing):
 * fill each missing size SKU as `{colour SKU}-{SIZE}` in the product doc (version + 1) and write the code rows.
 * Nothing already set is rewritten. A code held by another product STOPS the run with a report (no silent rename).
 */
export async function backfillProductCodes(anyDb: AnyDb): Promise<{ products: number; filled: number }> {
  const db = anyDb as unknown as BackfillDb;
  let after = "";
  let products = 0;
  let filled = 0;
  for (;;) {
    const rows = await db.selectFrom("products").select(["id", "doc"]).where("id", ">", after).orderBy("id").limit(200).execute();
    if (rows.length === 0) break;
    for (const row of rows) {
      after = row.id;
      await db.transaction().execute(async (trx) => {
        const cur = await trx.selectFrom("products").select(["doc", "version"]).where("id", "=", row.id).forUpdate().executeTakeFirst();
        if (!cur) return;
        const rec = (typeof cur.doc === "string" ? JSON.parse(cur.doc) : cur.doc) as { id: string; sku: string; version: number; updatedAt: string; sizes: { label: string; sku?: string; barcode?: string }[] };
        let changed = 0;
        for (const s of rec.sizes) {
          if (s.sku) continue;
          const sku = `${rec.sku}-${normaliseSize(s.label)}`;
          if (sku.length > 40 || !SKU_RE.test(sku)) continue; // left blank; the editor will generate one
          s.sku = sku;
          changed++;
        }
        if (changed) {
          rec.version = Number(cur.version) + 1;
          rec.updatedAt = new Date().toISOString();
          await trx.updateTable("products").set({ doc: JSON.stringify(rec), version: rec.version, updated_at: new Date(rec.updatedAt) }).where("id", "=", rec.id).execute();
          filled += changed;
        }
        const now = new Date();
        for (const c of recordCodes(rec)) {
          const owner = await trx.selectFrom("product_codes").select("product_id").where("code", "=", c.code).executeTakeFirst();
          if (owner && owner.product_id !== rec.id) throw new Error(`product_codes backfill stopped: code ${c.code} is on ${owner.product_id} and ${rec.id}. Fix one of them, then run the migration again.`);
          if (!owner) await trx.insertInto("product_codes").values({ code: c.code, kind: c.kind, product_id: rec.id, size: c.size, status: "active", locked_at: null, created_at: now, updated_at: now }).execute();
        }
      });
      products++;
    }
  }
  return { products, filled };
}
