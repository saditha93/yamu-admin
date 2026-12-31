# Yamu Taxi — Master Project Status, Decisions & Roadmap

> **27 December 2026 review.** See the [updated handoff](./HANDOFF.md) before activation. Phase 6 corrected SMS lockout and requires session configuration locally. Confirm actual delivery and session creation before activation. Local provider tests use simulated responses. Earlier completion estimates do not establish device or provider sign-off.

**Last Updated:** 2026-12-26 (Sri Lanka Time)  
**Brand:** Ceylon Heritage (`#0F3D3E` Teal · `#E8A838` Amber · `#FBF8F3` Ivory)  
**Staging Environment:**
- **API:** `https://api-staging.yamu.taxi` (`/health` → `{"status":"ok"}`, `/v1/auth/sms/config` → `200 OK`)
- **Admin Console:** `https://admin-staging.yamu.taxi`
- **Direct Staging APKs:** `https://downloads.yamu.taxi/rider.apk` · `https://downloads.yamu.taxi/driver.apk`
- **Google Play Internal Testing (Live · Auto-Published via GitHub Actions):**
  - **Yamu (Rider)** (`taxi.yamu.rider.staging`): https://play.google.com/apps/internaltest/4698963270989294322
  - **Yamu Driver** (`taxi.yamu.driver.staging`): https://play.google.com/apps/internaltest/4701705456851433500
  - **Active Internal Testers (`Yamu Internal Testers`, 6 users):** `Uvacabsbd@gmail.com`, `leelemano65@gmail.com`, `lotuspathme@gmail.com`, `maheshashanka84@gmail.com`, `roshanjayalath01@gmail.com`, `tmsaditha@gmail.com`
- **Supabase Staging Project:** `onbmbkmoukooltyaiarv` (`ap-south-1`, migrations `001`–`052` applied)
- **P0 Activation & Launch Guide:** See [P0_ACTIVATION_AND_LAUNCH_CHECKLIST.md](./P0_ACTIVATION_AND_LAUNCH_CHECKLIST.md)

---

## 1. Live Deployment Snapshot (`origin/staging`)

| Repository | Branch / Commit | Distribution / CI Pipeline | Status |
|---|---|---|---|
| `saditha93/yamu-admin` (API + Admin Console) | `staging` (`8c1fabb`) | Vercel Staging Auto-Deploy (`api-staging` & `admin-staging`) + Migrations `001`–`052` | ✅ Live & Verified |
| `saditha93/yamu-rider` (Expo Android/iOS) | `staging` (`b965646`) | Direct APK (`downloads.yamu.taxi/rider.apk`) + Auto-Published Google Play Internal Testing (`Run 51941452932`) | ✅ Live on Google Play |
| `saditha93/yamu-driver` (Expo Android/iOS) | `staging` (`89c142d`) | Direct APK (`downloads.yamu.taxi/driver.apk`) + Auto-Published Google Play Internal Testing (`Run 51941460197`) | ✅ Live on Google Play |

---

## 2. All Phases Status Overview

| Phase | Scope | Status | Completion | Notes |
|---|---|---|---|---|
| **Phase 1** | Booking reliability, Google Maps quota handling, named destinations, batch vehicle pricing, email OTP + recovery, API throttling | ✅ **Complete** | **100%** | Verified on staging & local emulator; automated tests passing. |
| **Phase 2** | Ceylon Heritage UI/UX parity across Rider, Driver, Admin; inside-app logo & launcher icons; responsive audit; persistent login + biometrics/passkeys; draggable 66% full-screen map sheet, pulsing radar, custom SVG markers, unified receipt, net-earnings offer takeover, animated Daily Quest bar, interactive Admin charts | ✅ **Complete** | **100%** | Full prototype visual & motion parity verified on real emulator & physical phones. |
| **Phase 3** | Real-time operations: Supabase Realtime sync, Admin live fleet map, Driver broadcast, demand/surge zones + polygon geofences, Rider CRM, Audit Log, Global Search, Zero-Hardcoding Platform Settings | ✅ **Complete** | **100%** | Zero hardcoded operational values; all settings live-editable from Admin Console. |
| **Phase 4** | Payments, Auth & PickMe Parity: Cash, Card (PayPal Orders v2 + **PayHere LKR** code ready), Saved Cards, LankaQR, Yamu Wallet + auto-refund, In-Ride Payment Switching, PickMe Unpaid Commission Lock, Driver Payouts, Landmarks, Back-to-Back queue, Driver/Vehicle photos, Push sound alerts, Live Wait-Time Fee Pill, 7d/30d Driver Earnings & CSV Statement, Auto Referral Wallet Credit, Hourly/Outstation Packages, Privacy-Masked Call, 1-Tap Lost Item/Issue, **OTP Clipboard Auto-Paste**, **Automatic GPS Pickup + Semantic Destination Search**, **Dual-Role Same-Email (Rider + Driver)**, **Text.lk `+94` SMS OTP code ready** | ✅ **Code Complete** (External P0 keys pending) | **100% code** | All P0 + P1 code is deployed to staging; Text.lk, PayHere, and LankaQR safely stay dormant until you paste their keys into Vercel Env Vars. |
| **Phase 5** | Release Readiness: Automated E2E + load testing (`4,424+ req/s`), **24 Worst-Case & Chaos QA scenarios (24/24 passed)**, Google Play Console Internal Testing live + **GitHub Actions Play Auto-Upload**, physical device testing, Play Store Public Production approval, production infra cutover, iOS TestFlight | 🟡 **In Progress** | **82%** | Internal Testing & CI/CD auto-publishing are 100% live; remaining items are P0 external keys, Play Store Closed→Production review, and production domain/DB cutover. |

---

## 3. Complete Summary of What We Built & Deployed

### A. Rider App (`yamu-rider`)
- **Authentication & Accounts:**
  - **Dual-Role Same-Email Support (`052_multi_role_accounts.sql`):** The exact same email can register and log into **both** Yamu Rider and Yamu Driver seamlessly (`x-yamu-role: rider` header + `roles text[]`).
  - 6-digit Email OTP (with **Clipboard Auto-Paste & 1-Tap Paste** via `expo-clipboard`) + Password + Persistent Login + Biometric Unlock + Passkeys + **`+94` SMS OTP UI** (auto-activates when Text.lk keys are added) + English / Sinhala / Tamil language selector.
- **Map, Auto-Pickup & Semantic Search:**
  - **Automatic GPS Pickup:** Automatically requests foreground location on mount, acquires live GPS fix, sets & centers pickup pin, and focuses the drop-off search box.
  - **Advanced Semantic Destination Search (`semantic-search.ts`):** Typo-tolerant fuzzy + Sri Lanka synonym/intent search (e.g., `"elal staton"` → `Ella Railway Station`, `"nearest hosp"` → `Badulla General Hospital`), 2-char 350ms debounced search across Google & OpenMap, plus 1-tap Intent Chips (Hospital, Train, Bus Stand, Airport, etc.).
  - **Google Maps + Keyless OpenMap Fallback:** Automatic 5-second failover to OpenMap (OSRM + Nominatim + keyless ArcGIS World Street Map tiles, zero third-party badges); gesture-draggable 66% bottom sheet; pulsing radar rings during driver search; custom SVG pins & bearing-rotated vehicles; nearby drivers + ETA; batch vehicle pricing (`Tuk / Flex / Standard / Van`); Hourly/Outstation packages; Quick Pickup Landmarks; up to 3 stops; live route editor; scheduled & guest rides (up to 3 concurrent slots).
- **Payments & Post-Trip:**
  - **Cash**, **Card** (saved-card gate; PayHere LKR ready when keys added, PayPal Orders v2 card-first active fallback — zero gateway branding shown), **LankaQR**, and **Yamu Wallet** (instant debit, auto-refund, auto referral credit).
  - **In-Ride Payment Switching** (`POST /v1/trips/:id/payment-method`) while active & unpaid.
  - **Live Ticking Wait-Time Fee Pill** (`PickupWait.tsx`), **Privacy-Masked Calling** (`POST /v1/trips/:id/call`), Driver Portrait & Vehicle Photos, 4-digit Pickup PIN, SOS + live GPS sharing, in-app chat, push sound alerts, unified trip completion receipt (star rating + tip chips), and **1-Tap Lost Item / Issue** reporting.

### B. Driver App (`yamu-driver`)
- **Authentication & Accounts:** Same-email dual-role support (`x-yamu-role: driver`), Email OTP with clipboard auto-paste, Password, Biometrics, Passkeys, and `+94` SMS OTP UI (activates with Text.lk keys).
- **Cockpit & Dispatch:** Always-visible map with Today's Earnings pill, surge zone indicators, verified partner badge, **Animated Daily Quest shimmer bar**, document expiry warnings, "On My Way" destination filter, and Back-to-Back next-ride queue.
- **Incoming Offers & Trip Flow:** High-contrast full-bleed incoming offer card hoisted above map showing **Estimated Net Take-Home (after commission)**, PickMe-style heads-up push sound/vibration alerts, countdown ring, decline reason selector, 4-stage trip stepper, live wait-time fee pill, privacy-masked calling, auto-submit 4-digit Pickup PIN, and Google Maps turn-by-turn deep-link.
- **Earnings, Photos & Commission Rules:**
  - **7-Day / 30-Day Earnings Charts & CSV Statement Share** (`GET /v1/earnings/monthly`).
  - Driver portrait & vehicle photo upload (visible to Rider on arrival and Admin during KYC).
  - PickMe-style **Commission & Payout Card** registration + **Unpaid Commission Lock** (hides rides when unpaid commission ≥ Admin LKR limit until settled via 1-tap card payment).
  - Dynamic **LankaQR** display for rider scan & receipt confirmation.

### C. Admin Console & NestJS API (`yamu-admin`)
- **Operations & Security:** Staff MFA (`aal2`) + RBAC + Custom Roles, Unified Audit Log, Global Quick Search, Real-time Supabase sync (`yamu:sync:dispatch`).
- **Fleet, Pricing & Packages:** Live Fleet Map (`<60s` GPS), Dynamic Surge (`1.0x–2.0x`), Custom Polygon Geofence Zones, Pricing Plans, Vehicle Categories, **Hourly/Outstation Packages CRUD**, Quick Pickup Landmarks CRUD, Promotions & Schedules.
- **Finance, Analytics & CRM:** Interactive 7-day Revenue & Completion charts, Driver Commission Ledger & Unpaid Lock Badge, Driver Online-Ride Payout Runs, Rider CRM (Wallet Credits & Suspend/Reactivate), MFA-gated Refunds, Support/Lost-Item queue, Audited Driver Broadcasts, and **Zero-Hardcoding Platform Settings**.

### D. Automated CI/CD & Google Play Console Pipeline
- **Google Cloud Service Account:** `yamu-play-upload@yamu-taxi-app.iam.gserviceaccount.com` on project `yamu-taxi-app` with `androidpublisher.googleapis.com` enabled.
- **Google Play Console (`8948559293315963463`):** Service account active (never expires) with account-wide **Release apps to testing tracks** and **Manage testing tracks and edit tester lists** permissions.
- **GitHub Actions Auto-Publish:** `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` secret configured on both `saditha93/yamu-rider` and `saditha93/yamu-driver`. Every push to `staging` automatically builds the signed `.aab` (`arm64-v8a,armeabi-v7a`, auto-incrementing `versionCode`) and publishes directly to **Google Play Internal Testing** via `r0adkll/upload-google-play@v1`.

---

## 4. Key Architecture & Product Decisions Log (ADRs)

| # | Decision | Rationale & Guardrails |
|---|---|---|
| **ADR-01** | **Google Maps Primary + Keyless OpenMap Fallback** | Uses Google Maps primary with 5s failover to OpenMap (OSRM + Nominatim + keyless ArcGIS World Street Map tiles — OSM tiles return 403 to mobile apps and CARTO requires a key). **Rule:** Never show map provider attribution badges inside the app UI. |
| **ADR-02** | **Clean "Card" UX Backed by PayHere LKR (Primary when keys set) / PayPal Orders v2 (Fallback)** | Stripe is unavailable in Sri Lanka. PayHere provides native LKR Visa/Mastercard/FriMi/Genie checkout (`051_p0_sms_payhere.sql`, `payhere.ts`); PayPal Orders v2 with dynamic LKR→USD FX acts as automatic fallback. **Rule:** Always show **Card** (never "PayPal" or "PayHere" branding) in Rider/Driver UI. |
| **ADR-03** | **Saved-Card Gate & In-Ride Payment Switching** | Matches PickMe/Uber UX: Card option requires saving a card first; active unpaid rides can switch between Cash, Card, and LankaQR (`POST /v1/trips/:id/payment-method`). |
| **ADR-04** | **EMVCo Sri Lanka LankaQR Built-In (`049_lankaqr_payments.sql`)** | Generates spec-compliant dynamic LKR EMVCo QR payloads (`5303144`, `5802LK`, CRC-16/CCITT) + PNG + HMAC-SHA256 webhook settlement (`POST /v1/webhooks/lankaqr`). |
| **ADR-05** | **PickMe Driver Unpaid Commission Lock** | Drivers whose unpaid commission ≥ `driverCommissionLimitLkr` (Admin-configurable, default LKR 1,500) have incoming rides hidden until settled via registered card or Admin settlement. |
| **ADR-06** | **Dual-Role Same-Email Accounts (`052_multi_role_accounts.sql`)** | `yamu.accounts.roles text[]` + `x-yamu-role` header allows one verified email/phone to hold both `'rider'` and `'driver'` roles simultaneously while strictly isolating `'dispatcher'` staff access (`aal2` + DB role + staff scope). |
| **ADR-07** | **Text.lk `+94` SMS OTP Alongside Email OTP (`051_p0_sms_payhere.sql`)** | Local Sri Lanka SMS delivery via Text.lk v3 API (`+94 7X XXX XXXX`), 5-attempt lockout, 5-min expiry, replay guard. Local availability checks the token, sender, Supabase URL, service key and PIN secret. |
| **ADR-08** | **Zero Hardcoding Policy** | All operational values (quests, limits, tips, contacts, surge, FX override, banners, packages) live in `yamu.platform_settings` / DB tables and are editable in Admin Console. |
| **ADR-09** | **Mobile Stability Guardrails** | (1) On Android Fabric, render base64 `<Image>` directly without `position: 'relative', overflow: 'hidden'` wrappers. (2) On Expo SDK 54+, use `sound: true` for system sounds and `'yamu_offer.wav'` on Driver offer channel. (3) Guard `RNCWebViewModule` lazily via `TurboModuleRegistry.get`. |

---

## 5. Master TODO List (What Is Left Before Public Launch)

> **Full step-by-step activation & store checklist:** See [P0_ACTIVATION_AND_LAUNCH_CHECKLIST.md](./P0_ACTIVATION_AND_LAUNCH_CHECKLIST.md).

### 🔴 P0 — External Keys & Activation (Code Already Deployed & Tested)
- [ ] **Activate Text.lk `+94` SMS OTP** — Add `TEXTLK_API_TOKEN`, `TEXTLK_SENDER_ID`, `SUPABASE_SERVICE_ROLE_KEY` in Vercel (`api-staging` & `api-prod`) and test live `+94` OTP login on phone.
- [ ] **Activate PayHere Local LKR Card Gateway** — Add `PAYHERE_MERCHANT_ID`, `PAYHERE_MERCHANT_SECRET`, `PAYHERE_SANDBOX` (`true` for staging, `false` for prod) in Vercel, whitelist domain in PayHere Merchant Portal, and test LKR card checkout + IPN callback (`/v1/webhooks/payhere`).
- [ ] **Activate Live LankaQR Bank Keys** — Add `LANKAQR_MERCHANT_ID`, `LANKAQR_BANK_BIN`, `LANKAQR_MERCHANT_NAME`, `LANKAQR_MERCHANT_CITY`, `LANKAQR_WEBHOOK_SECRET` in Vercel and verify with a live Sri Lankan bank app scan.

### 🔴 P0 — Google Play Store Public Production & Production Cutover
- [ ] **Complete Play Console App Content & Store Listing** (for both `Yamu` and `Yamu Driver`): Privacy Policy URL, Data Safety form, App Access (demo reviewer credentials), Content Rating, Target Audience, App Icon (512×512), Feature Graphic (1024×500), Phone Screenshots (min 2 per app).
- [ ] **Complete Play Store Closed Testing Requirement (Personal Developer Account):** Opt-in at least **12 testers** continuously for **14 days** on the Closed testing track before applying for Production access.
- [ ] **Production Infrastructure Cutover:** Provision production Supabase project (`ap-south-1`), run migrations `001`–`052`, deploy production Vercel (`api.yamu.taxi`, `admin.yamu.taxi`), restrict production Google Maps API keys to production SHA-1/package IDs (`taxi.yamu.rider` / `taxi.yamu.driver`), and add production GitHub Secrets + Play Store apps for production package IDs.
- [ ] **Physical Device Sign-Off:** Complete full end-to-end ride test on 2 real Android phones (same-email Rider+Driver login, auto-GPS pickup, semantic search, push alert sound, live wait-time pill, PayHere/LankaQR/Cash settlement, commission lock).
- [ ] *(Optional)* **iOS TestFlight & App Store:** Configure Apple Developer account + EAS/GitHub Actions iOS build for `taxi.yamu.rider` and `taxi.yamu.driver`.

### ✅ Completed Sprints (Archived Reference)
- [x] **P1 PickMe Feature Parity (6/6):** Privacy-Masked Calling, Live Wait-Time Fee Pill, 7d/30d Driver Earnings & CSV Statement, 1-Tap Lost Item/Issue, Auto Referral Wallet Credit, Hourly/Outstation Packages.
- [x] **Design & Prototype Polish Sprint (6/6):** Draggable 66% Rider map sheet, pulsing radar rings, custom SVG pins & rotated vehicles, Driver Net Take-Home offer takeover, unified completion receipt, interactive Admin Analytics charts.
- [x] **24 Worst-Case & Chaos QA Scenarios (24/24 Passed):** Double-booking race, double-accept race, GPS spoofing/stale fixes, PIN lockout, commission lock bypass, offline Admin 320px resilience, emulator network-cut recovery.
- [x] **UX & Auth Upgrades:** OTP Clipboard Auto-Paste, Automatic GPS Pickup + Semantic Destination Search, Dual-Role Same-Email Rider+Driver accounts, Google Play Internal Testing + Automated GitHub Actions Play Console publishing.

### 🟡 P2 — Post-Launch Scale
- [ ] **Self-Hosted Sri Lanka OSRM Server** (`sri-lanka-latest.osm.pbf` Docker container, ~\$10–15/mo) to replace public `router.project-osrm.org` for high-volume fallback.
- [ ] **SLIPS / CEFTS Bank Payout Batch CSV Export** from Admin `Payouts.tsx`.
- [ ] **Automated Driver Cancellation / Decline Rate Cooling-Off Rules**.
- [ ] **Twilio Proxy Live Numbers** for carrier-level masked calling (currently falls back cleanly to dispatch relay).
