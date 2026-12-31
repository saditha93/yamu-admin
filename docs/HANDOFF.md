# Yamu Taxi — New Developer Onboarding & Handoff Guide

[Phase 7 provider checks, local refund changes and external testing requirements](./PHASE_7_PROVIDER_STATUS.md) supersede older activation notes.

## Phase 6 · Local results on 27 December 2026

The six code fixes supersede the earlier findings below. The isolated PostgreSQL 17 suite passed 86/86, Rider and Driver typechecks and session tests passed 11/11 each, and the Admin build and five initial-render checks passed. Apply migration 056_verified_settlements after 055_pickme_enterprise_ops before using this API. No deployment was performed.

- Driver commission checkout uses a hosted PayHere order or LankaQR. Pending orders do not clear debt. A signed callback must match the reference and amount. Commission QR integration expects reference, transactionId, status, currency LKR and integer amountMinor from the bank adapter. Confirm this contract before enabling real payments.
- Payout recording and offsets share the driver lock. Use a distinct bank reference per disbursement. Duplicate requests, overpayment and simultaneous offsets have regression coverage.
- Automated refunds are restricted to Stripe and PayPal. PayHere and LankaQR refunds require the original provider. Verify manual reconciliation before use.
- Wallet charges track the booked tariff, edits, waiting, tips, no-shows, cancellations and expired searches. Test coverage includes retries and insufficient funds.
- OTP failure counts persist after rejection. Tests cover simultaneous attempts, lockout, expiry, resend, recovery and replay.

Provider interactions were simulated. Signed-in Admin workflows, Android device screens and external settlement still require acceptance testing.

## Earlier review · Before Phase 6

**Hold SMS activation.** In `services/api/src/sms-auth.ts`, the wrong-code branch updates the attempt count and throws within the same transaction. The transaction helper in `database.ts` rolls the update back. The current test checks one rejection, then success and replay. It does not establish the advertised five-attempt lock. Persist the count before reporting rejection and add a regression test for the limit, expiry and a new challenge. Verify that login is available only when the session service is configured.

| Local snapshot | Checks repeated on this checkout | Remaining evidence |
|---|---|---|
| Admin/API `a4b826b` | 52 migration files registered. Fresh isolated PostgreSQL 17, 80/80 API tests passed. Admin built. Playwright passed at widths 320, 360, 390, 768 and 1440 using installed Chrome. | Signed-in pages, full dispatch and settlement across the three UIs. |
| Rider `b965646` | TypeScript passed, 11/11 session tests passed. | Signed Android device run including pickup, offers, PIN and receipt. |
| Driver `89c142d` | TypeScript passed, 11/11 session tests passed. | Background GPS, notification sound, trip completion and earnings on device. |

The checkout matched the locally recorded staging refs. These checks did not contact Play Console or verify hosted releases. The website, privacy, terms and refund pages were added after the previous roadmap snapshot. Check their payment claims against enabled methods. Earlier parity scores and load figures are historical assessments. Health endpoint throughput does not measure booking capacity.

### Resume in this order

1. Fix the SMS issues above before enabling phone login. The Uvacabs NOC for sender **YamuTaxi** is prepared with **D.M Roshan Jayalath, Owner**. Confirm signature, seal and sender approval separately. The Text.lk test uses a local simulator. Booking and trip-update SMS delivery is separate from OTP and was not found in the API.
2. Use local QA accounts for a full cash booking with chat, push, pickup PIN and three-way receipt reconciliation. Check the Google-only map requirement against the current automatic alternative provider fallback. Capture matching prototype and device states before signing off motion.
3. Verify PayHere sandbox checkout and callbacks, then bank-provided LankaQR settlement and refunds. Confirm the correct environment for `PUBLIC_API_URL`. Do not treat mock tests as provider acceptance.
4. Confirm the installed Android build numbers against distribution records, finish store disclosures and driver background location evidence, and check closed testing eligibility in Play Console.

The December 26 notes below describe earlier work. This review supersedes conflicting readiness claims.


**Last Updated:** 2026-12-26 (Sri Lanka Time)  
**Target Market:** Sri Lanka (`LKR`, `+94`, English / Sinhala / Tamil)  
**Brand Theme:** Ceylon Heritage (`#0F3D3E` Teal · `#E8A838` Amber · `#FBF8F3` Ivory)

This guide is designed so any new engineer can clone the 3 repositories, run the full stack locally, verify all automated tests, and immediately pick up the remaining production launch tasks.

---

## 1. Repository Map & Branch Strategy

All active work lives on **`staging`** (and development branch `feature/ceylon-heritage`, kept in sync with `origin/staging`).

| Repository | Purpose | Tech Stack | Staging URL / Distribution |
|---|---|---|---|
| `saditha93/yamu-admin` | NestJS Booking/Dispatch/Payments API (`services/api`) + React/Vite Admin Console (`apps/console`) + Master Docs (`docs/`) | NestJS, TypeScript, PostgreSQL (`pg`), Supabase Auth/Realtime, Vite + React | API: `https://api-staging.yamu.taxi`<br>Admin: `https://admin-staging.yamu.taxi` |
| `saditha93/yamu-rider` | Rider Mobile App (`mobile/`) | Expo React Native (SDK 54+), TypeScript, Google Maps + OpenMap fallback | APK: `https://downloads.yamu.taxi/rider.apk`<br>Play Internal: `taxi.yamu.rider.staging` |
| `saditha93/yamu-driver` | Driver Mobile App (`mobile/`) | Expo React Native (SDK 54+), Background GPS, FCM Push Sound Alerts | APK: `https://downloads.yamu.taxi/driver.apk`<br>Play Internal: `taxi.yamu.driver.staging` |

### Read These Docs First (in `docs/`)
1. **[PROJECT_STATUS_AND_ROADMAP.md](./PROJECT_STATUS_AND_ROADMAP.md)** — Complete summary of all built features, Phase 1–5 progress, Architecture Decision Records (`ADR-01`–`ADR-09`), and master TODO list.
2. **[P0_ACTIVATION_AND_LAUNCH_CHECKLIST.md](./P0_ACTIVATION_AND_LAUNCH_CHECKLIST.md)** — Exact Vercel env var names, webhook/IPN URLs, and step-by-step instructions to activate **Text.lk `+94` SMS**, **PayHere LKR Cards**, **LankaQR**, and **Google Play Public Production**.
3. **[YAMU_VS_PROTOTYPE_VS_PICKME_GAP_REPORT.md](./YAMU_VS_PROTOTYPE_VS_PICKME_GAP_REPORT.md)** — Feature-by-feature comparison vs. the approved Ceylon Heritage prototype and PickMe Sri Lanka.
4. **[WORST_CASE_QA_SCENARIOS.md](./WORST_CASE_QA_SCENARIOS.md)** — 24 edge-case & chaos QA scenarios (all passing).

---

## 2. Local Development Setup (5 Minutes)

### Prerequisites
- Node.js 22/24, PostgreSQL 17 (`psql`), Expo CLI / Android Studio (for emulator testing).

### 1. Database & Migrations (`001`–`052`)
```bash
# Create local dev DB (example port 55432 or default 5432)
createdb yamu_dev

# Run all 52 SQL migrations idempotently
cd yamu-admin/services/api
npm ci
DATABASE_URL="postgres://<user>@127.0.0.1:55432/yamu_dev" node scripts/migrate.mjs
```

### 2. Run API, Admin Console, Rider & Driver Locally
```bash
# Terminal 1: NestJS API (http://127.0.0.1:3000)
cd yamu-admin/services/api
npm run dev

# Terminal 2: Admin Console (http://127.0.0.1:5173)
cd yamu-admin/apps/console
npm run dev -- --port 5173 --strictPort

# Terminal 3: Rider App Metro (port 8081)
cd yamu-rider/mobile
npx expo start --dev-client --localhost --port 8081

# Terminal 4: Driver App Metro (port 8082)
cd yamu-driver/mobile
npx expo start --dev-client --localhost --port 8082
```

### 3. Run Automated Tests & Typechecks
Always use a fresh disposable `yamu_test` database for API integration tests:
```bash
cd yamu-admin/services/api
npm run build
# Use a fresh, isolated local PostgreSQL cluster for this command.
createdb -h 127.0.0.1 -p 55432 yamu_test || exit 1

# Key test suites
TEST_DATABASE_URL="postgres://<user>@127.0.0.1:55432/yamu_test" node --test --test-concurrency=1 \
  test/dual-role-email.test.mjs \
  test/p0-textlk-payhere.test.mjs \
  test/worst-case-chaos.test.mjs

# Mobile TypeScript checks
cd yamu-rider/mobile && npx tsc --noEmit
cd yamu-driver/mobile && npx tsc --noEmit
```

---

## 3. Infrastructure & Automated CI/CD

- **Supabase Staging:** Project `onbmbkmoukooltyaiarv` (`ap-south-1`), migrations `001`–`052` applied.
- **Vercel Staging:** Auto-deploys `yamu-admin` pushes to `staging` → `https://api-staging.yamu.taxi` & `https://admin-staging.yamu.taxi`.
- **Google Play Console (`account 8948559293315963463`):**
  - **Yamu (Rider):** `taxi.yamu.rider.staging` — Internal testing opt-in: https://play.google.com/apps/internaltest/4698963270989294322
  - **Yamu Driver:** `taxi.yamu.driver.staging` — Internal testing opt-in: https://play.google.com/apps/internaltest/4701705456851433500
  - **Automated `.aab` Publishing:** Both `yamu-rider` and `yamu-driver` have `.github/workflows/android-play-aab.yml` wired to `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (`yamu-play-upload@yamu-taxi-app.iam.gserviceaccount.com`). Every push to `staging` automatically builds a signed `.aab` (auto-incrementing `versionCode`) and publishes directly to **Google Play Internal Testing** via `r0adkll/upload-google-play@v1`.

---

## 4. Critical Guardrails (Do Not Break These!)

1. **Zero Hardcoded Operational Data:** Never hardcode quest targets, commission limits, surge rates, tip presets, emergency numbers, or FX rates — read them from `yamu.platform_settings` / DB tables so Admin Console controls everything.
2. **Clean Payment & Map Branding:**
   - Never display `"PayPal"` or `"PayHere"` brand names in Rider or Driver UI — always display **Card**.
   - Never display `"Google"` or `"OpenMap · OSM"` attribution badges on the mobile map UI.
   - OpenMap fallback uses keyless **ArcGIS World Street Map** tiles (do not revert to `tile.openstreetmap.org`, which returns `403` to mobile apps).
3. **Dual-Role Same-Email Security (`052_multi_role_accounts.sql`):**
   - Rider & Driver apps send `x-yamu-role: rider` / `x-yamu-role: driver`.
   - `AccountGuard` only activates the requested role if it exists in `yamu.accounts.roles`.
   - Staff `'dispatcher'` access can **never** be self-registered or escalated via header (always requires DB role + `aal2` MFA + `yamu.staff_access.scope`).
4. **Android Fabric & Expo SDK 54 Stability:**
   - Render base64 `<Image>` directly without `position: 'relative', overflow: 'hidden'` wrappers on Android Fabric.
   - Use `sound: true` (never `'default'`) for Expo notification sounds on dev clients, and keep `yamu_offer.wav` on Driver's offer channel.
   - Guard `RNCWebViewModule` lazily with `TurboModuleRegistry.get`.

---

## 5. Exact Next 5 Tasks to Continue From Here

1. Resolve the SMS issues above, then follow the [provider checklist](./P0_ACTIVATION_AND_LAUNCH_CHECKLIST.md) for approved integrations.
2. **Complete Play Console Store Listing & App Content** (Privacy Policy URL, Data Safety form, Background Location video for Driver, Screenshots, Content Rating).
3. **Run 14-Day Closed Testing Track** (12+ testers opted in) to unlock Google Play Production access.
4. **Provision Production Infrastructure** (`api.yamu.taxi`, `admin.yamu.taxi`, production Supabase in `ap-south-1`, production Google Maps key restrictions, production package IDs `taxi.yamu.rider` / `taxi.yamu.driver`).
5. **Post-Launch P2 Scale:** Self-host Sri Lanka OSRM (`sri-lanka-latest.osm.pbf`), SLIPS/CEFTS bank payout CSV export, and Twilio Proxy live numbers for carrier-level masked calling.
