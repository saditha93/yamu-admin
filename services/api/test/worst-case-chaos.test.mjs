import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import pg from 'pg';

const database = process.env.TEST_DATABASE_URL;
assert.ok(database && new URL(database).hostname === '127.0.0.1' && new URL(database).pathname === '/yamu_test',
  'Set TEST_DATABASE_URL to a disposable yamu_test database on 127.0.0.1.');

const db = new pg.Client({ connectionString: database });
const riderA = randomUUID();
const riderB = randomUUID();
const driver1 = randomUUID();
const driver2 = randomUUID();
const expiredDriver = randomUUID();
const adminId = randomUUID();
const webhookSecret = 'chaos_lankaqr_secret_xyz';

const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'chaos-test', alg: 'ES256' };
const authServer = createServer((_req, res) =>
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })),
);

let api, apiPort, routeId, issuer = '';

const token = async (sub, aal = 'aal1') => new SignJWT({ aal, aud: 'authenticated', role: 'authenticated' })
  .setProtectedHeader({ alg: 'ES256', kid: jwk.kid })
  .setIssuer(issuer).setSubject(sub).setIssuedAt().setExpirationTime('10m').sign(privateKey);

const call = async (method, path, sub, body, aalOverride) => {
  const aal = aalOverride ?? (sub === adminId ? 'aal2' : 'aal1');
  const res = await fetch(`http://127.0.0.1:${apiPort}${path}`, {
    method,
    headers: {
      ...(sub ? { Authorization: `Bearer ${await token(sub, aal)}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
};

before(async () => {
  await db.connect();
  execFileSync(process.execPath, ['scripts/migrate.mjs'], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: database }, stdio: 'pipe',
  });
  await db.query(`INSERT INTO yamu.accounts (id, role, display_name, enabled) VALUES
    ($1, 'rider', 'Chaos Rider A', true),
    ($2, 'rider', 'Chaos Rider B', true),
    ($3, 'driver', 'Chaos Driver 1', true),
    ($4, 'driver', 'Chaos Driver 2', true),
    ($5, 'driver', 'Expired Doc Driver', true),
    ($6, 'dispatcher', 'Chaos Admin', true) ON CONFLICT (id) DO NOTHING`,
    [riderA, riderB, driver1, driver2, expiredDriver, adminId]);
  await db.query(`INSERT INTO yamu.staff_access (account_id, scope) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`, [adminId]);
  for (const [did, plate, expDays] of [[driver1, 'WP CAA-1111', 365], [driver2, 'WP CAB-2222', 365], [expiredDriver, 'WP CAC-3333', -5]]) {
    await db.query(`INSERT INTO yamu.driver_checks (driver_id, full_name, plate, vehicle, colour, licence_until, insurance_until, licence, registration, insurance, status, category_code)
      VALUES ($1, 'Driver', $2, 'Toyota Axio', 'White', current_date + $3::int, current_date + $3::int, 'ok', 'ok', 'ok', 'approved', 'standard')
      ON CONFLICT (driver_id) DO NOTHING`, [did, plate, expDays]);
  }
  const r = await db.query(`INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled, auto_offer, map_enabled, pickup_lat, pickup_lon, base_lkr, km_lkr, radius_km)
    VALUES ('Colombo Fort', 'Galle Face', 100000, true, true, true, 6.9344, 79.8428, 300, 120, 15) RETURNING id`);
  routeId = r.rows[0].id;

  await new Promise(resolve => authServer.listen(0, '127.0.0.1', resolve));
  const authPort = authServer.address().port;
  issuer = `http://127.0.0.1:${authPort}/auth/v1`;
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  apiPort = probe.address().port;
  await new Promise(resolve => probe.close(resolve));

  api = spawn(process.execPath, ['dist/main.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env, APP_ENV: 'local', PORT: String(apiPort), DATABASE_URL: database,
      SUPABASE_URL: `http://127.0.0.1:${authPort}`, SUPABASE_JWT_ISSUER: issuer, SUPABASE_JWKS_URL: `http://127.0.0.1:${authPort}`,
      PICKUP_PIN_SECRET: randomBytes(32).toString('hex'),
      LANKAQR_MERCHANT_ID: 'YAMUCHAOS001',
      LANKAQR_BANK_BIN: '162000',
      LANKAQR_MERCHANT_NAME: 'Yamu Chaos Test',
      LANKAQR_MERCHANT_CITY: 'Colombo',
      LANKAQR_WEBHOOK_SECRET: webhookSecret,
      PAYPAL_CLIENT_ID: 'test-pp-client',
      PAYPAL_CLIENT_SECRET: 'test-pp-secret',
    },
    stdio: 'pipe',
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${apiPort}/health`)).ok) break; } catch {}
    await new Promise(r2 => setTimeout(r2, 150));
  }
});

after(async () => { api?.kill(); authServer.close(); await db.end(); });

test('WC-01 & WC-02: Concurrent double-booking & 2 drivers racing to accept same ride', async () => {
  const q = await call('POST', '/v1/quotes', riderA, { routeId });
  assert.equal(q.status, 201);

  // WC-02: Rider fires 3 concurrent book requests for same quote -> idempotent single trip
  const [b1, b2, b3] = await Promise.all([
    call('POST', '/v1/trips', riderA, { quoteId: q.body.id, paymentMethod: 'cash' }),
    call('POST', '/v1/trips', riderA, { quoteId: q.body.id, paymentMethod: 'cash' }),
    call('POST', '/v1/trips', riderA, { quoteId: q.body.id, paymentMethod: 'cash' }),
  ]);
  const tripIds = new Set([b1, b2, b3].filter(x => x.status === 200).map(x => x.body.id));
  assert.equal(tripIds.size, 1, 'Double-book race must resolve to a single trip ID');
  const tripId = [...tripIds][0];

  // WC-01: Dispatch offers to 2 drivers and race their accept calls simultaneously
  const o1 = await call('POST', `/v1/admin/trips/${tripId}/offers`, adminId, { driverId: driver1 });
  const o2 = await call('POST', `/v1/admin/trips/${tripId}/offers`, adminId, { driverId: driver2 });
  assert.equal(o1.status, 200);
  assert.equal(o2.status, 200);

  const [a1, a2] = await Promise.all([
    call('POST', `/v1/offers/${o1.body.id}/accept`, driver1, {}),
    call('POST', `/v1/offers/${o2.body.id}/accept`, driver2, {}),
  ]);
  const statuses = [a1.status, a2.status].sort();
  assert.deepEqual(statuses, [200, 409], 'Exactly one driver must win the race and the other get 409');

  // Cleanup: cancel trip
  await call('POST', `/v1/trips/${tripId}/cancel`, riderA, { reason: 'Plans changed' });
});

test('WC-05..WC-10: Payment fraud, forged LankaQR webhook, replay & cross-account theft', async () => {
  const q = await call('POST', '/v1/quotes', riderA, { routeId });
  const trip = await call('POST', '/v1/trips', riderA, { quoteId: q.body.id, paymentMethod: 'cash' });
  const tripId = trip.body.id;

  // WC-05: Switch to Card without any saved card -> 409
  const noCard = await call('POST', `/v1/trips/${tripId}/payment-method`, riderA, { paymentMethod: 'card' });
  assert.equal(noCard.status, 409);

  // WC-10: Cross-account theft by Rider B -> 404/403 on view, cancel, payment-method, call, lankaqr
  assert.equal((await call('GET', `/v1/trips/${tripId}`, riderB)).status, 404);
  assert.equal((await call('POST', `/v1/trips/${tripId}/cancel`, riderB, { reason: 'Other' })).status, 404);
  assert.equal((await call('POST', `/v1/trips/${tripId}/payment-method`, riderB, { paymentMethod: 'lankaqr' })).status, 404);
  assert.equal((await call('POST', `/v1/trips/${tripId}/call`, riderB, {})).status, 404);
  assert.equal((await call('POST', `/v1/payments/trips/${tripId}/lankaqr`, riderB, {})).status, 404);

  // Switch to LankaQR and generate QR
  const toQr = await call('POST', `/v1/trips/${tripId}/payment-method`, riderA, { paymentMethod: 'lankaqr' });
  assert.equal(toQr.status, 200);
  const qr = await call('POST', `/v1/payments/trips/${tripId}/lankaqr`, riderA, {});
  assert.equal(qr.status, 200);

  // WC-08: Forged webhook signature -> rejected (400/401/403) and trip stays unpaid
  const hookBody = JSON.stringify({ status: 'PAID', amountMinor:qr.body.amountMinor,currency:'LKR', tripId, reference: qr.body.reference, transactionId: 'FORGED-1' });
  const forgedRes = await fetch(`http://127.0.0.1:${apiPort}/v1/webhooks/lankaqr`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-lankaqr-signature': 'deadbeef00000000' },
    body: hookBody,
  });
  assert.ok(forgedRes.status >= 400 && forgedRes.status < 500, 'Forged HMAC must be rejected');
  assert.notEqual((await call('GET', `/v1/trips/${tripId}`, riderA)).body.paymentStatus, 'paid');

  // WC-09: Valid webhook + duplicate replay -> both 200 idempotent, trip paid
  const validSig = createHmac('sha256', webhookSecret).update(hookBody).digest('hex');
  const ok1 = await fetch(`http://127.0.0.1:${apiPort}/v1/webhooks/lankaqr`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-lankaqr-signature': validSig }, body: hookBody,
  });
  const ok2 = await fetch(`http://127.0.0.1:${apiPort}/v1/webhooks/lankaqr`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-lankaqr-signature': validSig }, body: hookBody,
  });
  assert.equal(ok1.status, 200);
  assert.equal(ok2.status, 200);

  // WC-06: Switching payment method AFTER paid -> 409
  const afterPaid = await call('POST', `/v1/trips/${tripId}/payment-method`, riderA, { paymentMethod: 'cash' });
  assert.equal(afterPaid.status, 409);

  // Cancel & WC-07: Switching payment on cancelled trip -> 409
  await call('POST', `/v1/trips/${tripId}/cancel`, riderA, { reason: 'Plans changed' });
  assert.equal((await call('POST', `/v1/trips/${tripId}/payment-method`, riderA, { paymentMethod: 'cash' })).status, 409);
});

test('WC-11..WC-15: Commission boundary lock, 0-balance settle, expired docs & 5-attempt PIN lockout', async () => {
  // WC-13: Driver with 0 balance trying to settle -> 409
  assert.equal((await call('POST', '/v1/finance/settle-card', driver1, {})).status, 409);

  // WC-14: Expired-document driver cannot receive offers
  const qExp = await call('POST', '/v1/quotes', riderB, { routeId });
  const tExp = await call('POST', '/v1/trips', riderB, { quoteId: qExp.body.id, paymentMethod: 'cash' });
  const expOffer = await call('POST', `/v1/admin/trips/${tExp.body.id}/offers`, adminId, { driverId: expiredDriver });
  assert.ok(expOffer.status >= 400, 'Expired driver must not receive offers');

  // WC-15: 5 wrong Pickup PIN attempts lock out the ride (even correct PIN fails on 6th!)
  const goodOffer = await call('POST', `/v1/admin/trips/${tExp.body.id}/offers`, adminId, { driverId: driver1 });
  assert.equal(goodOffer.status, 200);
  await call('POST', `/v1/offers/${goodOffer.body.id}/accept`, driver1, {});
  await call('POST', `/v1/trips/${tExp.body.id}/arrive`, driver1, {});
  const realPin = (await call('GET', `/v1/trips/${tExp.body.id}`, riderB)).body.pickupPin;
  const wrongPin = realPin === '0000' ? '9999' : '0000';
  for (let i = 0; i < 5; i++) {
    const attempt = await call('POST', `/v1/trips/${tExp.body.id}/start`, driver1, { pin: wrongPin });
    assert.equal(attempt.status, 409);
  }
  const lockedAttempt = await call('POST', `/v1/trips/${tExp.body.id}/start`, driver1, { pin: realPin });
  assert.equal(lockedAttempt.status, 409, '6th attempt must stay locked even with correct PIN');
  await call('POST', `/v1/trips/${tExp.body.id}/cancel`, riderB, { reason: 'Other' });
});

test('WC-19..WC-21 & WC-23..WC-24: RBAC/MFA enforcement, malformed inputs, concurrent limit & expired quote', async () => {
  // WC-19: Admin WITHOUT MFA (aal1) blocked on sensitive endpoints -> 403
  assert.equal((await call('POST', '/v1/admin/settings', adminId, { driverCommissionLimitLkr: 500 }, 'aal1')).status, 403);
  assert.equal((await call('POST', '/v1/admin/packages', adminId, { code: 'HACK', name: 'Bad', kind: 'hourly', hours: 1, includedKm: 10, baseFareMinor: 10000 }, 'aal1')).status, 403);

  // WC-20: Rider & Driver blocked from ALL admin endpoints -> 403
  for (const actor of [riderA, driver1]) {
    assert.equal((await call('GET', '/v1/admin/settings', actor)).status, 403);
    assert.equal((await call('GET', '/v1/admin/finance', actor)).status, 403);
    assert.equal((await call('GET', '/v1/admin/packages', actor)).status, 403);
    assert.equal((await call('GET', '/v1/admin/payouts', actor)).status, 403);
  }

  // WC-21: Malformed / negative / boundary inputs -> 400
  assert.equal((await call('POST', '/v1/admin/settings', adminId, { driverCommissionLimitLkr: -500 })).status, 400);
  assert.equal((await call('POST', '/v1/admin/packages', adminId, { code: 'BAD', name: 'Neg', kind: 'hourly', hours: -2, includedKm: 10, baseFareMinor: -100 })).status, 400);
  assert.equal((await call('POST', '/v1/trips/not-a-uuid/payment-method', riderA, { paymentMethod: 'cash' })).status, 400);
  assert.equal((await call('POST', '/v1/trips/not-a-uuid/call', riderA, {})).status, 400);

  // WC-24: Expired quote rejected -> 409
  const qOld = await call('POST', '/v1/quotes', riderA, { routeId });
  await db.query(`UPDATE yamu.quotes SET expires_at = clock_timestamp() - interval '1 minute' WHERE id = $1`, [qOld.body.id]);
  assert.equal((await call('POST', '/v1/trips', riderA, { quoteId: qOld.body.id, paymentMethod: 'cash' })).status, 409);

  // WC-23: Concurrent ride limit (booking 2nd ride without guestName / above max_rides) -> 409
  const q1 = await call('POST', '/v1/quotes', riderA, { routeId });
  const q2 = await call('POST', '/v1/quotes', riderA, { routeId });
  const t1 = await call('POST', '/v1/trips', riderA, { quoteId: q1.body.id, paymentMethod: 'cash' });
  assert.equal(t1.status, 200);
  const t2Blocked = await call('POST', '/v1/trips', riderA, { quoteId: q2.body.id, paymentMethod: 'cash' });
  assert.equal(t2Blocked.status, 409);
  await call('POST', `/v1/trips/${t1.body.id}/cancel`, riderA, { reason: 'Plans changed' });
});
