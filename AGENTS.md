# Menutech — Repository Notes

Static admin site + customer menu widgets + Supabase backend + Flutter Android app.

## Layout
- `docs/` — the deployed website (GitHub Pages). `menutechUI.js` holds the customer-facing
  Web Components (`<menutech-platform-orders>`, `<menutech-footer>`, etc.). `adminOrders.html`,
  `adminMenus.html`, `adminOnlinePayment.html` are the admin pages.
- `supabase/functions/` — Deno Edge Functions: `stripe-payment`, `stripe-webhook`,
  `stripe-connect`, `gemini-chat`.
- `android/` — Flutter app for restaurant owners (order notifications, printer, chatbot widget).

## Online payment flow (customer + restaurant)
1. Customer picks `payment_method: 'online'` in the cart; order is created `status='pending'`,
   `payment_status='unpaid'`.
2. Restaurant accepts in the Android app → `status='accepted'`, `accepted_at` set.
3. Customer tracking shows the **Stripe Embedded Checkout** form at the top (step `Pay`).
   `stripe-payment` `create_order_checkout_session` with `ui_mode:'embedded_page'` returns a
   `client_secret`; the widget mounts it with Stripe.js `initEmbeddedCheckout` (the mount target
   is a Shadow DOM element, so the element — not a selector — is passed to `checkout.mount`).
4. On success the step `Pay` is checked and the flow advances to `Preparing`
   (`payment_status='paid'`, `status='preparing'`). `stripe-webhook` is the source of truth;
   the widget also calls `confirm_order_payment` for instant UI feedback.
5. If the customer does not pay within 10 minutes (from `accepted_at`) the order is cancelled
   via `cancel_order_payment` (service role, also expires the Stripe session).
- Cash / pay-at-restaurant orders skip the whole `Pay` step.

## Secrets (Supabase → Project Settings → Edge Functions → Secrets)
- `stripe_api` — Stripe secret key (`sk_...`).
- `stripe_publishable` — Stripe publishable key (`pk_...`), exposed to the browser via the
  `get_stripe_config` action so the widget can init Stripe.js.
- `stripe_webhook_secret` — the endpoint's signing secret (`whsec_...`). `stripe-webhook` also
  reads `STRIPE_WEBHOOK_SECRET` as an alias. Without it the function parses events **unsigned**
  (anyone could POST a fake `checkout.session.completed` and mark an order paid), so it must be
  set. Secrets apply immediately; no redeploy needed.
- `STRIPE_API_VERSION` (optional) — overrides the `Stripe-Version` header used by v2 API calls
  (defaults to `2026-10-28.endive`).

### Webhook endpoint (Stripe → Supabase)
- URL: `https://eemqyrysdgasfjlitads.supabase.co/functions/v1/stripe-webhook`
- Type: **Your account** (not "Connected accounts"). Destination charges keep the charge on the
  platform, and `account.updated` is delivered to the platform endpoint too.
- Events: `checkout.session.completed`, `checkout.session.expired`,
  `payment_intent.payment_failed`, `charge.refunded`, `account.updated`.
- `stripe-webhook` must stay deployed with JWT verification **off** (Stripe sends no
  `Authorization` header): `supabase functions deploy stripe-webhook --no-verify-jwt`.
- Quick check that the secret is loaded: an unsigned POST must answer `400 Invalid webhook
  signature`; `{"received":true}` means the secret is still missing.
- The signing secret is per endpoint **and per mode** (test vs live). `stripe listen` prints a
  different secret that only works while that CLI is running.

## Stripe Connect accounts (online payments activation)
`stripe-connect` creates connected accounts with the **Accounts v2 API** (`POST /v2/core/accounts`).
Stripe blocks creating Accounts via `POST /v1/accounts` for new Connect integrations
(`accounts_v1_support`), which returned the error the admin saw in `onlinePayment.html`.
- Account creation is JSON + `Stripe-Version` header (v2 namespace; v1 uses form-encoding).
- Config mirrors the old `type=express`: `dashboard:"express"`, merchant `card_payments`,
  recipient `stripe_balance.stripe_transfers`, and `defaults.responsibilities` both `application`
  (required when `dashboard` is `express`).
- Onboarding uses `POST /v2/core/account_links` with
  `use_case.account_onboarding.{return_url,refresh_url}`. The **legacy test-mode sandbox only
  partially supports API v2**, and creating a v2 account link for an account with a `recipient`
  configuration is rejected there (`Please switch to an account created in a sandbox to test`), so
  the code falls back to the v1 endpoint `POST /v1/account_links` (v1 endpoints accept v2 Account
  IDs). To test v2 end-to-end, use a **general sandbox** instead of the legacy test-mode sandbox.
- Status reads (`get_account_status`) use `GET /v1/accounts/{id}` as the **source of truth** for
  `charges_enabled` / `payouts_enabled` / `details_submitted`: the v1 retrieve endpoint is fully
  supported (even for accounts created through v2) and returns those booleans directly. A v2 read
  (`GET /v2/core/accounts/{id}?include[]=...`) is only a fallback, and stored values are the last
  resort. In v2, outstanding requirements live under `requirements.entries` (not
  `currently_due`/`past_due`) and capabilities under
  `configuration.<config>.capabilities.<cap>.status === "active"`; this is why v1 is preferred for
  a plain boolean status.
- The flat `menutech_stripe_accounts` columns are derived via `mapV2AccountToRecord()` for the
  create/fallback paths, so the UI and `stripe-webhook` (which handles v1 `account.updated`) need
  no changes.
- Login links (Express Dashboard) keep using `/v1/accounts/{id}/login_links`; v1 endpoints accept
  v2 Account IDs.
- `link_existing_account` re-attaches an `acct_...` that already exists in Stripe (validated with
  `GET /v1/accounts/{id}` before upsert). Needed because `disconnect_account` only deletes the local
  row, so without it the only way back was creating a brand-new account and orphaning the old one.
  It has no UI on purpose: it is an API-only escape hatch, so the admin page stays free of test or
  maintenance controls.
- Account creation retries without the `recipient` configuration when the sandbox rejects the full
  v2 payload, then tries to add `recipient` in a follow-up `POST /v2/core/accounts/{id}`. The
  merchant-only path keeps "own Stripe" working; commission mode stays blocked until an account can
  actually receive transfers.
- Commission % autosaves on change (debounced, no Save button). The rate is always stored; the mode
  only flips to `menutech_commission` once `can_receive` is true, so a fee is never charged to the
  platform by accident.
- **The legacy test mode cannot test Accounts v2.** Stripe's Connect testing guide: connected
  accounts created with the Accounts v2 API exist only in live mode, a sandbox key cannot act on
  them, and "if your account still has the legacy test mode sandbox, this also applies to its
  keys". That is why Express onboarding started from the legacy test mode never finishes
  (requirements never clear) even when every form is filled with valid test data. Fix: create a
  **Sandbox** (Dashboard → Sandboxes), switch `stripe_api` / `stripe_publishable` /
  `stripe_webhook_secret` to that sandbox's values, and create the connected accounts again there.
- `get_account_status` returns `disabled_reason` (v1 `requirements.disabled_reason`) and
  `requirements_errors` (`requirements.errors[].requirement/reason`); `onlinePayment.html` renders
  them in the "Stripe still needs…" note, which distinguishes a half-filled account
  (`requirements.past_due`) from a rejected one (`rejected.*`) or one under review (`under_review`).
- Onboarding test values: phone `0000000000`, DOB `1901-01-01`, SSN `000000000` (last 4 `0000`),
  address line 1 `address_full_match` (real city/state/ZIP), bank routing `110000000` + account
  `000123456789`, and `000-000` as the SMS code when a test account asks for one.
- **Stripe does not let the platform write identity data on these accounts.** For accounts created
  through Accounts v2 (Express dashboard) `POST /v1/accounts/{id}` answers *"This application does
  not have the required permissions for the parameters 'business_type', 'external_account',
  'individual', 'tos_acceptance'"*, and v2 refuses ToS on behalf (`tos_acceptance_on_behalf_not_allowed`
  — "TOS cannot be accepted on behalf of accounts when requirement collection is stripe"). Only the
  hosted onboarding form can collect those fields, so there is **no API-only way** to finish the
  onboarding: the restaurant fills the form once (or the platform moves to a Sandbox). Do not add a
  "fill the form for me" button; it cannot work on this account type.
- Test-mode cleanup before switching `stripe_api` to live keys is SQL, not UI (the admin page stays
  free of maintenance controls):
  `delete from menutech_stripe_accounts;` plus
  `update menutech_restaurant_payment_configs set payment_mode = 'none';`.
  Stripe has no delete endpoint for Express/v2 accounts, so their test accounts stay in Stripe;
  `POST /v2/core/accounts/{id}/close` closes one if it ever needs to be unusable.
- `disconnect_account` stays per-restaurant and does not close the Stripe account, so it can be
  re-attached later with `link_existing_account`.

## Online payments: roles & activation
- Activation is **admin-only**: `ADMIN`/`SUPERADMIN` enable the service (`menutech_restaurant_payment_configs.service_status`)
  and choose the mode (`own_stripe` vs `menutech_commission`) from `onlinePayment.html`. There is
  no customer-facing subscribe button.
- Restaurant `OWNER`s may open `onlinePayment.html` and see **only their own** read-only status,
  movements, and — when the mode is `own_stripe` — a "Connect with Stripe" button. They never see
  the admin sections (Service Access / General Account Information).
- `stripe-connect` resolves the caller's own `user_id` when no `target_user_id` is sent, so an owner
  can create/reuse their own onboarding link without extra permissions. `isPrivileged` includes
  `ADMIN`, `SUPERADMIN`, `DEVELOPER`, `CS`, `ADMINCS`.
- `index.html` shows the Online Payment card to an owner only when `profiles.services_enabled.online_payment === true`.
- Returning from Stripe (`?stripe_return=true`) must call `get_account_status` before rendering;
  it does **not** happen automatically otherwise, and Supabase still holds the pre-onboarding values.
  The return/refresh URLs also carry `owner_id` so an admin reopens the same restaurant instead of
  falling back to the first one in the sidebar.
- The owner "connect Stripe" panel is shown for **both** `own_stripe` and `menutech_commission`,
  because commission mode also needs the restaurant's bank account (captured by Stripe onboarding).
- `disconnect_account` only deletes the `menutech_stripe_accounts` row (Stripe cannot delete Connect
  accounts) and resets `payment_mode` to `none`, keeping `commission_rate`. Reconnecting therefore
  creates a **new** Stripe account, leaving the old one orphaned — so switch modes with the mode
  buttons, never by disconnecting.
- `adminStartStripeConnect` must not force `payment_mode = own_stripe` unless the mode is `none`;
  doing so silently overwrote an authorized commission config. The commission tab has its own
  `adminConnectPayouts` button that only opens onboarding.

## Charge types: destination + restaurant-paid Stripe fee
Both modes use **destination charges**: `payment_intent_data[transfer_data][destination]` (NOT
top-level `transfer_data[destination]`, which is not a valid Checkout parameter) plus
`payment_intent_data[application_fee_amount]`. The platform is the merchant of record and Stripe
debits its processing fee from the platform's balance. Express accounts force
`defaults.responsibilities.fees_collector = "application"`.

The customer pays only the order total (no surcharge). The platform pays Stripe's processing fee
and recovers it through the application fee, so the restaurant bears the fee:

- `own_stripe`: application fee = estimated Stripe fee (`STRIPE_FEE_PERCENT` /
  `STRIPE_FEE_FIXED_CENTS`, default 2.9% + 30¢). The restaurant receives `order_total - fee`;
  Menutech nets 0.
- `menutech_commission`: application fee = estimated Stripe fee + `order_total * commission_rate`.
  The restaurant receives `order_total - commission - fee`; Menutech keeps the full commission.

`estimateStripeFeeCents()` is an estimate: set the env vars to match your Stripe pricing
(international cards cost more).

Readiness: **both** modes need the account to **receive** funds (`capabilities.transfers === "active"`
OR `payouts_enabled`). `charges_enabled` is for direct charges and is **not** required: the platform
processes the card and sends a destination transfer, so a recipient-only Express account works.
`resolveReceivingAccount()` returns all three and each action checks `ready`.

PaymentIntent metadata (`payment_intent_data[metadata][...]`) is set alongside session metadata so
`payment_intent.payment_failed` and `charge.refunded` can find the order; those events do not
inherit the Checkout Session metadata.

Stripe has no API to push money to a bank account without a connected account, so restaurants in
commission mode still complete Connect onboarding once to enter their bank account. The payout
to their bank is automatic afterwards. `stripe-webhook` stores `payment_mode`, `charge_type`,
`commission_rate`, `commission_amount`, `stripe_fee_pass_through`, `net_amount` and
`destination_account` in `menutech_payment_logs.payload`.

## Conventions
- Customer client is anonymous; `menutech_orders` has public INSERT/SELECT RLS but **no public
  UPDATE** policy. Any customer-triggered state change must go through an Edge Function using the
  service role (e.g. `cancel_order_payment`), not a direct table update.
- Validate JS with `node --check docs/menutechUI.js`; type-check edge functions with
  `npx esbuild supabase/functions/<fn>/index.ts --bundle=false --outfile=/tmp/out.js --loader:.ts=ts`.
- **Timestamps must be UTC.** The Flutter app must write timestamps with
  `DateTime.now().toUtc().toIso8601String()` (never `DateTime.now().toIso8601String()`, which emits
  local time with no offset and Postgres then stores it as UTC). A skew here made `accepted_at`
  land hours in the past and every 10-minute timeout check cancelled online orders instantly.
  As a safety net, `docs/fix_order_accepted_at_timezone.sql` clamps `accepted_at >= created_at`
  with a DB trigger, and the web/admin/app timeout checks ignore `accepted_at < created_at`.
- `docs/adminMenus.html` is the menu editor shown inside the Android WebView ("My Menu"), so it
  must work at 360–430 px. A flex child holding inputs needs `min-width: 0`; without it the
  input's intrinsic width pushes the row's icons outside the card (the dish delete icon used to
  spill out). The `@media (max-width: 640px)` block trims the container/category/dish padding and
  removes the 40 px `.dishes-container` indent so the three dish icons fit; the name, price and
  description text must not be resized.

## Agents control: presence + activity history (`docs/control.html`)
`control.html` ("Agents Control") is a read-only monitoring panel for **ADMIN / SUPERADMIN**
(not DEVELOPER). The index card is hidden by default and shown only for those two roles; the
page also re-checks the role and redirects everyone else. Non-owner accounts are called
"agents" in the UI.

Setup is one SQL file: `docs/add_user_activity_and_presence.sql`. It creates
`menutech_user_activity`, RLS, the `mt_is_control_admin()` / `mt_force_logout()` /
`mt_prune_user_activity()` / `mt_delete_user_activity_range()` functions,
`profiles.session_revoked_at`, and adds the table to the `supabase_realtime` publication.
Re-run it after pulling; it is idempotent.

How tracking works:
- `docs/supabase.js` imports `activityTracker.js`, so every page that already imports the
  shared client is covered without adding script tags. Only `control.html` and owners are
  skipped; the dashboard (`index.html`) is tracked once the user is authenticated.
- One tiny row per page view and per `window.MTActivity.log(action, detail, opts)` call.
  A BEFORE INSERT trigger overwrites `user_id` with `auth.uid()` and copies `username`/`role`
  from `profiles`, so a client cannot spoof another user. Field lengths are capped.
- Pages that work on a selected restaurant call
  `window.MTActivity.setContext({ id, name, domain })` on load and on every context switch,
  so rows carry the restaurant name. The context is scoped to the page that set it, so it
  never leaks into an unrelated module.
- Online status uses the public Realtime presence channel `menutech-staff` (in-memory, **no
  DB writes**). Each tab uses a unique key, so multiple tabs are grouped under one user. The
  payload is only `user_id`, `page` and `online_at`; names, roles and restaurant names stay in
  the admin-only activity table.
- History is kept server-side (45-day retention). The page shows **one day at a time**: the
  date input plus previous/next/Today buttons query `[local 00:00, next local 00:00)` with a
  limit of 1000 rows, and new inserts are appended via Realtime only when they fall inside the
  selected day. There is no polling and no local history cache.
- The activity table has labelled columns (Time, Agent, Action, Page, Restaurant, Detail)
  and shows the full selected day; there is no hour-of-day filter.
- "Delete this day" calls `mt_delete_user_activity_range(p_start, p_end)` with the same local
  day boundaries and is admin-only. It is an explicit, per-day action; normal cleanup stays
  automatic: `mt_prune_user_activity(45)` runs at most once per day from the control page
  (localStorage guard) and is also scheduled daily by pg_cron when the extension is installed.

Forced logout:
- "Close session" calls `mt_force_logout(target_user_id)`, which only ADMIN/SUPERADMIN can
  execute. It writes `profiles.session_revoked_at = now()` and logs the action.
- Every tracked tab checks that column on page load and every 60s while visible. When it is
  newer than `last_sign_in_at`, the tab calls `supabase.auth.signOut()` (global scope) and
  redirects to `index.html?session_closed=1`, which shows a toast.
- This closes the current session, it is not a ban: a fresh login gets a newer
  `last_sign_in_at` and works normally.

Resource notes: activity rows are ~200–400 bytes, the tracker does one indexed profile read
per page load plus one tiny `session_revoked_at` read per visible minute (the forced-logout
check), and presence adds no database traffic. Do not add per-second polling or store full
page payloads in `detail`; that is what the caps and retention are for.

## Restaurant control (`docs/restaurantControl.html`)
Read-only monitoring panel for **ADMIN / SUPERADMIN** (not DEVELOPER). It shows the orders,
reservations and cancellations that arrive at every owner account, in a live table. The
dashboard card (`card-restaurant-control`) is hidden by default and shown only for those two
roles; the page re-checks the role and redirects everyone else.

No SQL migration is needed: ADMIN/SUPERADMIN already read every order and reservation through
the `is_admin_or_superadmin()` RLS policies, and both tables are in the `supabase_realtime`
publication (`fix_public_orders_rls.sql`, `reservations_schema.sql`). If live rows do not move,
check those two things before touching the page.

- One subscription per table (`restaurant-control-orders`, `restaurant-control-reservations`),
  no filter: `INSERT` prepends the row and adds a "New order/reservation" event to the live feed,
  `UPDATE` replaces the row and emits a "cancelled" event the first time `status` becomes
  `cancelled`/`rejected` (deduped with `state.announced`, seeded from the loaded rows), and
  `DELETE` removes it. Cancellations are status changes, not separate rows.
- The table is loaded from `menutech_orders` + `menutech_reservations` filtered by `created_at`
  (local day boundaries converted to UTC), restaurant and a 2000-row cap per table. Type, status
  and free-text filters are client-side; restaurant and date filters re-query.
- Restaurant labels come from `profiles.username`/`domain`; `menutech_restaurants.name` is a
  best-effort override because its RLS policy does not list SUPERADMIN.
- The detail modal is the per-entry view: items ordered, order total, payment method + status
  (Online/Unpaid vs pay at restaurant), ordered-by and contact, fulfillment or booking, every
  item with quantity/size/toppings/notes and unit price, and the subtotal/delivery/discount/total.
  It re-renders when the row changes while open.
- `Export CSV` downloads the filtered rows (UTF-8 BOM, items flattened to one column) and
  `Print / PDF` opens a print-ready report in a new window; the detail modal also prints a single
  entry. Both are meant for sending a restaurant its history, so keep the totals excluding
  cancellations.
- A 60 s visibility-gated reload is a safety net for dropped Realtime sockets; the live feed is
  in-memory only and is never written to the database.

## Account deactivation (platform access)
`docs/add_account_deactivation.sql` (idempotent) adds `profiles.is_deactivated` / `deactivated_at`,
the `mt_set_account_deactivation(target_user_id, deactivate)` RPC (ADMIN/SUPERADMIN only, cannot
target yourself, an ADMIN cannot deactivate a SUPERADMIN) and a trigger that stops a user from
clearing the flag on their own row. Without the migration the UI and the guard fail open.

This is **not** `profiles.is_suspended` (billing: hides the public menu/ordering widget while the
owner can still enter) and **not** `session_revoked_at` (closes the current session only). A
deactivated account still exists — menus, orders and billing are untouched — so it can be
reactivated later.

- `adminCustomer.html` shows a **DEACTIVATE / REACTIVATE** button per user (hidden on your own card)
  and a red "Suspended" badge. It calls the RPC and logs `account_deactivated` /
  `account_reactivated` in the activity feed. The admin panel is English-only.
- `docs/deactivationGuard.js` is loaded by `supabase.js`, so every page is covered without extra
  tags. On load and once a minute while the tab is visible it reads the flag; when set it signs out
  and sends the browser to `index.html?deactivated=1`.
- `index.html` checks the flag on login and when restoring a session, signs out and shows the
  English "Account suspended" notice with the contact email. Keep that notice in English: the
  platform UI is English-only even though the legal pages have a Spanish translation.
- The RPC also sets `session_revoked_at` when that column exists, so non-owners are kicked out
  immediately; owners are covered by the guard's minute check.
- **The Android app does not check the flag.** Deactivation blocks the web platform only. Blocking
  the app needs the same check in Flutter or a Supabase Auth ban (`ban_duration`) from an Edge
  Function using the service role.

## Account page and the Google Play deletion requirement
Menutech accounts are created by administrators in `adminCustomer.html`; neither the web app nor the
Android app has a sign-up flow. Google Play's account-deletion requirement applies when "your app
allows users to create an account from within the app" (or directs users to an account-creation
flow), so answer **No** to that question in the Data safety form. The requirement's only exemption
(passive/enterprise device-management apps) does not apply, so keep the public page anyway.

`docs/account-deletion.html` (and `-es.html`) is that public page. It explains that accounts are
created and managed by Menutech, offers **cancel my service** (deactivation, data kept) as the
normal path and **request deletion of my data** (permanent, by email) for erasure requests. Both
open a pre-written email; the admin replies and acts from `adminCustomer.html`. Keep the
`account-deletion.html` URL: the app's Settings -> Delete my account opens it and Play Console may
point at it. The English page is canonical; the Spanish page is a courtesy translation.

## Permanent account deletion (admin tool)
`adminCustomer.html` has the **DELETE** button next to DEACTIVATE. Use DEACTIVATE for a customer
who stops paying (data kept, account restorable) and DELETE only when the owner asked for erasure.

`docs/add_account_deletion.sql` adds `mt_purge_account_content(target)` and
`mt_purge_account_profile(target)`. Both are SECURITY DEFINER, accept a service-role caller or an
ADMIN/SUPERADMIN, and guard every table with `to_regclass` / `mt_has_column`, so a table that was
never created does not break the run. The content purge deletes the restaurant rows (menus,
templates, footers, tickets, physical menus, promotions, delivery, locations, forms, gallery,
payment configs, Stripe links, activity) and **anonymizes** the customer data in orders and
reservations (`customer_name` becomes "Deleted customer"; phone, email, address, notes and comments
become NULL). Order and billing rows stay for accounting, as the legal page explains.

`supabase/functions/account-deletion` is the only entry point. It validates the caller's JWT and
role, refuses self-deletion and an ADMIN deleting a SUPERADMIN, runs the content purge, deletes the
Auth user with `auth.admin.deleteUser` (removes email, password and sessions) and then removes the
profile row. Deploy with JWT verification on (`supabase functions deploy account-deletion`); no extra
secret is needed because Supabase injects the service-role key.

The admin must type the username to confirm. Cloudinary images are not deleted by the function
(their rows are), so purge them from the Cloudinary console if a full wipe is needed.

## Cloudinary images (`docs/cloudinary.js`)
- Shared helpers: `optimizeCloudinaryUrl(url, {width,height,crop,quality})`,
  `buildCloudinarySrcSet(url, widths, options)`, `cloudinaryVideoPoster(url, {width})`, and
  `MTCloudinary.upload(file, {cloudName, uploadPreset, maxDimension, quality, folder, compress})`.
  Pages that render Cloudinary images must load `<script src="./cloudinary.js"></script>`.
  `menutechUI.js` embeds its own copy of the delivery helpers because customer sites do not load
  `cloudinary.js`.
- Delivery optimization only rewrites the URL (`f_auto`, `q_auto:eco`, `w_*`, `srcset`); it never
  deletes or modifies an uploaded asset. Existing images keep working.
- New uploads are downscaled/re-encoded in the browser before reaching Cloudinary. Defaults are
  `MAX_UPLOAD_DIMENSION: 1920` and `UPLOAD_QUALITY: 0.82` in `docs/config.js`; pass
  `compress: false` for assets that must stay pixel-exact (the QR PNG in `QRmenutech.html`).
- `funciones.html` (formerly `avance.html`) uses a **separate** Cloudinary account (`dp776nphp` /
  `vit0x7dr`); always pass its `cloudName`/`uploadPreset` explicitly. Videos are uploaded untouched.
- `Observaciones` (bug notes and arrows) live in the separate `avances_observations` table so
  they are not mixed into the public `avances` JSON. Every authenticated user can read them and
  see the annotations in the viewer; only ADMIN/SUPERADMIN/DEVELOPER can create, edit or delete
  them. Run `docs/add_avances_observations_table.sql` to enable persistence.
- `templateMenutech.html` is exported as a standalone HTML file. `adminTemplate.html` inlines
  `cloudinary.js` into the export (escaping `</script>`), so do not rely on the sibling script
  request surviving a download.

## funciones.html in a separate repo (`funciones-standalone/docs/`)
The external repo is a two-file GitHub Pages site: `docs/index.html` (login) and
`docs/funciones.html` (the page). `funciones.html` is self-contained — the Supabase client/config,
Cloudinary helpers and the activity tracker are inlined — and keeps the original auth flow: it
redirects to `index.html` when there is no session. The same file is committed to this project as
`docs/funciones.html`, so both copies are byte-identical and a manual replacement is 1:1.

On menutech.io, `docs/funciones.html` shares the origin with `index.html`, so the inlined Supabase
client reads the existing session. On GitHub Pages the login lives in `docs/index.html` and the
session is created on that origin. Cross-origin session detection is not possible without a token
handoff; do not add one.

`.github/workflows/sync-funciones.yml` downloads `docs/funciones.html` from
`vars.FUNCIONES_SOURCE_REPO` (daily, manual, or `repository_dispatch: funciones-updated`), validates
that it is HTML, creates the Supabase client, has no service-role/secret key and has no relative
script/style dependencies, then opens a PR against `docs/funciones.html`. The standalone repo is the
source of truth for `funciones.html`; editing `docs/funciones.html` directly would be reverted by the
next sync. `docs/index.html` is only for the external Pages site and is never synced.

Manual replacement: download `docs/funciones.html` from the external repo and upload it over
`docs/funciones.html`. Data (images, videos, notes, observations) lives in Supabase/Cloudinary, so it
is shared automatically; only the HTML needs replacing.

## Customer notification emails (`mailgun-email`)
`mailgun-email` sends the "your order is ready" / "your table is ready" email. It is invoked from
`adminOrders.html` and from the Flutter app (`order_detail_screen.dart`) when an order moves to
`finished` or a reservation to `attended`.

Secrets: `mailgunApi` (required, Mailgun **Private** API key), optional `MAILGUN_DOMAIN`
(defaults to `mg.menutech.io`), `MAILGUN_REGION` (`us`/`eu`), `MAILGUN_API_BASE`, `MAILGUN_FROM`.
A key from an **EU-region** domain only authenticates against `api.eu.mailgun.net`; the function
tries the other region on 401/403/404, so a region mismatch no longer fails silently.
`POST {action:"verify"}` lists the domains each region accepts and is the quickest way to tell a
bad key (401 everywhere) from a missing domain (404).

The function resolves branding server-side (service role) by merging `menutech_restaurants`,
`menutech_web_templates.config` (`title`, `logoImg`, `contact`), `menutech_menus.config`
(`restaurant_name`), `menutech_footers.config` (`logo`, `primaryColor`) and
`menutech_tickets.config` (`logo_url`) — the same precedence used by `restaurantInfo.html`.
It also re-reads the order/reservation row, so the client cannot fake the recipient or totals.
The rendered email includes the order number, customer name/phone/email, pickup/delivery mode,
scheduled date/time, address and reference, payment method, every item (size, toppings, notes),
and the subtotal, delivery fee and total; reservations include date, time, party size, preorder
items and the preorder total. Customer strings are escaped once by `sanitizeDeep()` before they
reach the templates — do not escape them again inside the template or `&amp;` shows up literally.

`email_notified_at` (see `docs/add_email_notified_at.sql`) makes sending idempotent: a second
"ready" action skips the email. Pass `force: true` to resend. The column is optional — if the
migration has not been run the send still works, only dedupe is disabled.

Sending is silent by design: `adminOrders.html` only toasts when it fails, and the customer sees
`📧 Your receipt was emailed to <email>` in the public tracking link (`<menutech-platform-orders>`)
once `email_notified_at` is set. That badge needs the SQL migration; without the column it simply
never appears.

Email content is **English by default** (no emoji, inline styles only, 600px table layout). Both
templates start with `renderTranslateBar()`, which shows a Google Translate icon that calls the
`translate.google.com/translate_a/element.js` widget (`mtTranslateToSpanish()`) to switch the whole
email to Spanish in place — it works in clients that run JavaScript (Apple Mail, browser preview)
and is a plain link to Google Translate elsewhere. Keep the bar's `class="notranslate"` so the
control itself is not translated.

`resolveOrderFulfillment()` decides the wording, badge and subject from the order row instead of a
fixed sentence: `order_type` (`pickup`/`delivery`) → "ready for pickup" / "ready for delivery",
`status === "delivered"` → "has been delivered", and `payment_method`/`payment_status` →
"Paid online" / "Online payment pending" / "Pay at pickup" / "Cash on delivery" / "Pay at the
restaurant" (see `resolvePaymentInfo()`). The body sentence stays short and generic ("Your order is
ready…") — never "prepared with dedication" or a promise that the order can still be collected.

The reservation email uses the **same light design** as the order email (brand header, green badge,
detail card, items table, dark footer). `resolveReservationState()` picks badge/message/subject from
`status`: `attended`/`finished` → "Thanks for visiting", `ready` → "Your table is ready",
`confirmed` → "Your reservation is confirmed", anything else → "We received your reservation".
Party size reads `party_size` then `guests_count`; pre-ordered items reuse the order items table with
a "Pre-order total" row.

## Customer order form & tracking
The checkout form (`menutechUI.js`, `openCartPopup`) requires name, phone and a valid email;
delivery orders also require the address, and scheduled orders require date and time.
`validateOrderForm()` marks missing inputs in red and blocks the insert until everything is
filled, so every new order has a recipient for the ready email.

The tracked order is stored per restaurant (`mt_last_order_<user_id>`, plus the legacy
`mt_last_order_id`). On load the widget validates ownership and status: active orders keep the
floating "TRACK MY ORDER" button and, once the order is `accepted`/`preparing`/`finished`,
reopen the tracking modal after a refresh. `delivered`/`cancelled`/`rejected` clear the key.

## AI menu designer (`disenadorIA_Menu.html`)
- The transcription panel accepts **multiple images**. They are queued, numbered, and can be
  reordered or removed before generating. `executeTranscriptionFromPage()` calls `LectorMenus`
  once per image in queue order and merges the responses into one menu; categories and dishes are
  deduplicated with `normalizeMenuKey()` (accents, case and extra spaces ignored). A failed page is
  marked red and reported without discarding the pages that succeeded.
- `LectorMenus` asks Gemini for `responseMimeType: "application/json"` (retried without it when a
  model rejects it) and raises `maxOutputTokens` to 8192. It skips `thought` parts, tries at most two
  models with an 80 s per-request timeout inside a 140 s budget, and returns HTTP 502 when Gemini
  does not produce parseable JSON (instead of inventing a "Texto extraído" dish).
- When Gemini stops at `MAX_TOKENS` mid-JSON, `repairTruncatedJson()` cuts at the last complete
  object/array and closes the open brackets, so the dishes read so far are returned with
  `truncated: true`; the page shows a warning instead of the generic error. Very dense pages should
  still be split. The 502 body carries `details`, `finishReason` and a `raw` snippet for diagnosis.
- Digital Menu `create` **replaces** the account's menu config (it asks for confirmation when a
  menu already exists). `update` **merges**: new categories and dishes are appended, duplicates
  (same normalized name inside the same category) are skipped, and existing dishes keep their
  image, sizes, toppings and visibility. A non-zero transcribed price overwrites the stored price,
  and an empty description is filled; non-empty descriptions are never overwritten. The toast
  reports how many categories/dishes/prices changed.
- `parseMenuPrice()` handles `$50`, `50 pesos`, `2 x 50`, `12,50`, `1,234.50` and `1.234,50`.
- `menutech_menus.slug` is `UNIQUE` (and so is `user_id`). The slug derived from the domain or
  username can already belong to another restaurant, so `resolveAvailableMenuSlug()` in
  `disenadorIA_Menu.html` and `adminMenus.html` keeps the current slug when it belongs to the same
  user and otherwise appends `-2`, `-3`, …; the upsert retries on a `23505` slug collision.
- `update` also promotes legacy categories that store dishes under `items` to `dishes` before
  merging, because the admin editor and `menutechUI.js` only render `dishes`.


## Admin order history
`adminOrders.html` History is a full-width table of every order and reservation for the active
account: date, type, customer (name/phone/email), fulfillment (pickup/delivery + address/reference
or reservation date/time/guests), items, payment, status and total. Filters cover free-text search
(name, email, phone, address, ID), period (today, last 7 days, this month, last 30 days, all
time), type and status, with a result count and revenue summary. Clicking a row opens a details
drawer; status actions keep the drawer open instead of jumping tabs.

## Android app release (`android/`)
- Toolchain that matches this project: **Flutter 3.44.x** (Dart 3.12), Gradle 8.14, AGP 8.11.1,
  Kotlin 2.2.20, `compileSdk`/`targetSdk` 36, `minSdk` 24. Flutter 3.50+ requires Gradle 9.3.1 and
  AGP 9.x, so upgrading Flutter also means migrating Gradle/AGP.
- Release signing lives in `android/android/app/build.gradle.kts` (the only build file; a stray
  untracked `build.gradle` in the same folder silently overrides it, delete any copy). It reads
  `android/android/key.properties` (`storePassword`, `keyPassword`, `keyAlias`, `storeFile`), which
  is gitignored. Building `bundleRelease` without it fails on purpose.
- `android/PUBLICAR_EN_GOOGLE_PLAY.txt` holds the step-by-step Play Console instructions.
- Permissions are trimmed in `android/android/app/src/main/AndroidManifest.xml` with
  `tools:node="remove"` (location, Bluetooth, storage) because the printer plugin declares them and
  the app only uses TCP/9100 plus `ACCESS_WIFI_STATE`. Check the merged result with
  `aapt2 dump badging build/app/outputs/flutter-apk/app-debug.apk`.

## Ticket printing
- `lib/services/ticket_payload_builder.dart` builds the DantSu-tagged payload (`[C]`, `[L]`, `[R]`,
  `<b>`, `<img>`) and strips those characters from customer data, so a customer name can never
  inject markup. `print_service.dart` only handles transport, logo fallback and storage.
- `lib/services/printer_discovery.dart` scans the local /24 for port 9100; it has no Flutter
  imports so tests and `tool/` scripts can drive it.
- Verify without hardware: `dart run tool/fake_printer.dart` (listens on 9100, saves and renders the
  ticket) and `dart run tool/print_check.dart <ip> [--test]`. `flutter test` covers the payload, a
  real TCP transfer and subnet discovery.

## Legal pages
- Published from `docs/`: `privacy.html`, `terms.html`, `account-deletion.html`
  (`https://menutech.io/privacy.html`, `/terms.html`, `/account-deletion.html`), shared styles in
  `docs/assets/legal.css`. They must stay reachable without login: Play checks them at review time.
- English is the canonical version and the one registered in Play Console. Each page links to a full
  Spanish translation (`privacy-es.html`, `terms-es.html`, `account-deletion-es.html`) through the
  globe button in the sticky top bar; the Spanish pages carry a "the English version prevails" note.
  Do not add a Spanish summary block to the English pages.
- The dashboard (`index.html`) ends with a discreet `.app-footer` (small, dim, centred under the
  module grid) linking Privacy Policy, Terms of Service and Delete your account, so the policies are
  reachable inside the platform itself. The contact address in all six legal pages is
  `development@menutech.info`.
- `account-deletion.html` must stay **functional**, not just informative: the action card and the
  cancel/delete buttons are plain `mailto:` links with the request pre-written (subject + body), so
  they work without JavaScript — the app WebView has JS disabled. Visible message templates cover
  devices with no mail app. The app's Settings → Delete my account opens a dialog whose "Prepare
  email" button launches the same `mailto:` through `url_launcher`, and "Read policy" opens the page,
  so the procedure described on the page is reachable and works. The page must keep saying that
  accounts are created by Menutech and that cancellation is a request handled by the team.
- Long documents use a sticky slim top bar, a "Contents" table of contents with in-page anchors, and
  a "Back to top" link. Tables stack into labelled cards under 640 px (`data-label` on each `td`), so
  the pages never scroll horizontally at 320-430 px. `html { scroll-behavior: smooth }` and
  `scroll-margin-top` keep anchors below the sticky bar.
- `lib/screens/legal_screen.dart` shows them in a single WebView with a `TabBar` (JavaScript off,
  non-menutech.io links open in the browser) and an offline summary fallback; URLs live in
  `lib/core/config.dart` and must match the Play Console entries. Do not put the WebView back inside a
  `TabBarView`/`PageView`: its horizontal drag recognizer took the gestures and the page would not
  scroll vertically, so only lateral tab swipes worked. Tabs now load the selected document in the
  same WebView, and the page's language button is a plain link (JS is disabled). Keep the `TabBar`
  non-scrollable (`isScrollable: false`) and the page CSS with `overflow-x: hidden`; with the three
  short labels there is then no horizontal scrollable anywhere in the legal screen, so a sideways
  swipe can never move to another document.
