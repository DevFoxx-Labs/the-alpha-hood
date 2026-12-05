# Owner TODO

Items only the owner can do. Never ticked off without the owner's confirmation.

## 2026-12-05 (after LB-M3 batch 2: lookbook discount, library pages, drafts, customer photos, films, background tool)
- [x] Lookbook discount rule — confirmed 5 Dec 2026: the default % starts at 20% (each look can have its own %;
      otherwise the default applies). Safety cap 50% in code.
- [ ] Optional: today a lookbook shown only on phones (or only desktop) still discounts every web cart (kept on purpose —
      see known-gaps). Say if you want it otherwise.
- [ ] Switch on Admin → Settings → Checkout → Lookbook "buy the whole look" discounts when ready (off = no discount).
- [ ] Make the look films and build them with `scripts/build-brand-film.py`, then pick them per look.
- [ ] Confirm the Privacy Notice line for #WearTheHood photos also covers showing them next to lookbook looks
      (lawyer review).

## 2026-12-03 (after the runway lookbook on the homepage)
- [ ] Shoot the lookbook: one head-to-toe cut-out per look (transparent PNG, tall, cropped tight), and decide which
      products each look shows in the rail. Then Admin → Homepage → Runway lookbook → Customise, for the full store
      and for the exclusive drop (switch "Edit content for").
- [ ] Until then: keep the placeholder looks only on a preview, or switch the section off in both layouts.
- [ ] Decide the lookbook font: Lexend Zetta (from the brief) or our Anton.

## 2026-12-06 (after POS-M7e: security review, pilot plan, pentest scope)
- [ ] **Pentest:** send `docs/alpha-hood-store-kit/POS-PENTEST-SCOPE.md` to 2–3 security firms (CERT-In empanelled if
      possible) for a quote. Fill in the contact, staging URL and dates (marked `<OWNER: …>`). We need a **staging
      server** for it (it doesn't exist yet — hosting is an open item).
- [ ] **Pilot:** choose the pilot store and the week; work through `POS-PILOT-PLAN.md` §1 (legal name, GSTIN, SMS,
      hardware, opening stock count, training).
- [ ] CA: offline packs leave unused numbers as "cancelled, never issued" — confirm how to report them in GSTR-1.

## 2026-12-06 (after POS-M7d: offline selling)
- [ ] To start: Admin → Settings → Warehouse checks → "Offline selling at the counter" on. Hours (4) and bill limit
      (₹10,000) are set there.
- [ ] Cashier SOP: when the red "Connection lost" bar shows, sell for cash only, give the printed OFFLINE BILL, and
      never clear the browser's data on a register. Close the shift only after the internet is back.
- [ ] CA: confirm a separate GST series per register for offline bills (e.g. `O7K2/2627/000001`) and how to show
      missing numbers in GSTR-1 (document summary).
- [ ] Store lead: when a bill says "short", count that size.

## 2026-12-06 (after POS-M7c: click & collect)
- [ ] To start: Admin → Settings → Warehouse checks → "Click & collect" on. Then, per store, Stores & locations →
      tick "Click & collect" and check its safety stock. Days to collect: 7 (change there if needed).
- [ ] Store SOP: check the Click & collect panel every morning and after lunch. Pick → "mark ready". Hand over only
      after the customer reads out the code — never without it.
- [ ] SMS: register DLT templates for "Ready for pickup" (variables: order number, store, date) and "Collected", then
      add them in Admin → SMS providers.
- [ ] CA: confirm GST for pickup orders (CGST + SGST of the store's state) and the invoice at collection.
- [ ] Lawyer: the new click & collect sentence in the Privacy Notice (v2026-12-16).

## 2026-12-05 (after POS-M7a: tablet customer screen + consent)
- [ ] A tablet per counter if you want the customer to choose offers / Alpha Club themselves (any Android / iPad with
      a browser). Pair: store lead → Customer screen → Pair a tablet → type the code on the tablet at `/pos/display`.
- [ ] Cashier SOP line: "the customer taps the tablet themselves — never tap it for them".
- [ ] Lawyer: check the new in-store consent sentence in the Privacy Notice (v2026-12-15, EN + HI).
- [ ] For M7b (card machines): tell me which providers you sign with, and get from each their **integration
      API documents + sandbox / test keys** (Pine Labs Plutus Cloud, Razorpay POS, Paytm EDC, PhonePe). Enter keys only in
      Admin (never in chat).

## 2026-12-05 (after POS-M6b: customer screen, Hindi)
- [ ] Ask a staff member who reads Hindi to check the register's Hindi labels (switch "हिं" in the header) and tell
      me what to change.
- [ ] For the customer screen: a second monitor (or a small display) on the counter PC. Open "Customer screen" in the
      register, drag it to the second monitor, press F11.

## 2026-12-05 (after POS-M6a: hardening, clock in/out, staff purchase)
- [ ] Decide the staff discount (Settings → Warehouse checks → "Staff discount on staff purchases", 0 % = off now) and
      the monthly limit per person (default ₹10,000).
- [ ] An employee privacy notice for staff (PIN hash, attendance, sales per person) — lawyer to review. This is not the
      customer Privacy Notice.
- [ ] Decide the rest of M6:
  - which card / UPI machine provider (integrated machine);
  - (customer screen and Hindi labels: built in M6b)
  - click & collect (P2);
  - offline selling (P2 — only if stores really need it).
- [ ] Before the store opens: run `/security-review`, a one-week pilot in one store, and an external pentest of the POS
      money flows (POS.md §15.7).

## 2026-12-05 (after POS-M5: store reports & alerts)
- [ ] Set the alert levels (Settings → Warehouse checks). The defaults are: more than 3 voids, ₹2,000 of hand
      discounts, 5 drawer opens without a sale, or 5 returns by one person in a day.
- [ ] Make sure an email provider is live (Admin → Email providers), or the alerts are only logged.
- [ ] Show the CA a GST month CSV: are the B2C / B2B / HSN / credit-note / document sections right for your GSTR-1?
- [ ] Tell me your card / UPI machine provider and send a sample settlement file, so the reconciliation (POS-RPT-07)
      can be built.

## 2026-12-04 (after POS-M4: store inventory at the register)
- [ ] Print rack labels (Admin → Labels → location labels) for each store's racks, so counts can be grouped by rack.
- [ ] Decide how often stores count (e.g. one rack a day, full count each month) and tell the store leads.
- [ ] Ask the CA: does a transfer between our warehouse and a store in the SAME state need a delivery challan? (In
      another state it needs a tax invoice + e-way bill.)

## 2026-12-04 (after POS-M3c: online orders returned at a store)
- [ ] Optional: Settings → Warehouse checks → "Cash-on-delivery orders returned at a store are refunded as". It's
      store credit only now (your choice); change it here if you ever want UPI or cash too.
- [ ] Update the Refund & Cancellation Policy (lawyer review): online orders can be returned at our stores, and COD
      orders returned there are refunded as store credit.

## 2026-12-03 (after POS-M3b: exchange, returns without the bill)
- [x] Decide returns with no bill at all → **refuse** (owner, 4 Dec 2026).
- [x] COD orders returned in a store → **store credit by default**, UPI / cash switchable by the admin (owner, 4 Dec 2026).

## 2026-12-03 (after POS-M3a: returns at the counter)
- [ ] Confirm the store return policy:
  - the window (7 days; 30 for Alpha Club);
  - categories that can't be returned;
  - the cash-back limit before a store lead must approve (₹2,000);
  - whether store credit should get the online 5% bonus.
- [ ] Show the CA a sample credit note: the series `CPU1/2627/000001`, the reference to the bill, and the tax
      reversal per line.
- [ ] Update the Refund & Cancellation Policy for store purchases once the policy is decided (the lawyer to review).

## 2026-12-03 (after POS-M2c: coins, credit and gift cards at the counter)
- [ ] Ask the CA: selling gift cards at the counter — when GST applies (at sale or at use) and what receipt the
      buyer gets. Until then gift cards are only issued from Admin → Gift cards.
- [ ] Confirm the Hood Coin rules for stores: the same as online (1 coin = ₹1, at most 20% of the items, earn 5 / 7 /
      10% by tier, usable after 30 days).
- [ ] The customer-approval SMS for spending uses the OTP DLT template. Check that the wording fits ("code to approve
      a payment") with the SMS provider.

## 2026-12-01 (after POS-M2b: discounts at the counter)
- [ ] Confirm the hand-discount limits: cashier 0% (always needs a store lead), store lead up to 10%, nothing above
      that at the counter. Also confirm the reasons list: damaged, display / last piece, price match, regular
      customer, our mistake, bulk order.
- [ ] Decide which coupons run in the store as well as online. Today every demo coupon runs on both.

## 2026-12-01 (after POS-M2a: customers at the counter)
- [ ] Have the lawyer check the updated Privacy Notice (version 2026-12-11, English + Hindi): the store-purchase rows,
      the card / UPI machine provider, and store bills retention.
- [ ] Put a small sign at the counter with the same words the register shows: we send a code to your phone; telling
      us the code means you agree to the Terms and Privacy Notice; the number is used for the bill, returns and your
      account, not offers.
- [ ] SMS: the counter code uses the OTP DLT template. Make sure the live SMS provider has it approved before the
      store opens.

## 2026-12-01 (after POS-M1d: UPI QR, void, deposits)
- [ ] Decide the payment gateway's UPI QR (Razorpay QR codes, or another provider) — until it is wired, the register
      takes UPI only on the card / UPI machine.
- [ ] Confirm the void rule: same shift, within 60 minutes, store lead approval. Tell me if you want a different
      window, or an owner alert for every void.
- [ ] Give finance (Admin → Staff) the "Finance" role so they can mark bank deposits as matched or disputed.
- [ ] Run `/security-review` on the POS work (M1a–M1d) before the store goes live.

## 2026-12-01 (after POS-M1c: selling & bills)
- [ ] Before the first real bill, fill in Settings → Legal: the company legal name and registered office address.
      Then fill in Stores & locations: the store's **GSTIN** (it must match the store's state). The register refuses
      to bill until all three are set.
- [ ] Show the CA a sample bill:
  - the layout (POS.md §8 / CGST Rule 46);
  - cash rounding to the rupee;
  - the bill series `PU01/2627/000001`;
  - the ₹2,00,000 cash and PAN rules;
  - the GST rates in `lib/pricing/gst.ts`.
- [ ] Name the receipt printer (80 mm thermal?) and the card / UPI machine provider.
- [ ] Decide the store's discount limits (cashier / store lead) — needed for manual discounts at the counter.

## 2026-12-01 (after POS-M1b: shifts & cash)
- [ ] Set the allowed cash difference at close: Settings → Warehouse checks → "Cash difference allowed at shift
      close (₹)". The default is ₹100.
- [ ] Make at least one person a **store lead**. Cash drops and big differences need their PIN.
- [ ] Decide the cash routine: float amount, when to drop to the safe, and who banks it (bank deposits come in M1d).

## 2026-12-01 (after POS-M1a: registers & sign-in)
- [ ] Answer POS.md §13 before selling starts (M1c):
  - the store's state + **GSTIN**;
  - the card / UPI machine (EDC) provider;
  - PC or tablet + receipt printer model;
  - the store return policy.
- [ ] To try the register: Settings → Warehouse checks → "Point of sale" on. Then:
  1. Stores & locations: tick "Sells at a counter" on the store.
  2. Registers & POS staff: add a register, open `/pos` on the counter device and type the pairing code.
  3. Add a person and give them the setup code in person.

## 2026-11-30 (after CODE-M0/M1: SKUs + barcode labels)
- [ ] Confirm the SKU format and the type / colour code lists (BARCODES.md §12 Q1–3) **before printing tags for stock**.
      Once printed, SKUs are locked.
- [ ] Tell me the label printer model and its dpi (203 or 300), and the label size (BARCODES.md §12 Q4). On 203 dpi a
      50 × 25 mm label gets very thin bars (see known gaps).
- [ ] When every packing table has a scanner and stock is labelled, switch on Settings → Warehouse checks
      ("Scan every piece before packing", "Scan returned pieces at quality check"). Decide who may override packing
      (today: owner and store manager).
- [ ] Before the first store: fill each product's manufacturer / packer / importer, country of origin and net
      quantity, and Settings → Legal customer-care phone / email. Then print one **hang tag** and have the CA / lawyer
      approve it. Scan its QR with a phone (it should open the product with the size selected).
- [ ] Test print: Admin → Catalogue → Labels → a product → 5 labels → print at 100 % / "Actual size". Scan them with the
      USB scanner (into Notepad) and a phone camera app, then tell me the result.

## 2026-11-30 (product codes & barcodes plan — `docs/alpha-hood-store-kit/BARCODES.md` §12)
- [ ] Confirm the SKU format `AH-{TYPE}-{STYLE}-{COLOUR}-{SIZE}` and approve the product-type and colour code lists.
- [ ] Decide: keep current product SKUs (recommended) or re-code before anything is printed.
- [ ] Choose and buy a thermal label printer (203 dpi, 50×25 mm gap labels) and a USB/Bluetooth scanner per packing table.
- [ ] Decide GS1 India registration now or later; tell us if suppliers already put barcodes on goods.
- [ ] Give the Legal Metrology tag details (manufacturer/packer name + address, customer-care contact) and get the
      tag text checked by the CA / lawyer.
- [ ] Decide whether the pack check is compulsory from launch and who may override it.
- [ ] Approve: in-house Code 128 encoder (no package) or `bwip-js`; camera fallback library or USB scanners only.

## 2026-11-29 (after OMNI-M0/M1: locations + store locator)
- [ ] Create a MapTiler account (MFA on), make a key restricted to your domain(s), and save it in
      Admin → Settings → Maps.
- [ ] In Admin → Stores & locations, fill in `WH-01`'s real warehouse address (private, never shown to customers).
- [ ] When the first store is ready:
  - add it (code like `MUM-01`, map pin, hours, phone);
  - set it to Open with "Show on the store locator";
  - have the Privacy Notice update reviewed (see known gaps).

## 2026-11-29 (omnichannel / POS design — `docs/alpha-hood-store-kit/OMNICHANNEL-SAAR.md` §5)
- [ ] Answer the remaining omnichannel questions (answered 2026-11-29: online-first, one warehouse, at most one
      store, store stock may serve online later, MapTiler):
  - store city/state and own vs franchise;
  - safety stock per size;
  - exact vs banded in-store availability;
  - area managers.
- [ ] Answer `POS.md` §13 (build vs buy, hardware, EDC provider, store return policy, discount limits, offline need, barcodes).
- [ ] CA: sign off the revenue definition (`OMNICHANNEL.md` HQ-02: COD and returns timing) and inter-state transfer documents.

## 2026-11-22 (after M0/M1)
- [ ] Decide the commerce platform: headless Shopify (A) or Medusa (B) — PRD §4.
- [ ] Provide legal entity details: company name, registered address, GSTIN, support email/phone,
      **Grievance Officer** name/email/phone — needed for the DPDP legal foundation.
- [ ] Confirm the final logo, domain and brand colours (PRD §15 Q2); current mark is DESIGN.md's proposal.
- [ ] Confirm demo commercial values in `lib/config/store.ts`: free-shipping threshold ₹999, max 5 per SKU, 7-day returns.
- [ ] Create a Sentry project (MFA on the account) and share the DSN as a secret.
- [ ] Enable branch protection on `main` requiring the CI workflow.
- [ ] Book the photography shoot (DESIGN.md §5) — all product images are placeholders.

## 2026-11-22 (after legal foundation + M2)
- [ ] Fill the legal/contact env values (`.env.example` → hosting env): `LEGAL_*`, `SUPPORT_*`, `PRIVACY_EMAIL`,
      `GRIEVANCE_OFFICER_*`. Appoint the Grievance Officer.
- [ ] Have a lawyer review Privacy (EN + HI), Terms, Refund & Cancellation, Cookie Policy, the retention schedule
      (`docs/legal/retention-schedule.md`) and the breach runbook (`docs/legal/breach-runbook.md`); a CA to confirm the
      GST record-keeping period.
- [ ] Fill the breach runbook contacts (incident lead, on-call, legal counsel).
- [ ] Choose the CMS (Sanity / Contentful / Strapi, or Shopify metaobjects if Option A).
- [ ] Choose email + WhatsApp/SMS providers (needed for request acknowledgements, OTP identity checks, newsletter opt-in).
- [ ] Confirm the new demo values in `lib/config/store.ts`: refund start within 2 days, damage report within 24 h, 18+ only.
- [ ] Provide social profile URLs (`SOCIAL_*_URL`) and confirm which payment methods/claims may be shown.

## 2026-11-22 (after M4)
- [ ] Provide Legal Metrology data per product (manufacturer / packer / importer name + address, country of origin) —
      or confirm it comes from the commerce platform's product fields.
- [ ] Choose the shipping partner (Shiprocket / Delhivery / …) and confirm COD fee (demo ₹49), COD max (demo ₹5,000),
      express fee (demo ₹99) and dispatch cut-off (demo 2 pm IST).
- [ ] Choose the reviews provider (Judge.me / Okendo / own) and supply measured size charts per style.
- [ ] Confirm which coupons are live (demo: ALPHA10, HOOD200, HOOD500) and set `SITE_URL` on the host.

## 2026-11-22 (after M5)
- [ ] Choose the payment gateway (Razorpay / Cashfree / PayU) and SMS provider (DLT-registered OTP template). Put the
      gateway webhook secret and API keys in the host's secret store (never in the repo).
- [ ] Set `OTP_PEPPER` (≥ 32 random characters) as a secret on the host; set `CHECKOUT_ENABLED` / `COD_ENABLED` only when
      the real gateway, SMS and database are live. Never set `ALLOW_MOCK_PAYMENTS` on the live store.
- [ ] CA to confirm the GST rate table (HSN classes, ₹2,500 slab) and the warehouse state; confirm shipping fee ₹79,
      COD fee ₹49 / max ₹5,000, UPI offer 5% (max ₹150), coupons and combos.
- [ ] Turn on MFA on the gateway and SMS provider accounts.

## 2026-11-23 (after M6)
- [ ] Confirm return rules: 7-day window, ₹99 fee after the first free return, 5% store-credit bonus, non-returnable
      categories (sunglasses, accessories, innerwear, perfumes), 24 h for damaged/wrong. Keep the Refund policy in sync.
- [ ] Lawyer: confirm what account deletion keeps (order and invoice records with the delivery address) and the
      store-credit forfeiture wording.
- [ ] CA: confirm the invoice layout and numbering (INV/<FY>/<6 digits>, issued at dispatch).
- [ ] Choose an email provider (email OTP, invoices) and a Google OAuth client if social sign-in is wanted.
- [ ] Set `ACCOUNTS_ENABLED` on the host only once the database and SMS provider are live.

## 2026-11-23 (after M7)
- [ ] Production: set `ADMIN_SETUP_TOKEN` (≥ 32 random chars) in the host's secret store, create the owner at
      `/admin/setup`, set up the authenticator, then delete the token from the host.
- [ ] Confirm the staff roles and money limits (support: refunds up to ₹5,000, no credit; store manager: refunds up to
      ₹10,000, credit up to ₹2,000; finance and owner: no limit).
- [ ] Decide where products / coupons are edited (Shopify / Medusa admin) — the store admin shows them read-only.
- [ ] OK to add `recharts` (~100 KB, admin only) for report charts? Plain bars are used until then.
- [ ] Choose a courier aggregator (Shiprocket / Delhivery) so shipping and delivery updates come by webhook.

## 2026-11-24 (after M8)
- [ ] Lawyer: review the updated Privacy Notice (Google Analytics, Google Ads, Meta Pixel + Conversions API, transfers
      outside India, retention) and the Cookie Policy — both now version 2026-11-24 (visitors are asked again).
- [ ] Create GA4, Google Ads and Meta Pixel accounts (MFA on each); give the public IDs (`GA4_MEASUREMENT_ID`,
      `GOOGLE_ADS_ID` + purchase label, `META_PIXEL_ID`) and put `GA4_API_SECRET` and `META_CAPI_TOKEN` in the host's
      secret store. Then validate in GA4 DebugView and Meta Events Manager (use `META_TEST_EVENT_CODE`, remove after).
- [ ] Set GA4 data retention to 14 months (the Privacy Notice says so) and turn off Google signals unless wanted.
- [ ] Merchant Center + Meta Commerce Manager: add `https://<domain>/feeds/products.xml` as a scheduled feed once real
      product photos exist; set shipping and returns in Merchant Center to match /help/shipping.
- [x] Brand assets: logo kit received 2026-11-24 and wired in (favicon, icons, header/footer/admin, share image).
- [ ] Review the draft About / FAQ / Shipping copy.
- [ ] OK to add `@lhci/cli` (dev only) for the Lighthouse CI gate? Lighthouse mobile ≥ 90 is unmeasured until then.
- [ ] At launch: set `SITE_URL`, then `ALLOW_INDEXING=true`, and submit `/sitemap.xml` in Search Console.

## 2026-11-24 (logo kit)
- [ ] Colours: switch the site's yellow accent to the kit's Wolf-eye Yellow #F5C80B and black to #0A0A0A? (today
      `volt` #F4E04D and `ink` #111111 — small visible change).
- [ ] Brand icons (bag, wishlist, delivery, returns, Alpha Club): use them in the UI instead of Hugeicons, or only as
      brand art (e.g. the Alpha Club badge in M9)?
- [ ] Before trademark filing: designer review of the master SVG and a trademark search (kit README).

## 2026-11-24 (mascot images)
- [ ] Review the mascot placements (`docs/brand/mascot/README.md`) in `pnpm dev`: homepage hero / tiles / promo band /
      "The Pack" band, About page, empty bag & wishlist, order success, size guide, track order, sign-in, 404.
- [ ] Copy edits: homepage hero now "Own the city / Hood up / Built to lead"; the third collection tile changed from
      "Knit club" to "Denim days" (links to /men/jeans) to match the denim artwork.
- [ ] Regenerate "Alpha Wolf Stride" (and a transparent "peek") if you want the runway banner and corner peek.
- [ ] Before merch / trademark: designer recreation of the mascot (owned files).

## 2026-11-23 (POS proposal — `docs/alpha-hood-store-kit/POS.md`)
- [ ] Approve or reject the POS scope change (PRD §2 lists offline POS as a v1 non-goal) and build vs buy (POS.md §0).
- [ ] Answer POS.md §13: stores and states (GSTIN per state), own vs franchise, hardware + EDC provider, store stock
      online or not, store prices/offers/coupons, store return & cash-refund policy, discount limits / staff discount /
      commission, offline need, GS1 vs internal barcodes.
- [ ] CA: invoice + credit-note format and ≤ 16-character series (also fixes the online series), cash rounding,
      e-invoice threshold, stock-transfer documents, s.269ST cash limit and Rule 114B PAN handling.

## 2026-11-25 (after M9 part 1)
- [ ] Confirm the Alpha Club rules (demo values in `lib/loyalty/config.ts` and the Terms): earn 5 / 7 / 10 per ₹100,
      Elite ₹15,000 / Legend ₹40,000 a year, 30-day member returns, coins expire after 365 days, leaving forfeits
      coins, referral ₹200 off ₹999+ and 200 coins, 50 coins per approved photo.
- [ ] CA: are Hood Coins a discount (reduces taxable value) or a payment / tender? Needed before coins can be spent
      at checkout (M9 part 2). Same question for gift cards (GST at issue vs redemption) and their expiry (RBI PPI
      rules: at least 1 year).
- [ ] Lawyer: review the new Terms sections (Alpha Club, #WearTheHood) and the Privacy Notice additions (2026-11-25).
- [ ] Choose a WhatsApp Business provider (BSP) and get the templates approved; SMS DLT templates for review
      request, back in stock and price drop.
- [ ] Set `CRON_SECRET` (≥ 32 random chars) on the host and add a scheduled call to `/api/cron/sweep` (every 15 min).
- [ ] Decide on one-click checkout (GoKwik / Razorpay Magic / Shiprocket) and marketing automation (Klaviyo /
      MoEngage / WebEngage) — each needs an integration and a Privacy Notice entry.
- [ ] Give staff the moderation rules for #WearTheHood (store manager / marketing have `ugc.moderate`).
- [ ] Review the demo looks ("The street uniform", "Winter layers") and real campaign photos for Shop the Look.

## 2026-11-25 (after M9 part 2)
- [ ] CA: confirm the wallet treatment — Hood Coins, gift cards and store credit are recorded as ways to pay (the
      invoice and GST are on the full price). If coins must be a discount instead, tell us before launch.
- [ ] Confirm: coins can pay up to 20% of an order's product value; order of use: coins → gift card → store credit;
      gift cards ₹500–₹10,000, valid 1 year.
- [ ] Decide whether to sell gift cards online (needs a payment flow + GST decision) — staff can issue them today.
- [ ] Give finance staff the gift card process: issue with a reason, send the code privately, block if reported lost.

## 2026-11-26 (own backend, phase 1)
- [ ] Create the local databases and a dedicated app user (not root):
      MySQL `CREATE DATABASE alpha_hood_dev …; CREATE DATABASE alpha_hood_test …;` and the same two in PostgreSQL.
- [ ] Put the credentials in `.env.test.local` (`TEST_MYSQL_URL`, `TEST_POSTGRES_URL`) and, to run the app on them,
      in `.env.local` — then run `pnpm test` (contract suite on all three) and tell me the result.
- [ ] Production database choice (MySQL / PostgreSQL / MongoDB Atlas) and hosting — the app supports all three.

## 2026-11-26 (own backend, phase 4 — catalogue)
- [ ] Decide when the store switches to `COMMERCE_PROVIDER=own` (own catalogue). Until phase 5 the admin staff store
      is memory-only, so on a live server products can't be managed yet.
- [ ] Prepare the real catalogue data: SKU, title, colour, sizes + opening stock, MRP and price, description,
      Legal Metrology details (manufacturer / packer / importer, country of origin, net quantity) per product.
      Demo products and reviews are only for local testing and must not be imported to the live store.
- [ ] Product photos (shot list per DESIGN.md §5) — the upload feature is the next catalogue step.

## 2026-11-26 (own backend, phase 5 — admin + growth)
- [ ] Generate `SECRET_BOX_KEY` (32 random bytes, base64) and put it in the production secret store — staff
      sign-in refuses to run in production without it. Keep a copy in the password manager: without it, staff TOTP
      secrets can't be read and everyone must re-enrol MFA.
- [ ] When the production database is created, give the app a database user that can't UPDATE or DELETE
      `audit_log` (insert + select only).


## 2026-11-24 (trademark files — `docs/brand/trademark/TRADEMARK.md`)
- [ ] Engage a trademark attorney/agent; run a clearance search for `THE ALPHA HOOD` and the wolf device (classes 25, 35).
- [ ] Confirm who created the logo concept and get a written copyright assignment (or have a designer finalise the
      master) before filing.
- [ ] Provide applicant details (legal entity, address, entity type for the fee tier) and date of first use / evidence.
- [ ] Decide B&W vs colour claim for the device marks, then file (word mark first). Use ™ only — never ® until registered.

## 2026-11-27 (own backend, phase 6 — switch-over, see docs/backend/go-live.md)
- [ ] Pick the production database host (Indian region, managed backups with point-in-time recovery) and create the
      deploy + app users (app user: INSERT/SELECT only on `audit_log` and `consent_records`).
- [ ] Put the secrets from go-live.md §3 in the host's secret store; keep `SECRET_BOX_KEY` in the password manager.
- [ ] Schedule `GET /api/cron/sweep` every 15 minutes with `Authorization: Bearer $CRON_SECRET`.
- [ ] Prepare the real catalogue file (template: docs/backend/catalog-import.example.json) and product photos.
- [ ] Do the first restore test from a backup and note RTO / RPO.
- [ ] Have a lawyer review the retention schedule (go-live.md §7) and set periods for the consent ledger, audit log
      and privacy requests.

## 2026-11-27 (payments — Razorpay)
- [ ] Open / finish the Razorpay account (business KYC, settlement bank account). Create test keys first.
- [ ] Run the test-mode checklist in docs/backend/go-live.md §11 on a preview, then tell me the result.
- [ ] Create the live webhook (URL + 3 events + secret) and put `PAYMENT_GATEWAY`, `RAZORPAY_KEY_ID`,
      `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` in the host's secret store. Turn on MFA on the Razorpay login.
- [ ] Lawyer review of the Privacy Notice change (Razorpay named as the payment processor; version 2026-11-27).

## 2026-11-27 (SMS)
- [ ] Pick the SMS provider (e.g. MSG91, Gupshup, Exotel, Twilio, AWS SNS) and open the account.
- [ ] DLT registration on a TRAI DLT portal (Jio / Vodafone-Idea / Airtel / BSNL):
  - register the principal entity (PE ID) and a sender ID (header);
  - register these templates, category *Service Implicit*:
    - OTP: "{#var#} is your The Alpha Hood sign-in code. Valid for 10 minutes. Do not share it.";
    - order confirmed, shipped, out for delivery, delivered, cancelled;
    - refund initiated;
    - return pickup scheduled, completed, rejected;
    - back in stock.

  Exact wording is up to you and the DLT portal; the app only fills the variables: order number, return number,
  product handle, OTP.
- [ ] Create the same templates in the provider panel. Send me the provider's API request for one template (from
      its docs or panel; never the key itself) so I can add the adapter.
- [ ] Put the provider key in the host secret store, and set `SMS_PROVIDER` and `SMS_TEMPLATES`.

## 2026-11-25 (after the admin catalogue work)
- [ ] Local production build (`pnpm build`) with the own backend needs `SECRET_BOX_KEY` in `.env.local` (32 random
      bytes, base64). Dev uses a built-in development key, so put that key's value in `SECRET_BOX_PREVIOUS_KEYS` at
      the same time, or staff TOTP secrets saved in dev can't be opened. Never reuse the production key locally.
- [ ] Confirm with the CA: HSN code and GST class for every product type (the editor's defaults are placeholders).
- [ ] Decide whether any size should cost more (e.g. 3XL). Per-size pricing isn't built yet.

## 2026-11-25 (admin password reset)
- [ ] Pick an email provider for transactional mail (e.g. Amazon SES, Resend, Zoho ZeptoMail, or your mail host's
      SMTP) and send me its name. Staff "Forgot password?" codes only work on the live store once it is connected.
      Put its API key in the hosting secret store (never in git); turn on MFA on the provider account; set up
      SPF / DKIM / DMARC for the sending domain.
- [ ] Make sure every owner's email is a mailbox you control long-term. Whoever controls that mailbox can reset the
      password (the authenticator code is still needed to sign in).
- [ ] Keep a second owner account, or server shell access, for the break-glass case (lost mailbox and phone):
      `pnpm admin:reset-link --email=… --reset-mfa`.

## 2026-11-26 (admin settings)
- [ ] Production: run the pending migrations through the deploy pipeline (`2026_11_28_008`, `2026_11_28_009`).
- [ ] `SECRET_BOX_KEY` now also encrypts everything saved in Admin → Settings. Keep it in the password manager;
  if it is lost, saved settings fall back to the host environment and must be entered again.
- [ ] Fill Admin → Settings → Legal & Grievance with the real company and Grievance Officer details, and have a
  lawyer confirm them.
- [ ] Decide which values stay in the host environment and which are managed in the admin (a value saved in the
  admin wins). Suggested: keep live Razorpay keys in one place only.
- [ ] Before adding a tracker ID in Admin → Settings → Analytics & Ads, confirm it is listed in the Cookie Policy
  and Privacy Notice.

## 2026-11-26 (SMS providers)
- [ ] Open the SMS provider account (MSG91 or Fast2SMS; 2Factor for sign-in codes only) and get the sender ID and
  templates approved for DLT. Template variables must be named / ordered as shown in Admin → SMS providers → Add.
- [ ] Admin → SMS providers: add the provider, send a test SMS to your phone, make it live.
- [ ] Production: run migration `2026_11_28_010_providers` through the deploy pipeline.
- [ ] Decide the email provider (SMTP with `nodemailer`, or an HTTPS provider without a new package) and the
  storage bucket (S3 or Cloudflare R2), so those two admin pages can be built.

## 2026-11-26 (Turnstile, Sentry, social sign-in, push, AI keys)
- [ ] Cloudflare → Turnstile → add a widget (mode Managed) for the store's domain; save both keys in
  Admin → Settings → Bot Protection; then request a sign-in code in a browser to confirm it still works.
- [ ] Sentry → create a project (MFA on the account); save its DSN in Admin → Settings → Error Tracking.
- [ ] Lawyer: confirm the new Privacy Notice rows for Cloudflare Turnstile and Sentry (version 2026-11-29).
- [ ] Decide the order to build: social sign-in, push notifications, or the first AI feature. Each is listed in
  `docs/known-gaps.md` with what it needs; until built, the keys saved in Settings are not used.
- [ ] Use separate keys for the live store and for testing; never reuse the AstroGaon project's keys here.

## 2026-11-29 (email providers, storage, Google / Facebook sign-in)
- [ ] Admin → Email providers: add your mailbox (e.g. Zoho), send a test email, make it live.
- [ ] Decide the storage: Amazon S3 or Cloudflare R2 (create a private bucket and a key limited to that bucket),
  or the server folder only if the server has a permanent disk with backups. Then Admin → Storage: save, test, use.
- [ ] Google Cloud → OAuth client (Web): add `https://<live-site>/api/auth/social/google/callback`; consent screen
  with your Privacy Notice and Terms links. Meta for Developers → Facebook Login: add
  `https://<live-site>/api/auth/social/facebook/callback`; app in Live mode. Save the IDs and secrets in
  Admin → Settings → Social Sign-in, then sign in once with each.
- [ ] Lawyer: Privacy Notice rows for Google and Facebook sign-in (version 2026-11-29).
- [ ] Production: run migrations `2026_11_29_011` and `2026_11_29_012` through the deploy pipeline.

## 2026-11-30 (notifications & security settings)
- [ ] Admin → Settings → Notifications: review which messages go by SMS (each SMS costs money and needs a DLT
  template) and by email.
- [ ] Admin → Settings → Security: confirm the defaults (verified-email only, new-device alerts on, staff idle
  30 min / 12 h, customer 30 days).
- [ ] Decide how to get existing customers to verify their email (see docs/known-gaps.md).
- [ ] Lawyer: Cookie Policy version 2026-11-30 (`ah_device`, `ah_oauth`, `ah_social_link`).
- [ ] Production: run migration `2026_11_30_013` through the deploy pipeline.

## 2026-11-30 (customer dashboard)
- [ ] Before launch traffic: MapTiler key (map tiles) and Google Geocoding key (address suggestions) in
  Admin → Settings → Maps. Restrict both keys (MapTiler: your domains; Google: Geocoding API + server IP).
- [ ] Decide who moderates reviews (`/admin/reviews`) and answers feedback (`/admin/feedback`), and how fast.
- [ ] Lawyer: Privacy Notice 2026-11-30 (addresses for someone else, location, reviews, feedback, map providers).
- [ ] Production: run migrations `2026_11_30_014` and `2026_11_30_015` through the deploy pipeline.

## 2026-12-02 (sign-in: email + password, email code, Google sign-up, mobile OTP)
- [ ] **SMS provider** (mobile codes): Admin → SMS providers → add the provider with its DLT `otp` template → Test →
  Make live. Until then mobile sign-in answers "unavailable" on the live store.
- [ ] **Email provider** (email codes, forgot password): Admin → Email providers → add the mailbox → send a test →
  Make live. Until then the Email tab's code / sign-up / reset answer "unavailable"; password sign-in still works for
  accounts that already have a password.
- [ ] Google sign-in: the OAuth client from the 2026-11-29 list (redirect `https://<live-site>/api/auth/social/google/callback`).
- [ ] Host secrets (once, not in the admin): `OTP_PEPPER` (≥ 32 random characters) and `SECRET_BOX_KEY`; optional
  `PASSWORD_BREACH_CHECK=off` only if outbound calls to api.pwnedpasswords.com are blocked.
- [ ] Turn on Bot Protection (Turnstile) before launch — it guards code sends and password sign-in.
- [ ] Lawyer: Privacy Notice 2026-12-02 (sign-in email, password hash, Google sign-up, breached-password check) and
  Cookie Policy 2026-12-02 (`ah_reset`).
- [ ] Production: run migration `2026_12_01_016_customer_login` through the deploy pipeline (additive; backfills
  already-verified emails as sign-in emails).
- [ ] Before launch: pentest the sign-in flows (part of the High-tier pentest in docs/known-gaps.md).

## 2026-12-03 (Shiprocket pincode check)
- [ ] Shiprocket: sign up free (shiprocket.in → Sign Up Free → I am Seller), verify mobile, complete KYC, add the
  pickup address. MFA on the account.
- [ ] Shiprocket → Settings → API → Configure → **Create API User** (an email *different* from your Shiprocket login,
  a strong password) → Generate API Credential.
- [ ] Admin → Shipping: enter that email + password, the pickup address's pincode, a parcel weight → Save → Test →
  Make live (authenticator code). Tell me if the test shows an unexpected answer.
- [ ] Town / state names: on data.gov.in search "All India Pincode Directory", download the CSV, then on the server
  `pnpm geo:import-pincodes <file.csv>` and restart.
- [ ] Lawyer: Privacy Notice 2026-12-03 (courier row: pincode-only checks with Shiprocket); confirm Shiprocket's
  legal entity name for the notice.

## 2026-12-02 (exclusive drop: Alpha Mascot Tee, hoodie, drop layout)
- [ ] Admin → Products → Alpha Mascot Tee: set the real price, stock per colour / size, manufacturer name + address
  (shown on the PDP — Legal Metrology), weight; check the photos and alt texts.
- [ ] The black hoodie is still the demo product — create the real one in Admin → Products (photos, price, stock) and
  pick it in Admin → Homepage → Product spotlights.
- [ ] Admin → Homepage: choose the landing page (or set `LANDING_LAYOUT=drop` on the host), customise the ambassador
  and limited-edition sections with the real ambassador photo and name.
- [ ] Decide the signed / limited rules (purchase limit per customer, prepaid only, numbering, return policy for signed
  pieces) — see docs/known-gaps.md.
- [ ] Production: run `pnpm catalog:add-mascot-tee --apply --production` once against the live database (or create
  the tee in Admin → Products with the photos in `assets/products/alpha-mascot-tee/photos`).

## 2026-12-01 (review photos, store replies, review / feedback emails)
- [ ] Lawyer: Privacy Notice 2026-12-01 (review photos, public store replies, review / feedback emails).
- [ ] Tell moderators what a review photo may not show (other people's faces, addresses, phone numbers, nudity).
- [ ] Check Admin → Settings → Notifications → "Reviews & help" and switch off any email you don't want sent.

## 2026-12-04 ("Show as sold out" demand test)
- [ ] Try the switch in Admin → Homepage → Product spotlights and Admin → Products (Demand test card) at 1440 / 390 px —
      it wasn't viewed in a browser here (admin sign-in needs your password + authenticator).
- [ ] Lawyer review of the Privacy Notice change (product alerts also counted, numbers only) — EN + HI, version 2026-12-04.
- [ ] Optional: set `TEST_POSTGRES_URL` / `TEST_MONGODB_URL` so the PostgreSQL / MongoDB contract tests run locally.
