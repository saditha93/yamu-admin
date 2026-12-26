# Yamu Taxi — Master Project Status, Decisions & Roadmap

**Last Updated:** 2026-12-26 (Sri Lanka Time)  
**Brand:** Ceylon Heritage (`#0F3D3E` Teal · `#E8A838` Amber · `#FBF8F3` Ivory)  
**Staging Environment:**
- **API:** `https://api-staging.yamu.taxi` (`/health` → `{"status":"ok"}`)
- **Admin Console:** `https://admin-staging.yamu.taxi`
- **APK Downloads:** `https://downloads.yamu.taxi/rider.apk` · `https://downloads.yamu.taxi/driver.apk`
- **Supabase Staging Project:** `onbmbkmoukooltyaiarv` (`ap-south-1`, migrations `001`–`049` applied)

---

## 1. Live Deployment Snapshot (`origin/staging`)

| Repository | Branch / Commit | Latest Staging APK Tag / Deploy | CI Status |
|---|---|---|---|
| `saditha93/yamu-admin` (API + Admin Console) | `staging` (`4534eae`) | Vercel Staging Auto-Deploy (`api-staging` & `admin-staging`) | ✅ Live |
| `saditha93/yamu-rider` (Expo Android/iOS) | `staging` (`384f218`) | `apk-staging-lankaqr-384f218` | ✅ CI Green · APK Building |
| `saditha93/yamu-driver` (Expo Android/iOS) | `staging` (`f308742`) | `apk-staging-commission-f308742` | ✅ CI Green · APK Building |

---

## 2. All Phases Status Overview

| Phase | Scope | Status | Completion | Notes |
|---|---|---|---|---|
| **Phase 1** | Booking reliability, Google Maps quota handling, named destinations, batch vehicle pricing, email OTP + recovery, API throttling | ✅ **Complete** | **100%** | Verified on staging & local emulator; 73+ automated tests passing. |
| **Phase 2** | Ceylon Heritage UI/UX parity across Rider, Driver, Admin; inside-app logo & launcher icons; responsive audit; persistent login + biometrics/passkeys; draggable full-screen map sheet, pulsing radar, custom SVG markers, unified receipt, net-earnings offer takeover, interactive Admin charts | ✅ **Complete** | **100%** | Full prototype visual & motion parity completed. |
| **Phase 3** | Real-time operations: Supabase Realtime sync, Admin live fleet map, Driver broadcast, demand/surge zones + polygon geofences, Rider CRM, Audit Log, Global Search, Zero-Hardcoding Platform Settings | ✅ **Complete** | **100%** | Zero hardcoded operational values; all settings live-editable from Admin Console. |
| **Phase 4** | Payments & PickMe Operations: Card (PayPal Orders v2 card-first), Saved Cards, LankaQR, Yamu Wallet + auto-refund, In-Ride Payment Switching, PickMe Unpaid Commission Lock, Driver Payouts, Landmarks, Back-to-Back queue, Driver/Vehicle photos, Push sound alerts, **Live Wait-Time Fee Pill, 7d/30d Driver Earnings & Statement, Auto Referral Wallet Credit, Hourly/Outstation Packages, Privacy-Masked Call, 1-Tap Lost Item/Issue** | ✅ **Complete** (external P0 keys/SMS pending) | **98%** | All P1 PickMe features built, tested & deployed; only external keys (LankaQR bank keys, `+94` SMS OTP, local PayHere) remain in P0. |
| **Phase 5** | Release Readiness: Automated E2E + load testing (`4,424+ req/s`), emulator pixel audit, production infra cutover, physical device testing, Play Store AAB & iOS TestFlight | 🟡 **In Progress** | **65%** | All 6 staging E2E/load/emulator test suites passed; production Supabase/Vercel cutover, LankaQR live keys, and Play Store/TestFlight submission remaining. |

---

## 3. Complete Summary of What We Built

### A. Rider App (`yamu-rider`)
- **Authentication:** 6-digit Email OTP + Password + Persistent Login + Biometric Unlock + Passkeys + English / Sinhala / Tamil language selector.
- **Map & Booking:** Google Maps with automatic 5-second failover to OpenMap (OSRM/Nominatim/Leaflet, no third-party overlay badges); nearby online drivers + pickup ETA; single-route batch pricing across vehicle categories (`Tuk / Flex / Standard / Van`); 1-tap Quick Pickup Landmarks; up to 3 intermediate stops; live in-trip route editor; scheduled rides; guest booking (up to 3 concurrent rides).
- **Payments:**
  - **Cash**, **Card** (requires adding a saved card first; PayPal Orders v2 card-first guest checkout behind the scenes — zero "PayPal" branding shown), **LankaQR** (in-ride scannable EMVCo PNG QR + exact LKR reference), and **Yamu Wallet** (instant atomic debit + automatic cancel refund).
  - **In-Ride Payment Switching:** Rider can switch between Cash, Card (gated on having a saved card), and LankaQR at any time while a ride is active and unpaid.
- **Safety & Post-Trip:** 4-digit Pickup PIN (5-attempt lockout), Driver Portrait & Vehicle Photos on arrival card, SOS + live GPS sharing, trusted contacts, in-app trip chat, pick-up/arrival push sound alerts, 1-tap rebook, receipt + star rating + dynamic tip chips.

### B. Driver App (`yamu-driver`)
- **Cockpit & Dispatch:** Always-visible map with Today's Earnings pill, surge zone indicators, verified partner badge, Daily Quest progress card, document expiry warnings, "On My Way" destination filter, and Back-to-Back next-ride queue.
- **Incoming Offers & Trip Flow:** PickMe-style heads-up push alerts with custom sound/vibration, countdown ring, road km/min, payment badge (`Cash / Card / LankaQR / Wallet`), decline reason selector, 4-stage trip stepper, auto-submit 4-digit Pickup PIN, Google Maps turn-by-turn deep-link.
- **Driver Profile, Photos & Commission Rules:**
  - Driver portrait & vehicle photo upload (visible to Rider on arrival and Admin during KYC).
  - PickMe-style **Commission & Payout Card** registration in Profile.
  - **PickMe Unpaid Commission Lock:** When unpaid commission reaches the Admin-configured LKR limit, incoming rides are automatically hidden and offer acceptance is blocked; a clear **Rides hidden · Commission due** banner appears with 1-tap **Pay Commission Now** using the driver's registered card.
  - **LankaQR:** Driver can display the trip's dynamic LankaQR on their own phone for the rider to scan and confirm receipt.

### C. Admin Console & NestJS API (`yamu-admin`)
- **Operations & Security:** Staff MFA (`aal2`) + RBAC + Custom Roles, Unified Audit Log, Global Quick Search, Real-time Supabase sync (`yamu:sync:dispatch`).
- **Fleet & Pricing:** Live Fleet Map (`<60s` GPS), Dynamic Surge (`1.0x–2.0x`) with 1-click rollback, Custom Polygon Geofence Zones, Pricing Plans & Vehicle Categories CRUD, Quick Pickup Landmarks CRUD, Promotions & Schedules.
- **Finance & CRM:** Driver Commission Ledger & Settlements (with red **Rides Hidden (Unpaid)** indicator), Driver Online-Ride Payout Runs (`Payouts.tsx`, displaying each driver's registered payout card), Rider CRM with Wallet Credits & Suspend/Reactivate, MFA-gated PayPal/Stripe Refunds, Audited Driver Broadcasts.
- **Zero-Hardcoding Platform Settings (`PlatformSettings.tsx`):** Daily quest target/bonus, doc expiry warning days, rider tip presets, nearby radar radius, PayPal LKR/USD FX override (`0 = auto live FX`), support phone/email, emergency Police/Ambulance numbers, offer expiry seconds, ride search timeout, **Driver unpaid commission limit (LKR)**, live announcement banner, and OpenMap fallback toggle.

---

## 4. Key Architecture & Product Decisions Log (ADRs)

| # | Decision | Rationale & Guardrails |
|---|---|---|
| **ADR-01** | **Google Maps Primary + OpenMap (OSRM/Nominatim/Leaflet) Automatic Fallback** | Keeps Google Maps accuracy while preventing quota lockouts. Automatic 5s failover. **Rule:** Never show "Google" or "OpenMap · OSM" attribution overlay badges inside the app map UI. |
| **ADR-02** | **Clean "Card" UX Backed by PayPal Orders v2 (`landing_page: 'BILLING'`)** | Stripe is not publicly available in Sri Lanka. PayPal Orders v2 with `shipping_preference: 'NO_SHIPPING'` and dynamic LKR→USD FX powers global Visa/Mastercard checkout. **Rule:** Never display "PayPal" branding in Rider/Driver UI — always show **Card**. |
| **ADR-03** | **Saved-Card Gate & In-Ride Payment Switching** | Matches PickMe/Uber UX: Card option is unavailable until the rider saves a card; active unpaid rides can switch between Cash, Card, and LankaQR (`POST /v1/trips/:id/payment-method`). |
| **ADR-04** | **EMVCo Sri Lanka LankaQR Built-In (`049_lankaqr_payments.sql`)** | Generates spec-compliant dynamic LKR EMVCo QR payloads (`5303144`, `5802LK`, CRC-16/CCITT) + PNG base64 + HMAC-SHA256 webhook settlement (`POST /v1/webhooks/lankaqr`). Activates immediately once bank merchant env vars are added. |
| **ADR-05** | **PickMe Driver Unpaid Commission Lock** | Drivers whose unpaid commission ≥ `driverCommissionLimitLkr` (Admin-configurable, default LKR 1,500) have incoming rides hidden and acceptance blocked until settled via registered card (`POST /v1/finance/settle-card`) or Admin settlement. |
| **ADR-06** | **Email OTP + Biometrics/Passkeys First; `+94` SMS/WhatsApp OTP Next** | Enables immediate global & tourist demos without SMS gateway friction; SMS/WhatsApp OTP planned as P0 before Sri Lanka public launch. |
| **ADR-07** | **Zero Hardcoding Policy** | All operational numbers, limits, contacts, quests, surge, FX overrides, and banners are stored in `yamu.platform_settings` and managed in Admin Console. |
| **ADR-08** | **Mobile Stability Guardrails** | (1) On Android Fabric, render base64 `<Image>` directly without `position: 'relative', overflow: 'hidden'` wrappers. (2) On Expo SDK 54+, use `sound: true` (never `'default'`) for system notification sounds and keep `'yamu_offer.wav'` on Driver offer channel. (3) Guard `RNCWebViewModule` lazily via `TurboModuleRegistry.get`. |

---

## 5. Master TODO List (What Is Left)

### 🔴 P0 — Public Sri Lanka Launch Blockers
- [ ] **Add Live LankaQR Bank Keys in Vercel** (`LANKAQR_MERCHANT_ID`, `LANKAQR_BANK_BIN`, `LANKAQR_MERCHANT_NAME`, `LANKAQR_MERCHANT_CITY`, `LANKAQR_WEBHOOK_SECRET`) and verify with a live Sri Lankan bank app scan.
- [ ] **Sri Lanka `+94` Mobile Number + SMS / WhatsApp OTP** (Notify.lk / Dialog / Twilio) alongside Email OTP.
- [ ] **Local LKR Card Gateway (PayHere / WebXPay / Cybersource)** with true card tokenization (MIT) for frictionless auto-charge at drop-off & driver commission auto-debit.
- [ ] **Production Infrastructure Cutover:** Provision production Supabase + Vercel (`api.yamu.taxi`, `admin.yamu.taxi`), run migrations `001`–`049`, restrict production Google Maps API keys, and test signed release APKs on physical Android devices.
- [ ] **Store Releases:** Cut signed Android AABs for Google Play Internal Testing and iOS builds for TestFlight.

### 🟠 P1 — High-Value PickMe Feature Parity (✅ Completed)
- [x] **Privacy-Masked In-Trip Voice Calling** (`POST /v1/trips/:id/call`, Twilio Proxy-ready with dispatch relay fallback, Rider & Driver buttons).
- [x] **Live Ticking Wait-Time Fee Pill** on Rider & Driver arrival screens (`PickupWait.tsx`) showing free grace countdown and live ticking LKR fee.
- [x] **Driver 7-Day / 30-Day Earnings Charts & Downloadable Payout Statements (CSV/Share)** (`GET /v1/earnings/monthly` + `yamu-driver/mobile/History.tsx`).
- [x] **1-Tap "Lost Item / Issue" on Rider Past Trip Receipts** wired directly into Admin `Support.tsx` (`yamu-rider/mobile/History.tsx`).
- [x] **Automated Referral Wallet Credit** (`050_p1_pickme_features.sql` trigger credits both referrer and referred rider's Yamu Wallet on first completed ride).
- [x] **Outstation / Hourly / Return-Trip Packages** (`yamu.ride_packages`, `GET /v1/packages`, Admin CRUD in `PlatformSettings.tsx`, Rider Packages strip).

### 🎨 P1 — Prototype Visual & Motion Polish (✅ Completed)
- [x] **Full-Screen (`66%`) Gesture-Draggable Bottom Sheet** on Rider home screen (`PinMap.tsx`).
- [x] **Pulsing Concentric Radar Rings Overlaid Directly on the Live Pickup Map** while searching for a driver (`GoogleMap.tsx`, `OpenMap.tsx`, `App.tsx`).
- [x] **Custom Ceylon Heritage SVG Map Pins & Smoothly Rotated Vehicle Markers** (bearing interpolation on both Google Maps and OpenMap).
- [x] **Driver Incoming Offer Full-Bleed Takeover** highlighting estimated **Net Take-Home (after commission)** alongside gross fare (`booking.ts` `commissionBps` + `yamu-driver/mobile/App.tsx`).
- [x] **Unified Rider Trip Completion Sheet** combining animated checkmark, driver photo/plate, fare summary, star rating, and tip chips on one clean card (`yamu-rider/mobile/App.tsx`).
- [x] **Interactive Revenue & Completion Charts** in Admin Analytics (`yamu-admin/apps/console/src/main.tsx`).

### 🟡 P2 — Post-Launch Scale
- [ ] **Self-Hosted Sri Lanka OSRM Server** (`sri-lanka-latest.osm.pbf` Docker container, ~\$10–15/mo) to replace public `router.project-osrm.org` for high-volume fallback.
- [ ] **SLIPS / CEFTS Bank Payout Batch CSV Export** from Admin `Payouts.tsx`.
- [ ] **Automated Driver Cancellation / Decline Rate Cooling-Off Rules**.
