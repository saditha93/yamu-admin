# yamu.taxi booking API

NestJS and PostgreSQL for the cash booking flow on configured routes. The API quotes a configured route, opens a booking, sends a manual offer, assigns one driver, validates pickup and records a cash receipt. Each status change increments the trip version and writes an event in the same transaction.

## Local setup

Use Node 24 and PostgreSQL. Copy `.env.example` to `.env`, supply an isolated database URL, a Supabase project URL with asymmetric signing keys, and a random 32-byte hex secret. Run `npm ci`, `npm run db:migrate`, `npm run build`, then `npm start`. A provisioning operator must create the test users in Supabase Auth and add matching user UUIDs and roles to `yamu.accounts`. Add approved pickup and drop-off labels and integer minor-unit fares to `yamu.service_routes`. Require TOTP for dispatch accounts. Use separate migration and runtime database users in hosted environments. The migration owner creates the private `yamu` schema and the runtime role needs only the table privileges required by this API.

The `/health` endpoint checks the running HTTP process. `/health/ready` checks the booking schema. The API requires a verified bearer token for every `/v1` endpoint.

Run `TEST_DATABASE_URL=postgresql://user@127.0.0.1:5432/yamu_test npm test` against a fresh disposable PostgreSQL database. The tests use a loopback JWKS server and generated signing keys. Tests cover role access, dispatcher MFA, expired quotes and offers, booking retries, concurrent offer acceptance, pickup PIN privacy and lockout, cancellation, and repeat completion.

For Vercel set Root Directory to `services/api`. Add `APP_ENV`, the pooler database URL, Supabase project URL, PIN secret and the matching Admin CORS origin per environment. Run migrations separately from Vercel builds. The first implementation uses a manually approved pool of drivers. Drivers can opt into nearby dispatch. Push and Realtime subscriptions are separate milestones.

## Foreground driver location

Apply migration 002 before deploying the API. Grant the runtime role SELECT, INSERT, UPDATE and DELETE on yamu.trip_locations. Verify readiness before distributing a fresh native Driver build with expo-location.

During an assigned, arrived or in-progress ride the assigned driver can opt in to POST /v1/trips/:id/location with latitude, longitude and capturedAt in epoch milliseconds. Only the rider receives driverLocation through trip reads. The app polls approximately every five seconds while open. Opening Google Maps sends the selected point to Google and displays a snapshot. Return to Rider to refresh.

Only the latest fix is stored. Stopping updates leaves the last fix readable for up to 30 seconds from capture. Completion and cancellation delete it. A ride left open retains the last fix in storage until closed. Background tracking is excluded.

## Nearby dispatch pilot

Apply 003_nearby before using these endpoints. Grant the runtime role SELECT, INSERT, UPDATE and DELETE on yamu.driver_presence and UPDATE(auto_offer) on yamu.service_routes. Set verified pickup_lat and pickup_lon on each supported route. Dispatchers with MFA can then enable or pause automatic offers per route in Admin. All routes start with automatic offers off.

Drivers choose Find nearby rides to share a foreground position with dispatch. Matching uses only the last 30 seconds of positions and a 5 km straight-line radius. Each new booking attempts one offer, skipping unavailable drivers and drivers with outstanding offers. The driver must still accept. For the first five minutes of a waiting ride, an eligible driver's fresh presence update can trigger a retry when no live offer exists. The API locks the oldest qualifying nearby request, checks the nearest eligible driver again and skips everyone already offered that trip. Each offer lasts 45 seconds. The same route switch controls initial offers and retries. Pausing leaves existing offers valid until expiry. Retries require foreground updates and use no scheduled jobs. Dispatch can still offer manually after the retry window closes.

Stopping availability or accepting a ride removes the presence row. Stale rows are excluded from matching. Configure a retention job before production to remove abandoned positions after app termination. In-trip sharing requires a separate opt-in.

## Map booking pilot

Apply 004_map_quotes. Permit the runtime role to read the new columns, insert map_details on quotes, and update only map_enabled, base_lkr, km_lkr and radius_km in addition to its existing grants. Map booking starts disabled. Dispatchers can opt in for a configured pickup in Map bookings and fares. The route pickup is the service center. Both pins must be within the configured radius. The 15 km, LKR 200 base and LKR 92/km defaults are for staging evaluation.

POST /v1/map-quotes accepts routeId, pickup and dropoff, each point comprising latitude and longitude. The server calculates great-circle distance rounded to metres, then rounds the final distance charge to the nearest minor unit. The 100 m minimum applies to rounded distance. There is no road routing or traffic estimate. Rates are stored with each quote. Disabling map bookings blocks new bookings of outstanding map quotes and leaves accepted rides intact. Preset routes retain their original fares. Map quotes and receipts contain coordinates and should be handled as personal information.

## Scheduled pickups

Apply 012 before deploying this API. In each approved environment, run scripts/schedule-dispatch.sql once as the database owner with pg_cron available. Confirm successful runs in cron.job_run_details and check for overdue scheduled rows. A local database without cron can call SELECT yamu.dispatch_due() for testing. The API alone does not run a timer.

- The standard taxi service accepts reservations on enabled routes with automatic offers. The quote includes the current window and server time. Submit POST /v1/schedules with quoteId and an ISO pickupAt including offset. The server checks quote ownership, expiry and route policy again. The first reservation consumes the quote and preserves its fare. A retry with the same pickup returns the current list.
- GET /v1/schedules returns upcoming reservations and recent failures or dispatch cancellations. Cancel before dispatch with POST /v1/schedules/:id/cancel. After dispatch, use normal active trip controls. Each rider may hold five upcoming pickups spaced at least one hour apart.
- MFA dispatchers can GET or POST /v1/admin/schedules. The policy action sets routeId, enabled, leadMinutes (10–720) and horizonDays (1–30). Pause new reservations here to preserve existing rides. Disabling the route, its automatic matching, or map service for a map reservation can cause failure at dispatch. The cancel action needs an id and public reason. The dispatch action takes an id and uses the same five-minute eligibility window as the worker.
- A minute tick processes up to 100 due pickups with row locks. A missed pickup fails instead of creating a late trip. Matching runs for up to five minutes from activation. Drivers need fresh foreground location. Status updates appear in the app on refresh or reopening. There are no background push or SMS alerts.
- Before stopping the job, pause new reservations and drain or cancel pending rides. Verify that no scheduled rows remain. Run SELECT cron.unschedule('yamu-scheduled-dispatch') to stop the timer. Leave the schema intact for existing trips.

## Android ride alerts on staging

Migration 013 creates the private device registry and queue. Apply scripts/staging-push.sql separately to the staging database. The switch starts disabled. Use a random shared secret in Vault (yamu_push_wake) and the ride-alerts Edge Function (PUSH_WAKE_SECRET). The worker checks this header before reading jobs, with Supabase gateway JWT verification disabled for this function only. Never put these values in mobile configuration.

1. Register taxi.yamu.rider.staging and taxi.yamu.driver.staging in the same staging Firebase project. Store each Android google-services.json as YAMU_STAGING_GOOGLE_SERVICES in the respective GitHub repository. This file must contain the correct Android client.
2. Configure the Firebase Cloud Messaging HTTP v1 API. Store a dedicated messaging service account JSON with permission to send messages as FCM_SERVICE_ACCOUNT in staging Edge Function secrets only. Keep keys out of Git, logs and chat.
3. Deploy ride-alerts using the Supabase CLI from the admin repo. Check that an unsigned POST returns 401. Confirm an authenticated empty drain returns 200. Check the retry job and database role grants. Once configured, set yamu.push_switch.enabled to true in staging. Setting it to false stops new wake requests. Previously queued alerts may still be delivered before expiry when resumed.
4. Push tag apk-staging-push-<commit> at staging HEAD in each mobile repository. These builds fail closed if Android configuration is absent. Install on Android with Google Play services. Sign in, enable ride alerts and grant notification access.
5. Test a short offer with Driver in the background and a recent GPS fix, then acceptance, arrival, completion, cancellation and scheduled failure with Rider in the background. Tapping a notification opens the app with its normal access checks. Check offline sign-out, revoked notification permission and account changes before rollout.

The queue wakes after commit. A minute job removes expired records and retries pending messages. Offer TTL is capped by its original expiry. A transient error can outlast the offer. Always fetch authoritative state on opening. Notifications do not extend Driver GPS availability, and delivery is best effort. Up to five device bindings per account expire after 30 days without refresh. No iOS delivery is configured.

### Staging delivery maintenance

Apply migration 014 for driver offer replacement. The worker uses the internal Supabase PostgreSQL connection and switches to service_role within each transaction to call the queue functions. This avoids dependence on the REST schema cache. The staging sender certificate registered on 18 December 2026 expires on 18 March 2027. Rotate the certificate and worker secret before that date and verify a background booking after rotation.

## Google Maps staging

Migration 015 limits Routes Essentials and Geocoding independently to 250 attempted requests per Pacific billing day (at most 7,750 per service per month). The quota reservation commits before an external request even when a later fare quote fails. Admin shows attempted usage. Google billing reports remain authoritative.

Activation requires a Google Maps billing project with verified remaining free allowances and restricted API keys. Restrict the Android keys to the respective staging package and signing SHA-1, the Admin Embed key to the staging Admin origin, and each server key to its single API. Configure Google-side quotas where supported, and budget alerts. Use a dedicated billing allocation or account for this deployment because other projects on the same billing account can consume the same monthly allowances.

Set GOOGLE_ROUTES_KEY and GOOGLE_GEOCODING_KEY on the staging API only after verifying these limits. Set VITE_GOOGLE_EMBED_KEY on staging Admin and YAMU_STAGING_ANDROID_MAPS_KEY in each mobile repository. Build with an apk-staging-maps-* tag after the keys are ready. Without a key, existing map bookings retain labeled straight-line fares and mobile builds retain the existing map experience. With a Routes key, a failed or exhausted road quote returns an error and preset fares remain available. Address search is explicit, and standard Android maps and Admin Embed use their free SKUs. Verify actual provider requests and device maps before distribution. 
