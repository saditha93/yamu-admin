# yamu.taxi booking API

NestJS and PostgreSQL for the first Badulla–Ella cash booking flow. The API quotes a configured route, opens a booking, sends a manual offer, assigns one driver, validates pickup and records a cash receipt. Each status change increments the trip version and writes an event in the same transaction.

## Local setup

Use Node 24 and PostgreSQL. Copy `.env.example` to `.env`, supply an isolated database URL, a Supabase project URL with asymmetric signing keys, and a random 32-byte hex secret. Run `npm ci`, `npm run db:migrate`, `npm run build`, then `npm start`. A provisioning operator must create the test users in Supabase Auth and add matching user UUIDs and roles to `yamu.accounts`. Add approved pickup and drop-off labels and integer minor-unit fares to `yamu.service_routes`. Require TOTP for dispatch accounts. Use separate migration and runtime database users in hosted environments. The migration owner creates the private `yamu` schema and the runtime role needs only the table privileges required by this API.

The `/health` endpoint checks the running HTTP process. `/health/ready` checks the booking schema. The API requires a verified bearer token for every `/v1` endpoint.

Run `TEST_DATABASE_URL=postgresql://user@127.0.0.1:5432/yamu_test npm test` against a fresh disposable PostgreSQL database. The tests use a loopback JWKS server and generated signing keys. Tests cover role access, dispatcher MFA, expired quotes and offers, booking retries, concurrent offer acceptance, pickup PIN privacy and lockout, cancellation, and repeat completion.

For Vercel set Root Directory to `services/api`. Add `APP_ENV`, the pooler database URL, Supabase project URL, PIN secret and the matching Admin CORS origin per environment. Run migrations separately from Vercel builds. The first implementation uses a manually approved pool of drivers. Driver presence, GPS, automatic dispatch, push and Realtime subscriptions are separate milestones.
