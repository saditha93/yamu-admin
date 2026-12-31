# Yamu Taxi — P0 Activation Guide & Production Launch Checklist

> **27 December 2026 review.** See the [updated handoff](./HANDOFF.md) before activation. Phase 6 corrected SMS lockout and requires session configuration locally. Confirm actual delivery and session creation before activation. Local provider tests use simulated responses. Earlier completion estimates do not establish device or provider sign-off.

**Last Updated:** 2026-12-26 (Sri Lanka Time)  
**Purpose:** Single source of truth for (1) activating P0 Sri Lanka services whose code is **already deployed** (check the handoff before enabling services), (2) what is **already done** without keys, and (3) what we still need to **apply/complete** in Google Play Console & Production Infrastructure before public launch.

---

## 1. What Is Already Done (Zero Keys Needed — Live on Staging & Play Internal Testing)

Everything below is **already coded, tested, migrated (`001`–`052`), and live** on `api-staging.yamu.taxi`, `admin-staging.yamu.taxi`, and Google Play Internal Testing:

- ✅ **Dual-Role Same-Email Accounts (`052_multi_role_accounts.sql`):** One email can register & log into both **Yamu (Rider)** and **Yamu Driver** (`x-yamu-role` header + `yamu.accounts.roles text[]`).
- ✅ **Automatic GPS Pickup + Semantic Destination Search (`semantic-search.ts`):** Auto-acquires GPS pickup on mount, centers map, focuses drop-off, supports typo-tolerant Sri Lanka fuzzy/intent search (`"elal staton"`, `"nearest hosp"`), plus 1-tap Intent Chips.
- ✅ **OTP Clipboard Auto-Paste:** 1-tap paste & automatic 6-digit code detection on Rider & Driver sign-in.
- ✅ **P0 Backend & Mobile Code Ready (`051_p0_sms_payhere.sql`, `sms-auth.ts`, `payhere.ts`):**
  - Safely dormant (`enabled: false`) until keys are added to Vercel — nothing breaks while keys are pending.
  - Verified with `test/p0-textlk-payhere.test.mjs` (Text.lk `+94` OTP flow, rate-limiting, single wrong-code rejection, replay guard; PayHere checkout hash, auto-submit HTML, MD5 IPN verification & trip settlement).
- ✅ **All 6 P1 PickMe Parity Features (`050_p1_pickme_features.sql`):** Auto referral wallet credit, Hourly/Outstation packages, live ticking wait-time fee pill, 7d/30d Driver earnings chart & CSV statement, privacy-masked calling, 1-tap Lost Item / Issue.
- ✅ **All 6 Design & Prototype Polish Items + 24/24 Worst-Case Chaos QA Scenarios Passed.**
- ✅ **Google Play Console Internal Testing + Automated GitHub Actions Auto-Upload:**
  - Service account `yamu-play-upload@yamu-taxi-app.iam.gserviceaccount.com` active in Play Console (`8948559293315963463`).
  - `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` set in both `saditha93/yamu-rider` and `saditha93/yamu-driver`.
  - Every push to `staging` automatically builds the signed `.aab` and publishes directly to Google Play Internal Testing.

---

## 2. P0 Key Activation Steps (After readiness checks)

Add these environment variables in **Vercel → `yamu-admin` (API project) → Settings → Environment Variables** (select **Preview** for staging, **Production** for prod), then **Redeploy** the API.

### A. Text.lk — Sri Lanka `+94` Mobile SMS OTP
**Where to get keys:** Log in to [app.text.lk](https://app.text.lk) → **Developers → API Token** and **Sending → Sender IDs** (register/approve Sender ID e.g. `YamuTaxi` or use your approved test sender ID).

| Vercel Env Var | Example / Value | Required |
|---|---|---|
| `TEXTLK_API_TOKEN` | Your Text.lk Bearer API token | ✅ Yes |
| `TEXTLK_SENDER_ID` | Approved Sender ID (e.g. `YamuTaxi` or `TextLKDemo`) | ✅ Yes |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase Project Settings → API → `service_role` secret key | ✅ Yes (issues Supabase session after SMS OTP verify) |
| `TEXTLK_BASE_URL` | `https://app.text.lk/api/v3` | Optional (already default) |

**How to verify after Vercel redeploy:**
```bash
curl -s https://api-staging.yamu.taxi/v1/auth/sms/config
# Expected: {"enabled":true,"provider":"text.lk","countryCode":"+94"}
```
Once `enabled: true`, the **Mobile Number (`+94`)** option automatically activates inside both Yamu Rider and Yamu Driver apps — no new APK/AAB build required!

---

### B. PayHere — Local Sri Lanka LKR Card Gateway (Visa / Mastercard / FriMi / Genie)
**Where to get keys:** Log in to [sandbox.payhere.lk](https://sandbox.payhere.lk) (staging) or [www.payhere.lk](https://www.payhere.lk) (production) → **Integrations → Domains & Credentials**.

1. **Whitelist your domain in PayHere Merchant Portal:**
   - Staging: `api-staging.yamu.taxi`
   - Production: `api.yamu.taxi`
2. **Copy your Merchant ID & Merchant Secret** generated for that domain.
3. **Add Vercel Env Vars:**

| Vercel Env Var | Staging Value | Production Value | Required |
|---|---|---|---|
| `PAYHERE_MERCHANT_ID` | Sandbox Merchant ID | Live Merchant ID | ✅ Yes |
| `PAYHERE_MERCHANT_SECRET` | Sandbox Merchant Secret | Live Merchant Secret | ✅ Yes |
| `PAYHERE_SANDBOX` | `true` | `false` | ✅ Yes |

4. **Callback and redirect URLs** are built in `payments.ts` using `PUBLIC_API_URL`, which defaults to staging. Set it explicitly per environment.
   - Notify (IPN): `https://api-staging.yamu.taxi/v1/webhooks/payhere` *(prod: `https://api.yamu.taxi/v1/webhooks/payhere`)*
   - Return: `https://api-staging.yamu.taxi/v1/payments/payhere/return`
   - Cancel: `https://api-staging.yamu.taxi/v1/payments/payhere/cancel`
   - Checkout Redirect: `GET /v1/payments/payhere/redirect/:orderId`

**How to verify after Vercel redeploy:**
- Book a test ride in Rider app with **Card** selected → PayHere LKR checkout opens cleanly, test card succeeds, and IPN settles the trip to `paid` automatically (still displayed cleanly as **Card** in the app UI).

---

### C. LankaQR — Sri Lanka Bank QR Payments
**Where to get keys:** From your acquiring bank's LankaQR merchant onboarding (Commercial Bank, Sampath, HNB, BOC, NTB, etc.).

| Vercel Env Var | Example / Value | Required |
|---|---|---|
| `LANKAQR_MERCHANT_ID` | Bank-issued LankaQR Merchant ID | ✅ Yes |
| `LANKAQR_BANK_BIN` | Bank acquirer BIN / GUID | ✅ Yes |
| `LANKAQR_MERCHANT_NAME` | `YAMU TAXI` | ✅ Yes |
| `LANKAQR_MERCHANT_CITY` | `COLOMBO` | ✅ Yes |
| `LANKAQR_WEBHOOK_SECRET` | Shared HMAC-SHA256 webhook secret | ✅ Yes |

- **Webhook URL to give your bank:** `https://api-staging.yamu.taxi/v1/webhooks/lankaqr` *(prod: `https://api.yamu.taxi/v1/webhooks/lankaqr`)*

---

## 3. What We Still Need to Apply in Google Play Console (Before Public Launch)

Right now both apps are live on **Internal testing** (`taxi.yamu.rider.staging` and `taxi.yamu.driver.staging`). To publish publicly on Google Play Store:

### Step 1: Complete App Content & Store Listing (Both Apps)
- [ ] **Privacy Policy URL:** Publish a live privacy policy page (e.g., `https://yamu.taxi/privacy`) and enter it in **App content → Privacy policy**.
- [ ] **Data Safety Form:** Declare location (foreground for Rider; foreground + background for Driver), email/phone, photos (Driver KYC/profile), and payment info (processed via PayHere/PayPal).
- [ ] **App Access (Reviewer Login):** Provide a demo Rider & Driver test account (or OTP bypass instructions) so Google Play reviewers can log in and inspect the app.
- [ ] **Content Rating & Target Audience:** Complete the IARC questionnaire and mark target audience `18+` (or `16+`).
- [ ] **Background Location Declaration (Yamu Driver only):** Submit the short screen-recording video showing why Yamu Driver needs background location while online to match nearby rides & share live ETA with riders.
- [ ] **Store Listing Assets:**
  - App icon (`512×512 PNG`)
  - Feature graphic (`1024×500 PNG`)
  - At least 2–4 phone screenshots for **Yamu** and **Yamu Driver**
  - Short & full descriptions + support email (`support@yamu.taxi`).

### Step 2: Closed Testing → Production Access (Google Play Policy for Personal Accounts)
- [ ] Create a **Closed testing** release and opt-in **at least 12 testers** continuously for **14 consecutive days**.
- [ ] After 14 days, click **Apply for production** in Play Console Dashboard and answer the short testing questionnaire.

---

## 4. Production Infrastructure Cutover Checklist (`*.yamu.taxi`)

When moving from **Staging** to **Production**:
- [ ] **Supabase Production Project:** Create a dedicated production Supabase project in `ap-south-1` (Mumbai/closest to Sri Lanka), enable Auth (Email OTP + Passkeys + MFA `aal2` for Admin), and run `scripts/migrate.mjs` (`001`–`052`).
- [ ] **Vercel Production Domains:**
  - API: `https://api.yamu.taxi` (`APP_ENV=production`, `VERCEL_ENV=production`, live `DATABASE_URL`, live `SUPABASE_URL`, live `SUPABASE_SERVICE_ROLE_KEY`, live `PICKUP_PIN_SECRET`, live `TEXTLK_*`, live `PAYHERE_*` with `PAYHERE_SANDBOX=false`, live `LANKAQR_*`, live `GOOGLE_MAPS_API_KEY`).
  - Admin Console: `https://admin.yamu.taxi`.
- [ ] **Production Android Package IDs & Signing:**
  - Create production Play Console apps for `taxi.yamu.rider` and `taxi.yamu.driver` (separate from `.staging` test apps).
  - Generate dedicated production upload keystores (`YAMU_PROD_SIGNING`) and restrict production Google Maps API keys to the production SHA-1 fingerprints & package names.
  - Add production `firebase` `google-services.json` for `taxi.yamu.rider` and `taxi.yamu.driver`.
  - Update `downloads.yamu.taxi/.well-known/assetlinks.json` (or `yamu.taxi/.well-known/assetlinks.json`) with production SHA-256 fingerprints for Passkeys.
- [ ] **Two-Phone Real-World Smoke Test:** Test complete ride lifecycle (same-email Rider + Driver login, `+94` SMS OTP, auto-GPS pickup, semantic search, push alert sound, live wait-time pill, PayHere LKR Card + LankaQR + Cash, Driver unpaid commission lock, Admin refund/payout).
