# Known gaps

🔴 blocks launch · 🟠 fix before the related milestone ships · 🟡 improvement

## DPDP / legal
- 🔴 **Notices are drafts.** Company, address, GSTIN, support and Grievance Officer details are placeholders
  (`lib/legal/config.ts`, env) and every text needs lawyer review (Privacy, Terms, Refund, Cookie; Hindi translation too).
- 🟠 The consent ledger, newsletter list and grievance inbox now persist on the own backend (phases 1 and 3,
  `docs/backend/README.md`). Without `DATABASE_DRIVER` + `DATABASE_URL` they still fail closed (503) in production.
  Remaining step: choose and host the production database (owner TODO).
- 🟠 Privacy requests are worked in `/admin/privacy` (M7); the acknowledgement message and identity-check OTP still need
  an email/SMS provider.
- 🟠 Newsletter subscribers can't be messaged from the admin yet (no email / WhatsApp provider). Today: export CSV
  from `/admin/subscribers` and send from the provider. Statuses stay `pending_confirmation` ("Subscribed" in the
  admin) until double opt-in exists.
- 🟠 Newsletter double opt-in (confirmation message before any offer) when the email/WhatsApp provider is added;
  unsubscribe link in every message.
- 🟠 Account paths (M6): `terms_privacy` ledger row at every sign-up path, "Your consents" per user across devices,
  in-app delete account / data download, notification toggles synced with the ledger.
- 🟠 Retention/deletion jobs listed in `docs/legal/retention-schedule.md` don't exist yet (need the DB).
- 🟡 PDP-05 auto-detect of the pincode by IP/geolocation is not built (manual entry + device-remembered pincode only).
  If added, ask for geolocation just-in-time and never send coordinates without consent.
- 🟡 Hindi only for the Privacy Notice; Terms/Refund/Cookie and the banner are English.

## Runway lookbook (2026-12-03)
- 🔴 **Placeholder looks.** The six built-in cut-outs (`public/demo/lookbook/`) are free Unsplash photos of women's
  fashion, kept from the owner's brief. Replace them with our own shoot (Admin → Homepage → Runway lookbook → Customise,
  upload a transparent PNG per look) or switch the section off in both layouts before launch.
- 🟠 **Lexend Zetta font** (`public/fonts/lexend-zetta-basic-latin.woff2`, SIL OFL 1.1) is a second display face next to
  Anton/Inter (DESIGN.md). Basic Latin only: a ₹ or Hindi title falls back to the system font. Keep it, or pass
  `fontSrc={null}` and use Anton — owner's call.
- 🟠 **Admin lookbook screens not checked in a browser** (Homepage → Runway lookbook card, Admin → Lookbooks, preview,
  crop / dot sliders, background tool) — they need a signed-in staff session. The store side, the library page, the
  discount in the bag and all-or-nothing add were checked on the local MySQL dev store (2026-12-05).
- 🟠 **Lighthouse not measured** for the lookbook. The section is below the fold; figures now go through the image
  pipeline (AVIF/WebP srcset) but have no `loading="lazy"` (they are absolutely placed in a pinned stage).
- 🟡 Older uploads saved as "photo" (before LB-A3) can't be used as a look — upload them again as a cut-out. (16-bit /
  interlaced PNGs are now converted in the admin's browser.)
- 🟡 **B4 discount applies on every device** even when the lookbook is shown only on phones / desktop (the cart can't
  know the device; a shopper may see it on a phone and buy on a laptop). Kept on purpose; the admin card says so.
  Change only if the owner wants it otherwise.
- 🟡 PostgreSQL / MongoDB contract tests for `lookbook_counts` run only when `TEST_POSTGRES_URL` / `TEST_MONGODB_URL`
  are set (verified on MySQL and memory, 2026-12-05).
- 🟡 A4 removes plain, even backdrops only. Busy backgrounds need an edited PNG. An outside free service is optional and
  not built: it would add a processor to the Privacy Notice.
- 🟡 Hotspot dots sit on the figure image's box; a cut-out with a lot of empty space around the figure needs the dots
  placed with that in mind (the admin preview shows where they land).
- 🟡 `/look/N` for a look that isn't live streams "Page not found" (noindex) with a 200 on the first, uncached
  request — the same as product pages today (Cache Components streaming).

## Stores & locator — OMNI-M0/M1 (2026-11-29)
- 🟠 **Transfers: no transport documents yet** (INV-05).
  - No delivery challan / packing slip PDF is generated; the transfer number goes on a handwritten challan.
  - Inter-state transfers are only flagged; the tax invoice + e-way bill must be made outside the app (CA to confirm).
- 🟡 Transfers have no second-person approval: anyone with `inventory.write` can dispatch and receive, and every
  step is audited. Add a store-lead approval for shortfalls when the POS roles exist (POS.md §1).
- 🟡 A shortfall on receive is written off (the units leave the system). There's no "lost in transit" report or
  courier claim yet — find them in the transfer history and audit log (`transfer.receive`, `short`).
- 🟡 Barcode scan-out / scan-in is not built; quantities are typed (CODE-* / POS-STK-04 later).
- 🟠 **"Ships online orders" on a store is a stored setting only.**
  - The website sells WH-01 only (owner decision).
  - Ship-from-store / click & collect (INV-03/07) need safety stock + an accuracy gate first.
- 🟡 `inventory_skus` (the old single pool) is no longer written. Drop it in a later release once every server runs
  the new code (expand → migrate → contract).
- 🟡 A "count" uses the level read just before saving. A sale or receive at the same location in the same second
  could be counted over. Fine for manual counts; POS-era counts will lock the level.
- 🟡 A paid online sale is never refused at commit. If a manual count removed held units in the meantime, WH-01
  stops at 0 and the sale movement notes "Oversold by N — count this SKU". There's no alert for it yet (check the
  history).
- 🟡 Stock PostgreSQL / MongoDB paths are covered by the contract tests but weren't run locally.
- 🟠 **Privacy Notice doesn't mention the store locator yet.** It needs to say:
  - map tiles (OSM / MapTiler) are fetched by the visitor's browser and see their IP;
  - "Near me" location stays on the device;
  - Google Maps opens only when "Directions" is tapped;
  - any store CCTV statement once a store opens.

  Update the notice and its version before the first store is published (lawyer review).
- 🟠 **Map tiles: MapTiler key not saved yet** (owner TODO). Until then the locator and address map use public OSM
  tiles (light use only — see the Customer dashboard gap above).
- 🟡 Special days are stored and shown, but the admin form has no editor for them yet (weekly hours only). Add the
  editor before the first holiday season with a store.
- 🟡 Store photos (LOC-01 "photos") are not built; the store page is text + map.
- 🟡 "Open now" uses the device clock in IST; a phone with a wrong clock sees a wrong state (labels only, no
  business impact).
- 🟡 Locations PostgreSQL / MongoDB paths are covered by the contract tests but weren't run locally.

## "Show as sold out" demand test (2026-12-04)
- 🟡 Demand counts only come from signed-in "Notify me" alerts (guests sign in with OTP first). Sent alerts are deleted
  after 90 days (retention), so "already notified" fades after that — note the numbers before switching off.
- 🟡 Switching off sends every waiting alert at once (outbox). Fine for hundreds; for a very large list add batching.
- 🟡 Switched on another server, the store can show the old state for up to ~10 s (catalogue snapshot TTL).
- 🟡 Exchanges into a held piece are refused like a sale (it looks sold out).
- 🟡 PostgreSQL / MongoDB paths of `AlertStore.forProducts` are covered by the contract tests but weren't run locally.

## Customer dashboard (2026-11-30)
- 🟠 **OpenStreetMap is for light use.** Public OSM tiles and Nominatim allow modest traffic (Nominatim: 1 request
  a second per app, enforced on our server). Before launch traffic, add a MapTiler key and switch suggestions to
  Google in Settings → Maps (or a paid Nominatim host). Check the OSM tile usage policy for your volume.
- 🟠 **No CSP yet** — once a Content-Security-Policy is added, allow `tile.openstreetmap.org` /
  `api.maptiler.com` in `img-src`.
- 🟡 Review photos removed after an edit / delete may stay in a CDN or browser cache for up to a year
  (`/api/media/<id>` is `immutable`). Purge the CDN path on removal once a CDN is in front (`lib/storage/media.ts`).
- 🟡 Private review photos replaced in an edit stay attached to that review (owner can still see them) until the
  retention job for unattached / old photos exists (`lib/returns/photos.ts`).
- 🟡 Review photos are not auto-checked for faces / nudity; moderators check them by eye in Admin → Reviews.
- 🟠 (2026-12-03) Shiprocket answers delivery checks only (Admin → Shipping). Not built: creating Shiprocket orders /
  AWB / labels at dispatch, reverse pickups for returns, tracking webhooks — the adapter fails closed for those, staff
  still advance orders in the admin. Shiprocket's JSON field names are from common integrations (their reference is
  JavaScript-only); the admin Test must pass with the real account before going live. Delivery dates use the store's
  2 pm cut-off and skip Sundays only (no courier holidays). The 6 h per-pincode cache is per server instance.
- 🟡 Town / state names need `data/pincodes.json` (`pnpm geo:import-pincodes`, owner downloads the India Post CSV);
  until then they come from Shiprocket only (and the demo regions in development).
- 🟡 Couriers don't receive the map pin yet: no shipping provider adapter exists (labels show the address text).
- 🟡 Addresses saved before this change have no pin, no alternate number and no default until the customer
  edits them; the first one becomes default only when another is added or set.

## Notifications & security settings (2026-11-30)
- 🟠 **Existing customer emails are unverified.** With "Send emails only to verified addresses" on (default),
  customers who typed an email before this change get no order emails until they confirm it in
  Account → Settings. Nothing prompts them yet (no banner, no SMS nudge). Decide: a one-time prompt after sign-in,
  or switch the setting off until most have verified.
- 🟠 **New-device alerts fire once for every existing account** on its first sign-in after deploy (no device was
  known before). Expected, but tell support.
- 🟡 Checkout's contact step still collects an email without offering to verify it there.
- 🟡 Staff new-device alerts need a live email provider; without one they are only in the security log.
- 🟡 Session-length changes apply to new sign-ins (customers) and to the next request (staff idle); existing
  customer sessions keep the expiry they were created with.

## Admin providers, integrations, storage (2026-11-26 — asked for, from the AstroGaon panel)
- 🔴 **SMS provider not proven with a real send.** Admin → SMS providers is built and tested against a fake HTTP
  layer; request shapes come from the AstroGaon gateway. Before launch: add the real provider, send a test SMS,
  make it live, and place one test order to confirm the order templates' variables match the DLT text.
- 🔴 **Email, storage and social sign-in not proven against the real services.** All three are unit- and
  contract-tested with fake providers. Before launch: send a test email from Admin → Email providers; run the
  connection test on the real bucket, upload a product photo and open it; sign in with Google and Facebook once
  each from a phone. Run `/security-review` on this change (High tier: auth, uploads, email route).
- 🟠 **Existing photos are not moved when storage changes.** New uploads go to the active backend; older photos
  stay where they were written. A "move to the active storage" job (copy, verify, switch the row, delete later) is
  not built. Return photos (`return_photos`) always stay in the database.
- 🟡 Storage: photos are served through the store (private buckets). Serving straight from a CDN-backed public
  bucket would take load off the server; it needs a public base URL setting and `images.remotePatterns`.
- 🟡 Storage: an object written to S3 / R2 / the folder is left behind if the database row then fails to save
  (no clean-up of orphans).
- 🔴 **Turnstile and Sentry not proven against the real services.** Both are built and unit-tested with a fake
  HTTP layer. Before relying on them: save real Turnstile keys and request a sign-in code in a browser (the widget
  code in `components/security/human-check.tsx` has not run against Cloudflare's script); save a real DSN and
  confirm a test error appears in Sentry.
- 🟠 **Turnstile: cookie / storage use not confirmed.** The Cookie Policy inventory was not changed. Check
  Cloudflare's current statement on what Turnstile stores in the browser and add it to `COOKIE_INVENTORY` as
  strictly necessary if it stores anything. Lawyer to confirm the new Privacy Notice rows (Cloudflare, Sentry) and
  the cross-border transfer wording.
- 🟠 **Social sign-in: checkout has no social buttons.** They are on the account sign-in form only; the checkout
  contact step still uses the mobile code.
- 🟡 Social sign-in: Facebook's Graph API is called without a version (the app's default version). Pin one in
  `lib/auth/social.ts` if Meta's app dashboard asks for it.
- 🟠 **Push keys are saved but unused** (Settings → Push Notifications). To build: subscriptions store (3 engines),
  just-in-time permission prompt, service worker push handler, Web Push encryption (RFC 8291) for sending, a
  marketing consent purpose for offers, delete on sign-out / account deletion.
- 🟠 **AI keys are saved but unused** (Settings → AI Providers). To build with the first AI feature: daily spend
  cap, per-staff rate limit, output treated as untrusted and reviewed before publishing, provider in the Privacy
  Notice if customer data is ever sent.
- 🟡 Sentry reports server errors only; browser errors are not captured (would need the SDK or a small client hook).
- 🟡 Turnstile protects sign-in code requests only; coupon apply and place order are still rate-limit only.
- 🟡 Apple sign-in and Firebase push (FCM) have no settings: there is no iOS / Android app yet.
- 🟡 Twilio is not an SMS driver here: it sends free text, and this store sends DLT templates only.
- 🟡 Owner alerts on provider changes are sent by email once an email provider is live; until then audit + security log.

## Admin settings (2026-11-26)
- 🟠 **Commercial settings are still constants.** Free-shipping threshold, shipping fee, COD fee and limit, max
  quantity, return window, damage-report hours (`lib/config/store.ts` `STORE_CONFIG`) can't be edited in
  Admin → Settings. Three client components import the constant directly (`mini-cart`, `bag-view`, dev showcase),
  so a server-only override would make the bag show one threshold while the server charges another. Fix: pass the
  values from the store layout into `StoreUIProvider`, then add a "Store" group to `lib/settings/catalog.ts`. A
  change also alters the Refund notice text, so the notice version must be bumped with it.
- 🟠 **PostgreSQL and MongoDB not re-verified since the move to MySQL (2026-11-26).** The settings store and the
  MySQL fixes (rate counters in a transaction, deadlock handling on locks) pass on memory + MySQL. Run `pnpm test`
  with `TEST_POSTGRES_URL` / `TEST_MONGODB_URL` set before using those engines.
- 🟡 Pages prerendered at build don't hold saved settings until their first revalidation (storefront pages
  revalidate every minute; a save refreshes them at once).
- 🟡 A save reaches other server instances within 60 s (`REFRESH_MS`), not instantly. For a kill switch across many
  instances, a shared signal (Redis pub/sub) would make it immediate.
- 🟡 No settings yet for: per-event notification channels, SMS / email provider keys, Turnstile, Sentry, marketing
  automation, one-click checkout. Their adapters don't exist; add each group to the catalogue with its adapter.
- 🟡 Step-up (fresh authenticator code) guards the Payments group only. Consider it for Analytics secrets too.

## Security
- 🟡 With the own backend configured, rate limits are shared through the database (`rate_limits`, hashed keys); without it they are per process. At high traffic consider Redis for the counters (one DB write per limited request).
- 🟠 `clientIp` trusts the first `X-Forwarded-For` hop — correct only behind our CDN/host; confirm with hosting choice.
- 🟠 No Content-Security-Policy yet (baseline headers only, `next.config.ts`). Add a nonce-based CSP; tracker hosts to
  allow-list (M8): `www.googletagmanager.com`, `www.google-analytics.com`, `*.google.com` / `googleadservices.com`
  (Ads), `connect.facebook.net`, `www.facebook.com`.
- 🟠 Semgrep (SAST) not in CI yet; ZAP baseline needs a staging URL.
- 🔴 **No SMS / email provider yet.** OTP sign-in can't send codes on the live store (the demo SMS needs
  `ALLOW_MOCK_PAYMENTS`), and order messages wait in `notify_outbox`.

  Already done:
  - Payments: Razorpay.
  - Database: the own backend.
  - Payment reconciliation: the cron sweep calls `reconcilePending`.

  See docs/backend/go-live.md.
- 🔴 Pentest of the High-risk flows (OTP, checkout/payments, wallet/gift cards, refunds, admin/MFA, uploads, webhooks)
  before launch. `/security-review` of M5–M9 done 2026-11-25: no high-confidence findings
  (`docs/security/2026-11-25-security-review-m5-m9.md`); repeat it once the DB, gateway and providers are wired in.
- 🟠 Bot protection (Turnstile) covers OTP send and order tracking once its keys are saved; coupon apply and place
  order (PRD §7) are still rate limits only.

- 🟠 Guest cart is not merged into a signed-in customer's earlier cart (CART-04 merge on login — M6).
- 🟠 Paid-but-out-of-stock and duplicate payments go to `needs_review` — refunds need the gateway + admin (M7).
- 🟠 Real gateway redirect will be an external URL — extend `safeRedirect` with the gateway host allow-list.
- 🟡 Sentry reporting is built (server errors); it starts once the owner saves a DSN in Admin → Settings.

- 🟠 **GST document numbers: CA to confirm the format** before the first real invoice. Fixed 2026-11-30 (BILL-02):
  every series is `{PREFIX}/{FY}/{SEQ}` within 16 characters (`INV/2627/000001`, `CN/…`, later `MUM1/…` per store),
  `lib/orders/document-series.ts`. Invoices already issued in a dev / test database keep their old 18-character
  numbers (no production invoices exist yet).
- 🟡 POS store roles (`lib/pos/permissions.ts`) exist as a model only: no `store_staff` table, PIN sign-in or
  `/api/pos/*` yet (POS-M1). Discount limits are proposals (owner to set, POS.md §13 Q7).
- 🟡 Promotions can be limited to a channel (`channels: ["web"] | ["pos"]`) in code, but Admin → Promotions has no
  field for it yet (add with POS-M2 store-only offers).

## POS — M1a registers & sign-in (2026-12-01)
- 🟢 **POS-M1 is built** (M1a–M1d): sign-in, shifts and cash, selling and GST bills, UPI QR, void, reprint, store day,
  bank deposits.
- 🟡 POS customers (M2a):
  - The customer can't grant optional purposes at the counter, by design — there's no customer display or
    e-receipt link yet (POS-CUS-03 / POS-BILL-04), so they do it in their account.
  - There's no account UI for store bills yet: the API and the data export have them.
  - There's no Alpha Club QR scan to attach; the code is the only way.
  - The B2B buyer GSTIN is only format- and checksum-checked, not looked up (P1).
  - The register's notice text is read out by the cashier. A printed counter sign with the same text (POS-CUS-06)
    is an owner task.
- 🟡 POS discounts (M2b):
  - **The limits are proposals** (cashier 0%, store lead 10%), and "above 10% = owner" has no counter path. Owner to
    confirm (POS.md §13 Q7).
  - The reasons list is fixed in code.
  - There's no exceptions report or alert threshold yet (POS-RPT-04) — hand discounts show in Store today only.
  - Coupons use the demo coupon list (online and store share it). There are no store-only offers in the admin yet.
  - Gift card sale and Alpha Club join at the counter (POS-SALE-11) and spending coins / credit / gift cards
    (POS-PAY-05) are M2c.
- 🟡 POS wallet (M2c):
  - Gift card sale at the counter and Alpha Club join at the counter aren't built (CA / consent decisions, see
    owner TODO).
  - Store bills don't count towards the Alpha Club tier yet (tier = online spend).
  - Wallet tenders can't be combined with UPI QR.
  - A void returns wallet value straight away; a refund after the shift (a return) is M3.
- 🟠 POS returns (M3a + M3b done, M3c to come):
  - Online orders returned in store (BORIS, M3c) are built. Exchange of an online order at the store isn't —
    return it, then sell.
  - Without a bill and without a bill on the customer's number there is no return (owner's rule, 4 Dec 2026).
  - A UPI payout for a COD return made at a store is queued like an online one (`payout_pending`; the payout API is
    M7).
  - Leftover exchange credit (a new bill voided after an exchange) stays on that credit note and can only be spent at
    this store with a new exchange. There's no "pay out the leftover" action yet.
  - Same store only.
  - The return window is 7 days, or 30 for Alpha Club members (the online values) — owner to confirm the store policy.
  - The cash-back limit is ₹2,000.
  - Damaged returns aren't moved to a quarantine location; they're only left out of stock and shown on the credit
    note.
  - **The credit note format needs the CA's sign-off.**
- 🟡 POS store inventory (M4):
  - No quarantine location for damaged pieces (they're only taken out of stock).
  - "Sold but not in the system" doesn't open a count task automatically.
  - No label printing at the register (Admin → Labels).
  - No endless aisle (POS-SALE-09, P1) and no ageing report (POS-STK-07 part).
  - The low-stock level is fixed at ≤ 2.
  - The count preview shows product ids, not names.
  - Inter-state transfers need a delivery challan / e-way bill (CA).
- 🟡 POS reports (M5):
  - Lines removed from a bag before payment and unknown-barcode scans aren't recorded (the bag lives on the register
    until payment).
  - No card / UPI machine settlement reconciliation (POS-RPT-07) — needs the provider's file format.
  - Reports read up to 1,000 documents per query; there's no paging.
  - The GSTR-1 mapping (B2CS / B2CL, sections) needs the CA.
  - Alerts go by email only (no SMS / WhatsApp), and only when an email provider is live.
- 🟠 POS-M6 still open:
  - integrated card machines (POS-DEV-04 P1) — next: M7b (Pine Labs, Razorpay POS, Paytm, PhonePe; needs each
    provider's API docs + sandbox keys);
  - customer screen (M7a): the tablet polls every 1.5 s (no push); "rate us" isn't built; the consent question
    expires after 3 minutes; a cashier could physically tap the tablet — the SOP must say the customer taps;
  - label printing from the register;
  - click & collect (M7c) built. Open:
    - the online bag accepts only sizes in stock online, so a store-only size can't be ordered for pickup;
    - no last-day reminder and no admin list / report of collect orders;
    - GST place of supply for pickup orders needs the CA;
  - M7e security review (6 Dec 2026), lower-confidence items still open (insider / defence in depth):
    - 🟡 the customer's spend code approves "this bill", not an amount — a cashier could use the full coin / credit
      allowance (`lib/pos/wallet.ts`). Fix later: show the amount on the customer screen before the code is read.
    - 🟡 leftover exchange credit is store-wide, not bound to the customer (`lib/pos/wallet.ts`).
    - 🟡 the staff-purchase monthly limit sums the latest 1,000 bills of the month (`lib/pos/staff-purchase.ts`).
    - 🟡 register pairing-code guesses are limited per IP only (8 digits, 10 min).
    - Offline: every pack closing leaves its unused numbers as "cancelled, never issued" (about one block per shift)
      — the price of never reusing a number; the CA should confirm the GSTR-1 document summary.
  - offline selling (M7d) built. Open:
    - no lock / second sign-in while offline;
    - the queue lives in local storage (cleared browser data = unsent bills lost, numbers reported missing only if
      the register reported them);
    - prices up to 30 min old; scan only, no name search offline;
    - no admin screen for offline packs (API only);
    - CA to confirm the per-register offline series;
  - Hindi: the main register labels only (M6b). Dialog texts, server messages and the admin are still English;
  - F8 park key (park isn't built);
  - the pilot week and the **pentest of POS money flows**.
  - The register CSP still allows inline scripts (see the site-wide nonce CSP gap).
- 🟡 Staff purchase applies only to card / cash / machine payments — not with UPI QR (the QR path ignores it).
- 🟠 **UPI QR works only with the demo gateway.** Razorpay's QR API isn't wired yet (`createQrPayment` is absent, so
  the register refuses UPI QR). Use the card / UPI machine.
- 🟠 **UPI QR is confirmed by polling only** (every 3 s while the QR is on screen). There's no webhook, and "Stop
  waiting" doesn't close the QR at the gateway, so a payment made after that isn't picked up automatically. When the
  real gateway is wired: close the QR on cancel, add the signed webhook, and add a daily settlement check.
- 🟡 "Paid but not billed" UPI payments that couldn't be refunded automatically show as `refund_due` in Store today.
  Someone has to refund them in the gateway dashboard.
- 🟡 Void:
  - the window is fixed at 60 minutes, with no setting;
  - there's no exceptions report (POS-RPT-04) and no owner alert for voids;
  - card / UPI-on-machine voids rely on the cashier confirming that the machine void was done.
- 🟡 Bank deposits: no slip photo. Deposits vs Z cash are compared by eye (Store today shows "cash taken by shifts").
- 🟡 Store today: transfers waiting to be received aren't in the queue yet; it reads up to 1,000 bills per day.
- 🟠 **Store GSTIN / state, EDC provider, hardware, store return policy are unanswered** (POS.md §13). M1c refuses
  to bill for a store without a GSTIN.
- 🟡 Admins can unlock / reset PINs. "Store lead unlocks at the register" (POS-AUTH-02) comes with approvals in M2.
- 🟡 PIN rotation every 90 days is enforced at sign-in (the person asks for a new setup code). There's no
  advance reminder yet.
- 🟡 Expired POS sessions are deleted on the next use (SQL) or by a TTL index (MongoDB). Add a retention sweep for
  old SQL rows with the retention jobs.
- 🟡 Clock-in / out (POS-AUTH-06) is not built (P1).
- 🟡 Shifts (M1b):
  - Cash sales and refunds don't reach the drawer yet (M1c / M3), so expected cash = float ± movements.
  - The variance limit is one value for every store, with no per-store override.
  - There's no alert to the owner for a stale shift or a large difference — they're only visible in Admin → Shifts & cash.
  - The X / Z reports aren't printed yet (receipt printer in M1c).
  - The Z history is capped at the latest 300 rows per filter, with no paging.
- 🟡 Selling (M1c):
  - **The bill layout, cash rounding and the cash / PAN limits need the CA's sign-off** before the first real bill.
  - The GST rate table is still the demo one (`lib/pricing/gst.ts`).
  - Card / UPI on the machine are typed in from the slip. There's no settlement-file reconciliation yet.
  - Bills above ₹2,00,000 are refused, because PAN can't be recorded yet.
  - No void or reprint (M1d). A wrong bill can't be corrected yet — the register only makes new bills.
  - No customer, mobile number, B2B GSTIN, coupon, manual discount or park / recall at the counter.
  - The receipt prints with the browser's print dialog. Printer setup is still to come (owner to name the printer).
  - The admin bills list shows the latest 500 rows per filter, with no paging or GST export (POS-RPT-05).
  - Bill prefixes come from the store code (2 letters + 2 digits). Two stores that would clash are refused.
- 🔴 `/security-review` for the POS-M1a–M1d work (High tier: auth + cash) is not done yet. Run it before the store goes
  live.
- 🟡 POS PostgreSQL / MongoDB paths are covered by the contract tests but weren't run locally.

## Product codes & barcodes (planned — `docs/alpha-hood-store-kit/BARCODES.md`, 2026-11-30)
- 🟠 **CODE-53 POS lookup has no route yet.** `lib/pos/lookup.ts` is built and tested; `GET /api/pos/lookup` comes
  with the POS sign-in (POS-M1: enrolled device + PIN, store-scoped). Exposing it earlier would need a staff login on
  the counter, which POS-AUTH replaces.
- 🟡 Stock counts have no second-person approval (a store lead, POS.md §1). Anyone with `inventory.write` can post,
  and every count is audited (`stock.count`, changed / variance). Add lead approval for large variances with the POS
  roles.
- 🟡 A count sets the numbers seen at preview / post time. A sale at that store during the count isn't separated
  out (no count freeze). Count when the store is closed, or count a rack at a time.
- 🟡 Transfer scan-out must match the request exactly. A short parcel means fixing the request (cancel + new) — there
  is no "dispatch fewer" yet.
- 🟡 GS1 GTINs and supplier aliases (CODE-05 / CODE-06) aren't needed yet (owner: internal codes only); the index
  already supports GTINs.
- 🟠 **Hang tags (CODE-31) need the CA / lawyer's sign-off** on the Legal Metrology wording before printing for
  stores. The demo products still carry "[TO BE PROVIDED…]" manufacturer data; the server refuses to print hang tags
  until real manufacturer / country / net quantity and a customer-care contact are filled in.
- 🟡 CODE-61 (packing-slip card QR → a fixed help page) isn't built: there's no packing slip page yet. Use the same
  QR component when one is added.
- 🟡 The QR on hang tags and the `/q/` route weren't decoded by a real phone here (desktop Chrome has no
  BarcodeDetector). Owner test: scan a printed hang tag with a phone camera; it should open the product with the size
  selected.
- 🟡 `/q/` 308 redirects are cached by the CDN for 5 minutes (`s-maxage=300`); after an archive, an old tag can open
  the archived product page for up to 5 minutes.
- 🟠 **CODE-M2 scan checks are off until switched on** (Settings → Warehouse checks: `PACK_SCAN_REQUIRED`,
  `RETURN_SCAN_REQUIRED`; fail closed = off). While off, scanning is offered but optional. Switch them on once every
  packing table and the returns desk has a scanner and stock is labelled.
- 🟡 Camera scanning uses the browser's BarcodeDetector (Chrome on Android). iPhones / desktop Chrome have none, so
  they need a USB scanner or typed codes (a ZXing fallback needs the owner's OK).
- 🟡 Receiving at WH-01 posts each size line in its own transaction. Every line is idempotent on retry, so a failed
  Post can be re-sent safely, but a crash halfway leaves the batch partly posted until it's sent again.
- 🟡 Returns QC by scan refuses a mismatched item (422 + `return.item_mismatch` audit). There's no "held for review"
  queue yet: staff fail QC or re-check the parcel. Sellable vs damaged routing at QC (quarantine) isn't built.
- 🟡 Pack check: "jump to the oldest paid order containing this piece" (CODE-41 P1) isn't built.
- 🟠 **CODE-M1: barcodes not yet scanned on real hardware.** The Code 128 table is checked by tests (107 unique
  symbols, 11 modules each, Code 128 parity rule, start / stop codes, checksum), but no physical scanner or phone was
  available here. Print 5 labels on the owner's printer and scan them with the USB scanner and a phone before printing
  for stock (owner TODO).
- 🟠 **Thin bars at 203 dpi:** a 17-character size SKU gets 1-dot bars (0.125 mm) on a 50 mm label at 203 dpi, and the
  A4 65-up sheet also comes out thin. That's below what many scanners read reliably. The 300 dpi template is fine
  (0.169 mm). The UI warns about this. If the owner's printer is 203 dpi: test-scan first, or use wider labels
  (e.g. 75 × 25 mm), or shorter SKUs.
- 🟡 Label sources "receiving batch" and "stock-take variance" (CODE-30) aren't built (store stock changes have no
  printable batch view yet). Use "Scanned / typed codes" or the product source meanwhile.
- 🟡 Retail hang tag (50 × 75 mm with MRP, Legal Metrology fields, QR — CODE-22/31) waits for the first store
  (CODE-M4) and the CA / lawyer's sign-off on the declarations. Bag tags carry no price.
- 🟡 Label jobs aren't retained / pruned by any job yet (a row per print; small). Add to the retention schedule.
- 🟠 **CODE-M0 assumptions need the owner's OK** (BARCODES.md §12 Q1–3): SKU format, the type / colour code lists
  (`lib/codes/format.ts` constants — not yet editable in Admin → Categories), keeping today's SKUs. Change them
  before any tag is printed (CODE-M1); after that SKUs are locked.
- 🟡 Size SKUs stay admin-only in storefront data (deliberate, existing rule), so the Merchant feed derives the MPN as
  `{colour SKU}-{SIZE}`. A size SKU an admin typed by hand (e.g. a supplier code) isn't sent as the MPN, and `g:gtin`
  isn't sent yet (no GTINs registered). Fix when GS1 / supplier codes arrive: give the feed a server-side reader of
  record codes.
- 🟡 A size SKU locks as soon as it is saved (stricter than BARCODES.md CODE-03, which locks on first use). A typo
  in a hand-typed size SKU means removing the size (code retired) and adding it again. The colour SKU stays editable
  (the old one is retired and still resolves).
- 🟡 `catalog.codes` (override permission), aliases (CODE-06) and CSV `code_status` / `aliases` columns aren't built.
- 🟡 `product_codes` PostgreSQL / MongoDB paths are covered by the contract tests but weren't run locally.

- 🟠 Size SKUs are optional and mostly empty; code uniqueness is checked only in app code (`assertUniqueCodes`), not
  by a DB constraint → two editors / a CSV race can save the same code. Fix: CODE-M0 (`product_codes` PK + backfill).
- 🟠 Orders can be marked packed without checking the items → wrong size/colour shipped. Fix: CODE-41 pack check.
- 🟡 Admin code search scans every product document; no exact lookup. Fix: CODE-10/12 `resolveCode`.
- 🟡 Merchant feed MPN is `${sku}-${label}`, not the size SKU. Fix: CODE-70.
- 🟡 No barcode labels or scanning anywhere (receiving, returns, transfers, stock take). Fix: CODE-M1/M2/M4.

## POS (proposed — `docs/alpha-hood-store-kit/POS.md`)
- 🟡 POS is not in the PRD scope (PRD §2 non-goal) — waiting for the owner's approval and answers to POS.md §13.
  Prerequisites already visible in the code: no variant barcodes, a single stock pool (no locations), orders require an
  address + customer, GST assumes one warehouse state, consent sources are web/android/ios only.

## Product / design
- 🟡 Brand films (`brand_film` block, 2026-11-29): Admin → Homepage can switch the band on/off per layout, pick a
  film and edit its line and button, but can't upload a video. New films are made by a developer with
  `python -I scripts/build-brand-film.py <master> --id <id> --poster <s>` and then show up in the picker. The 9:16
  masters aren't used: phones get a 4:5 centre crop (logo film) or the whole 16:9 frame (store walkthrough).
- 🟡 Intro film (store walkthrough at the top, 2026-11-29): portrait phones get the 16:9 film full width, which is only
  ~220 px tall at 390 px and has small burned-in captions. A 9:16 or 4:5 cut of the walkthrough with captions placed for
  phones would fill more of the screen. The owner would need to supply that cut, and the build script would need a
  phone-master option like `--ultrawide`. Visitors with reduced
  motion / Data-Saver see the still until they press play or Sound on.
- 🟡 Brand loader (`components/store/alpha-loader.tsx`, 2026-11-29): the page-loading overlay covers store and
  checkout link clicks and back/forward only. A navigation started from code (`router.push`, e.g. after sign-in) shows
  no overlay; those screens have their own button loaders. The admin uses its sidebar pending eyes + skeletons, not
  the overlay. Content skeletons (bag, checkout, account, admin lists) were kept on purpose (layout shape, CLS).
- 🟡 Limited-edition signature: no real ambassador signature uploaded yet, so the write-on and the "Signed" stamp/tape
  words don't show. Upload it in Admin → Homepage → Limited edition (any size; Auto-fit or Use as uploaded).
- 🟡 Signature Auto-fit (`components/admin/upload-media.ts`) treats light pixels as paper. A signature in light ink
  (e.g. silver/gold pen) or on dark paper loses ink. Then use "Use as uploaded" with a transparent PNG.
- 🟡 Hero tapes on very wide screens: each half of the loop is sized for screens up to about 2560 px. Wider ones could show
  a gap at the end of the loop. Fix: raise `fillHalf`'s `minPx` (costs DOM nodes).
- 🟡 `docs/` is in `.gitignore`, so `docs/samples/outline-text-background/` (the owner's original sample, 2026-11-28)
  is only on this machine. Force-add it (`git add -f`) if it should be in the repo.
- 🟠 Trademark files (`docs/brand/trademark/`) are cut from a vector-traced logo concept. Before filing, confirm who
  owns the concept artwork and get a designer's final master. No clearance search has been done yet.
- 🟡 PLP-08 rail gallery (`components/listing/product-rail-gallery.tsx`):
  - **Only one colour has photos so far.** The rail turns real on-hanger photos once staff tag them in the style
    editor; only the DEMO "Heavyweight Oversized Hoodie — Black" has them (owner mock-ups in `public/demo/products/`).
    Every other colour shows a `GarmentArt` drawing turned side-on.
  - **Staff photos must share one frame.** Front, back and side need the same canvas, scale and hook position, or
    the garment jumps as it turns. Nothing checks this on upload. Fix: an aspect / transparency check in
    `prepareProductPhoto`, or a server-side cut-out and normalise step (needs an image library; owner OK first).
  - **No autoplay.** The reference component in `docs/rail.md` can turn garments one by one on its own; that would
    need a pause control (WCAG 2.2.2).
  - **Picking is automatic:** popularity, one colour per style, photographed colour first. Per-collection hand-picking
    belongs to PLP-07 admin merchandising.
  - PLP-08 is not in the PRD yet (owner to confirm the ID / priority).
- 🟡 Dev console warns "`params` accessed outside `<Suspense>`" on `/collections/[handle]` (instant-navigation hint for
  the existing `await params`); not caused by PLP-08 — consider `export const instant = false` or streaming the header.
- 🟠 All imagery is placeholder art — real photography + hero campaign crops (16:7 / 4:5) required (DESIGN.md §5).
  `next.config.ts` `images.remotePatterns` must allow the CMS asset host.
- 🟠 CMS provider not chosen — homepage blocks are editable only in `lib/cms/mock-home.ts`; CMS-02 preview mode pending.
- 🔴 **Legal Metrology** fields on every PDP (manufacturer/packer/importer, country of origin) are placeholders — the
  real values must come from the catalogue before launch (PRD §7, acceptance §13).
- 🟠 Shipping partner, reviews provider and coupons are mocks (refused in production): real EDD/COD rules (PRD §15 Q4),
  real reviews only from verified buyers (M6 "Write a review"), real coupons in the platform (M5).
- 🟠 BUY NOW opens the bag until checkout exists (M5 → straight to checkout).
- 🟠 Size charts are demo measurements — replace with measured spec sheets per style.
- 🟡 PDP-09 (complete the look, you may also like, recently viewed), PDP-04 fit quiz, PDP-10 notify me, PDP-11 Ask
  Alpha and the video tile are later milestones (P1/P2).
- 🟠 Help, account, wishlist, track-order, gift cards and Alpha Club routes still
  404. Category, collection and search links now resolve (M3).
- 🟠 Search is in-process over the mock catalogue — choose the hosted engine (Algolia / Typesense / Meilisearch or
  platform search) and load `SYNONYM_GROUPS` into it.
- 🟡 Single-filter landing pages are `noindex` like every filtered URL — make chosen ones (e.g. "black oversized tees")
  real collection pages with their own copy instead of indexing filter URLs.
- 🟡 PLP card hover shows the same placeholder art (second photo needed for the hover swap).
- 🟠 Homepage offers/claims (ALPHA10, combos, "up to 40%", COD, payment chips) are demo copy — publish only live offers.
- 🟠 UPI app tiles are neutral placeholders; real brand logos need licensed assets.
- 🟠 GST rate table, warehouse state, COD fee/limit, shipping fee, prepaid offer and coupons/combos are DEMO values.
- 🟡 Hood Coins (CHK-05) and one-click checkout
  (CHK-08) are P1.
- 🟡 HOME-07/09/10 (Shop the Look, Alpha Club band, #WearTheHood) are P1 (M9) — not on the homepage yet.
- 🟡 Size guide modal, mega-menu-on-hover (desktop) and mobile filter bottom sheet are M3/M4 items.
- 🟠 Lighthouse CI not set up and Lighthouse mobile not measured (the M8 "≥ 90" gate is unverified). RUM is live
  (`/api/rum` → admin Reports). Needs `@lhci/cli` (owner OK) and real images to measure the hero LCP.
- 🟡 No Playwright e2e yet (flows covered by route-level tests + a CDP script for now).

## Accounts, orders & returns (M6)
- ✅ (2026-12-02) ACC-01 done: phone OTP, email code, email + password and Google sign-up all exist and record
  `terms_privacy`. Remaining sign-in gaps:
  - 🟠 Contract tests for the new customer / credential behaviour ran on memory + MySQL only; run them on PostgreSQL
    and MongoDB (`TEST_POSTGRES_URL`, `TEST_MONGODB_URL`) before switching engines.
  - 🟠 Brute-force limits are per address + per IP + global; there is no progressive delay or CAPTCHA-after-N-failures
    beyond the Turnstile switch. Turn Turnstile on (Admin → Settings → Bot Protection) before launch.
  - 🟠 Password sign-in is single-factor. Customers who want more can use email/SMS codes only; there is no optional
    TOTP / passkey for customers yet.
  - 🟡 "Change email" keeps the old verified sign-in email until the new one is verified, but the old address is not
    notified of the change. Add an email to the old address once the email provider is live.
  - 🟡 The breached-password check fails open (service down → only the local rules apply). Logged as
    `password_breach_check_unavailable`.
  - 🟡 Password reset reveals "no account" (404) only AFTER a valid code for that address was entered, i.e. only to
    the address owner — accepted.
  - 🟡 Accounts started by email / Google have no mobile until checkout or Settings; SMS order updates and COD need it
    (enforced: `phone_required`).
- 🔴 (2026-12-02) **Homepage in production:** the built-in homepage comes from the mock CMS, which is refused in
  production (it holds DEMO offers), so the live home page shows the holding page even though Admin → Homepage now
  edits the hero, campaign band and SEO block. Still built-in only: promo band, collection tiles, offer tiles,
  trending tabs, Shop the Look, new arrivals, Alpha Club band, announcements, header / menu / footer. Next step: an
  "own" CMS provider that serves every block from Admin → Homepage (with the offers set to real running offers).
- 🟡 (2026-12-02) "Exclusive drop" layout: the header, menu drawer, footer Shop column and mini-cart add-ons now follow
  the drop (fixed). Still catalogue-wide: the search overlay's trending searches, the PDP's "You may also like" /
  complete-the-look rails and the /men and category pages — with the 27-product demo catalogue they show other
  products; with a real catalogue of only the drop's pieces they show only those.
- 🟠 (2026-12-02) Alpha Mascot Tee placeholders (from `pnpm catalog:add-mascot-tee`): price ₹2,499, 20 per size,
  manufacturer "to be confirmed" (Legal Metrology requires the real name and address on the PDP), weight 300 g —
  set the real values in Admin → Products before launch.
- 🟠 (2026-12-02) **Ambassador / limited-edition commerce rules not built yet** (only the homepage sections are):
  no per-customer purchase limit, no prepaid-only (COD off) rule for signed / limited pieces, no numbered pieces
  ("No. 37 / 100") on orders and invoices, no drop launch time / countdown, and no separate return policy for signed
  items (the Refund Policy must say it — lawyer). Decide these before the first drop.
- 🟡 (2026-12-02) Ambassador / limited sections: no video loop (GymYardHQ's `SceneVideo`) — needs a video upload
  pipeline. Animations not checked in a browser yet.
- 🟡 (2026-12-02) Homepage editor: no live preview before saving, no draft / publish step, and no per-slide click
  tracking. Uploaded hero images go through the product photo rules (JPEG / PNG, 600–6000 px).
- 🟡 (2026-12-02) PDP-10 guest "Notify me": the form isn't checked visually at 1440 / 390 / 360 px yet, and product
  cards (CARD-02 "Sold out · Notify me" on listings) still link to the PDP only. A guest who subscribes by email gets
  an email-only account; back-in-stock SMS needs a mobile on the account.
- 🟠 No list of active sessions/devices and no new-device alerts yet.
- 🟠 COD refunds to UPI are queued (`payout_pending`) — needs the gateway payout API + ops approval (M7). UPI IDs must be
  encrypted at rest once a database exists.
- 🟠 Return photos are stored in the database (`return_photos`, owner-scoped, EXIF stripped), never in a public
  folder. Still needed before scale:
  - move them to a private bucket with short-lived signed URLs (DB rows add backup weight);
  - a purge job for photos never attached to a return, and for return photos past their retention period.
- 🟠 Notifications are only queued (outbox) — SMS (DLT templates) / email providers and the delivery worker are pending.
- 🟠 Courier webhooks (shipped / delivered / NDR / RTO) not connected — staff advance orders in `/admin`; NDR handling pending.
- 🟠 Account deletion keeps addresses inside past orders (tax records) — confirm with the lawyer.
- 🟡 Wishlist and recent searches are kept on the device only (no account sync).
- 🟡 Store credit can't be spent at checkout yet (CHK-05, P1).

## Admin & ops (M7)
- 🔴 **Admin can't manage the store without a developer** — full list in `docs/admin/gap-analysis.md`. Homepage,
  menus, footer, announcement bar, categories/collections, coupons, combos, automatic/prepaid offers, looks, size
  charts, shipping/COD/GST/returns settings and feature flags are code constants or CLI-only. In production the mock
  CMS is refused and no real CMS adapter exists, so the homepage/menu/footer have no data source.
- 🟠 Staff, sessions, audit log and TOTP secrets are on the own backend (phase 5): TOTP secrets sealed with
  AES-256-GCM (`SECRET_BOX_KEY`), the audit log insert-only. Still needed: the key in the production secret store
  (owner TODO), and a database-level guard (a DB user without UPDATE/DELETE on `audit_log`).
- 🟠 Products can be created, edited, published and archived in `/admin/catalog` on the own backend
  (`COMMERCE_PROVIDER=own`). Still read-only: coupons and combos. On Shopify / Medusa, products stay read-only too
  (edited in that platform).
- 🟠 COD UPI payouts are recorded by hand (UTR) — needs the gateway payout API and a two-person approval above a limit.
- 🟠 No new-device / new-IP alert for staff sign-ins, and no WebAuthn (phishing-resistant MFA) yet.
- 🔴 **No email provider yet**, so on the live store "Forgot password?" (email code) answers 503 and the "password
  changed" notices aren't sent. Staff then need an owner's Reset link, or `pnpm admin:reset-link` on the server.
  - Fix: owner picks a provider (owner TODO), then add its adapter to `EMAIL_PROVIDERS` in `lib/notify/email.ts`
    and set `EMAIL_PROVIDER`.
- 🟡 "Forgot password?" step 1 answers the same for unknown emails, but returns a little faster for them (no email
  is sent). A careful attacker could time it, within the per-IP limit of 5 per 15 min.
  - Fix: send the email from a queue / after the response, so both paths take the same time.
- 🟡 The admin contract tests (incl. the new password-reset ones) only ran on memory on 2026-11-25. The local
  MongoDB test target timed out in setup (not running), and MySQL / PostgreSQL are commented out in `.env.test.local`.
  Re-run `lib/db/contract.test.ts` against all three databases before deploying migration `2026_11_28_008`.
  - 2026-11-29: on local MySQL, 119 passed and 3 failed, because the `alpha_hood_test` schema is behind: table `reviews`
    is missing and column `login_email` is unknown. Fix: run the migrations on the local `_test` database, then re-run.
  - 2026-11-29 (later): one full `pnpm verify` had 26 MySQL contract failures (duplicate keys, counts off). The file
    passed 126/126 alone, and the next full run was clean. Likely leftover rows or parallel runs sharing
    `alpha_hood_test`. Fix: give each test run its own key prefix, or clean up per test.
- 🟡 Reports chart uses plain CSS bars (`recharts` not installed — needs the owner's OK to add the package).
- 🟡 No notification bell feed in the admin topbar yet (counts only).
- 🟡 Missing negative tests: admin ticket reuse, COD payout marked paid twice, production setup without/with a wrong token.

## SEO, analytics & feeds (M8)
- 🔴 Trackers not validated: GA4 DebugView, Meta Events Manager (test events) and Google Ads conversions need the real
  IDs and a browser session — not done. Nothing loads until IDs are set, so the store is safe meanwhile.
- 🟠 Product feed has no `image_link` until real product photos exist (Merchant Center / Meta reject items without one);
  placeholder art and the generated OG cards must not be used as feed images.
- 🟠 The server-side analytics event queue (Meta CAPI / GA4 MP) and RUM samples are still in memory (lost on restart).
  Not moved to the database on purpose: queued events carry the provider access token. To persist them, store the
  event without the token and add it at send time. The customer notification outbox IS on the database (phase 5).
- 🟠 Help, About and FAQ copy is draft (owner + lawyer review); returns & cancellation pages redirect into the Refund &
  Cancellation Policy. Gift Cards and Alpha Club merch tiles still link to pages that don't exist yet (M9, P1).
- 🟡 Brand icons from the logo kit (bag, wishlist, delivery, returns, Alpha Club) are in `public/brand/icons/` but not
  used in the UI: the icon rule is Hugeicons only. Owner to decide (e.g. Alpha Club badge in M9 as a brand asset).
- 🟡 Logo kit colours differ slightly from DESIGN.md tokens (kit yellow #F5C80B vs `volt` #F4E04D; kit black #0A0A0A
  vs `ink` #111111). Tokens unchanged until the owner decides.
- 🟡 Logo SVGs are ~22 KB gzipped each (traced paths). Fine for now; a designer-cleaned master would be lighter.
- 🟡 Google product categories in the feed are mapped by category handle — check against the platform's final
  category list.
- 🟡 Server-side GA4 purchase is not sent (browser `purchase` only, to avoid double counting); Google Ads enhanced
  conversions and Meta CAPI for other events (AddToCart etc.) are not built.

## Mascot "ALPHA" (2026-11-24)
- 🟠 AI-generated mascot images have unclear copyright — designer / 3D artist to recreate the final character before
  trademark filing or merch (MASCOT_PROMPTS §8). Merch mockups are deliberately not on the site.
- 🟠 Homepage hero slides 2–3 and the collection tiles use mascot art because there is no campaign shoot yet; replace
  with real product/model photography when it exists (mascot keeps slide 1 and the in-between moments).
- 🟡 "Alpha Wolf Stride" has a fake (painted) checkerboard background — regenerate with a real transparent / plain
  background before using it for "new drop" banners.
- 🟡 Corner-peek widget (#14) not built: needs a transparent cut-out of the peek pose (current file has a grey panel);
  used on the 404 page instead.
- 🟡 Homepage mascot changes not checked in a browser (1440/390/360) or with Lighthouse; the homepage renders only with
  demo data (dev), production shows the coming-soon page (now with the hood-up mascot as its LCP image).
- 🟡 Unknown category / collection / product / help / legal URLs now render "Page not found" with
  `<meta name="robots" content="noindex">` but HTTP **200** (soft 404): `notFound()` runs inside `<Suspense>` after
  the shell has streamed, and `dynamicParams=false` is not supported with Cache Components. If search consoles report
  soft-404s, return 404 for unknown handles earlier (e.g. a proxy check against the catalogue).

## Growth pack (M9)
- 🔴 Wallet payments (coins, gift cards, store credit) are built as **payment instruments** (invoice/GST on the full
  total). The CA must confirm this, especially for Hood Coins (a discount would reduce the taxable value). If the
  answer is "discount", coins move into priceCart before launch.
- 🟠 Gift cards can't be bought online yet: that needs a checkout for a non-physical product, a GST decision
  (voucher taxed at issue vs redemption) and email delivery of the code. Staff issue them from the admin today.
- 🟠 Gift card, coin and credit ledgers live in memory (dev) — production needs DB tables with UNIQUE(reference),
  row locks (`SELECT … FOR UPDATE`) on balance changes, and the same all-or-nothing hold in one transaction.
- 🟡 A late gateway success after the wallet was released, when the balance is gone, goes to `needs_review`; ops must
  refund the card payment (admin queue for such cases not built).
- 🔴 Alpha Club, alerts, UGC, flows and the outbox live in memory — production refuses them (fail closed) until the
  database exists. Coins also need a scheduled expiry job (today expiry is applied when balances are read).
- 🟠 Referral fraud: a friend using a different device and a new address still passes. Add velocity limits
  (referrals per code per month) and an admin review queue before referral rewards become spendable.
- 🟠 No notification provider: WhatsApp (BSP + approved templates), SMS DLT templates and email are still pending;
  the outbox only queues. The cron sweep needs a scheduler (e.g. Vercel Cron every 15 min) and `CRON_SECRET`.
- 🟠 Early access to drops and a birthday reward (LOY-01) are not built (birthday needs a date of birth — new
  personal data, optional, must be added to the notice first).
- 🟠 Browse abandonment and wishlist reminders (LOY-04) need server-side browsing / wishlist data, which we don't
  keep (the wishlist is device-only).
- 🟠 Push notifications (PWA) need a push provider / VAPID keys and a consent purpose.
- 🟠 #WearTheHood photos are stored with the return photos in memory — production needs a private bucket, signed
  URLs and a purge job for rejected and withdrawn photos (retention: 30 days).
- 🟡 One-click checkout (CHK-08) and marketing automation (ANL-03) are flags and seams only; each provider needs its
  integration and a Privacy Notice entry before it is switched on.
- 🟡 Shop the Look uses placeholder art and demo looks; the CMS / platform should own looks and hotspots.
- 🟡 Size advice uses order history only; the height/weight quiz (PDP-04) is not built.
- 🟡 Not browser-checked at 1440/390/360; homepage M9 blocks render only with demo data (`pnpm dev`).

## Product (style) editor (2026-11-25)
- 🟠 **No per-size price.** Price / MRP are per colour, not per size (e.g. 3XL can't cost more). Adding it needs
  cart, pricing, PDP ("from ₹…") and feed changes.
- 🟠 **Web addresses of published colours are locked** because there is no 301 redirect manager (CMS-03). Add the
  redirect manager, then allow changes with an automatic redirect.
- 🟡 **Size SKU / barcode uniqueness is checked in the service, not by a database index.** The codes live inside the
  product document. Two saves at the same instant could both pass. Fix: a `product_codes` table / collection with
  UNIQUE(code), written in the same `writeMany` transaction.
- 🟡 **Order lines placed before 2026-11-25 have no HSN** (invoice shows "—"). HSN defaults per GST class are
  placeholders; the CA must confirm every HSN and rate.
- 🟡 **Products list:** bulk actions and CSV import / export are built (2026-11-25). Still missing:
  - a draft preview link;
  - bulk price changes (e.g. −10 % on a selection). Use CSV for now.
- 🟡 **CSV import is atomic per product, not per file.** A failure mid-way leaves the earlier products saved (they show
  as unchanged on re-run). Very large files run in the request; move them to a background job if imports of
  thousands of products become routine.
- 🟡 **CSV doesn't carry photos.** Photos and their hanger front / back / side tags are set in the editor; an import
  keeps a colour's existing photos and tags (`photosFromImages`).
- 🟡 **Shipping data isn't used yet:** packed weight and package size are stored, but nothing reads them until the
  courier adapter exists.
- 🟡 **Not browser-checked** at 1440 / 390 / 360 px.

## Own backend (2026-11-26 — `docs/backend/README.md`)
- 🔴 Phases 1–5 are on the database:
  - identity: consent, customers, sessions, OTP;
  - money: locks, carts, inventory, orders, payments, invoice series, store credit, Hood Coins, Alpha Club, gift cards;
  - after-sales: returns, return photos, privacy inbox, newsletter;
  - catalogue (`COMMERCE_PROVIDER=own`): products, categories, collections, reviews.

  - admin + growth: staff + MFA, audit log, rate limits, alerts, #WearTheHood, notification outbox, flow state.

  Still memory-only: the analytics event queue and RUM samples (see SEO & analytics). The phase 6 switch-over
  checklist (production database, secrets, backups, real catalogue) is the remaining step before going live.
- 🟡 Product photos are stored in the database (`product_media`) and resized by the Next.js image pipeline. At scale,
  move the bytes to object storage + CDN (same id / URL), which also lightens database backups.
- 🟡 Photos keep their pixel orientation, but the EXIF orientation flag is stripped. A phone photo shot sideways
  shows sideways. Export photos upright, or add a server-side re-encode (needs an image library; owner OK for a
  new package).
- 🟡 Uploaded product photos that no product uses are never deleted. They are public but unlinked; add a purge
  once storage grows.
- 🟡 Categories, homepage rail and collections are edited in `/admin/categories` and `/admin/collections` (2026-11-25).
  Still missing there: category banner / description / SEO fields, hiding a category without removing it, per-
  collection pin/bury order (PLP-07), and a schedule (start/end). Not browser-checked at 1440 / 390 / 360 px.
  Collection "used by" checks read combos and the mock CMS content in code; they move to the DB with the CMS.
- 🟡 Each server caches the catalogue snapshot for 10 s. With several servers, an edit can take up to 10 s to show on
  the others. The whole active catalogue is held in memory per server; that's fine for thousands of products, so
  revisit if it grows to tens of thousands.
- 🟡 Popularity (default sort) is 0 for new products and isn't computed from sales yet.
- 🟡 Listings break popularity ties by product id (SQL `ORDER BY id`). On PostgreSQL / MySQL a non-C collation could
  order `_`/digits differently from JavaScript. Only tie order is affected; the contract test will show it when it
  runs on those engines.
- 🟡 The product editor (`/admin/catalog/new`, `/admin/catalog/[id]`) is not browser-checked at 1440 / 390 / 360 px
  yet. Its API is covered by tests, and the store pages were fetched over HTTP on the own backend.
- 🟡 The per-contact privacy-request cap (3 a day) is a count followed by an insert. Two requests sent at the same
  instant could both get through. The per-IP route limit still applies; add a lock if this is ever abused.
- 🟡 Inventory `on_hand` is seeded per SKU from the product's opening stock the first time the SKU is used
  (`ensureSku`). On `COMMERCE_PROVIDER=mock` that opening stock is the demo data's.
- 🟠 MySQL and PostgreSQL stores are written but not yet run against a real server (contract tests skip without
  `TEST_MYSQL_URL` / `TEST_POSTGRES_URL`). Run them before relying on either engine.
- 🟠 The local MongoDB replica set (port 27018) is a manual process (`pnpm db:mongo:dev`); it isn't a Windows service.
- 🟡 No CI database matrix yet (MySQL + Postgres + Mongo service containers running the contract suite).
- 🟡 The retention clean-up runs only when `/api/cron/sweep` is called. Schedule it every 15 min (owner TODO). Queued
  `notify_outbox` rows are kept until a delivery worker exists.
- 🟡 There is no delivery worker reading `notify_outbox` yet (no SMS / email / WhatsApp provider).

## Payments — Razorpay (2026-11-27)
- 🟠 Built against Razorpay's documented API with a fake Razorpay in tests. It hasn't run against the real Razorpay
  test environment yet. Owner TODO: run the test-mode checklist in go-live.md §11 before live keys.
- 🟡 The redirect back from Razorpay isn't signature-checked. It doesn't need to be: that route only asks the API for
  the status. The docs don't publish the exact string Razorpay signs for links, so the code doesn't guess.
- 🟡 Payment link expiry is 16 minutes, just past the 15-minute stock hold. A shopper who pays at the very end can be
  confirmed after the hold expired. Then reconciliation either confirms (if stock was still free) or marks the order
  for review/refund (existing `needs_review` path). Watch for this in the first weeks.
- 🟡 COD refunds still go to UPI by hand (payout API not built).

## SMS (2026-11-27)
- 🔴 **No real SMS provider adapter yet.** The SMS pipeline is built and tested:
  - DLT template allow-list;
  - per-template variable allow-list;
  - outbox delivery worker with exclusive claims, back-off, retries and per-channel results;
  - OTP path;
  - `ops:check` blocker.

  The provider adapter itself is missing. I couldn't confirm MSG91's current v5 API from a first-party source: the
  docs pages render with JavaScript, and the public GitHub SDKs use legacy endpoints. Shipping a guessed request
  format would pass fake-API tests and fail with real SMS.

  Fix, once the owner picks a provider and shares its exact API (MSG91's panel shows the request for each approved
  template; Gupshup, Exotel, Twilio and AWS SNS publish static docs):
  1. add a factory to `SMS_PROVIDERS` in `lib/notify/sms.ts`;
  2. add a contract test against a fake API;
  3. run one real test send.
- 🟡 Email and WhatsApp channels record `no_provider`. Order updates by email/WhatsApp need those providers.
- 🟡 Delivery receipts (DLR) from the provider aren't read yet. "sent" means the provider accepted the message.

