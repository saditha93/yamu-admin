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
