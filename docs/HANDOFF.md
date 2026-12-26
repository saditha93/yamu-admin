# Yamu Taxi — New Developer Onboarding & Handoff Guide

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
psql "postgres://<user>@127.0.0.1:55432/postgres" -c "DROP DATABASE IF EXISTS yamu_test;" -c "CREATE DATABASE yamu_test;"

# Key test suites
TEST_DATABASE_URL="postgres://<user>@127.0.0.1:55432/yamu_test" node --test \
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

1. **Add P0 Keys in Vercel** (`TEXTLK_*`, `PAYHERE_*`, `LANKAQR_*`, `SUPABASE_SERVICE_ROLE_KEY`) → redeploy API → verify `GET /v1/auth/sms/config` returns `enabled: true` and run a live sandbox PayHere + LankaQR test. *(Zero code changes required — see [P0_ACTIVATION_AND_LAUNCH_CHECKLIST.md](./P0_ACTIVATION_AND_LAUNCH_CHECKLIST.md).)*
2. **Complete Play Console Store Listing & App Content** (Privacy Policy URL, Data Safety form, Background Location video for Driver, Screenshots, Content Rating).
3. **Run 14-Day Closed Testing Track** (12+ testers opted in) to unlock Google Play Production access.
4. **Provision Production Infrastructure** (`api.yamu.taxi`, `admin.yamu.taxi`, production Supabase in `ap-south-1`, production Google Maps key restrictions, production package IDs `taxi.yamu.rider` / `taxi.yamu.driver`).
5. **Post-Launch P2 Scale:** Self-host Sri Lanka OSRM (`sri-lanka-latest.osm.pbf`), SLIPS/CEFTS bank payout CSV export, and Twilio Proxy live numbers for carrier-level masked calling.
