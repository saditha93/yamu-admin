import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import pg from 'pg';

const database = process.env.TEST_DATABASE_URL;
assert.ok(database && new URL(database).hostname === '127.0.0.1' && new URL(database).pathname === '/yamu_test',
  'Set TEST_DATABASE_URL to a disposable yamu_test database on 127.0.0.1.');

const db = new pg.Client({ connectionString: database });
const riderId = randomUUID();
const driverId = randomUUID();
const adminId = randomUUID();
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'comm-lock-test', alg: 'ES256' };
const authServer = createServer((_req, res) =>
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })),
);

let api;
let apiPort;
let routeId;
let issuer = '';

const token = async (sub, aal = 'aal1') => new SignJWT({ aal, aud: 'authenticated', role: 'authenticated' })
  .setProtectedHeader({ alg: 'ES256', kid: jwk.kid })
  .setIssuer(issuer)
  .setSubject(sub)
  .setIssuedAt()
  .setExpirationTime('10m')
  .sign(privateKey);

const call = async (method, path, sub, body) => {
  const res = await fetch(`http://127.0.0.1:${apiPort}${path}`, {
    method,
    headers: {
      ...(sub ? { Authorization: `Bearer ${await token(sub, sub === adminId ? 'aal2' : 'aal1')}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

before(async () => {
  await db.connect();
  execFileSync(process.execPath, ['scripts/migrate.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: database },
    stdio: 'pipe',
  });
  await db.query(`INSERT INTO yamu.accounts (id, role, display_name, enabled) VALUES
    ($1, 'rider', 'Lock Rider', true),
    ($2, 'driver', 'Lock Driver', true),
    ($3, 'dispatcher', 'Lock Admin', true)
    ON CONFLICT (id) DO NOTHING`, [riderId, driverId, adminId]);
  await db.query(`INSERT INTO yamu.staff_access (account_id, scope) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`, [adminId]);
  await db.query(`INSERT INTO yamu.driver_checks (driver_id, full_name, plate, vehicle, colour, licence_until, insurance_until, licence, registration, insurance, status, category_code)
    VALUES ($1, 'Lock Driver', 'WP CAB-9999', 'Toyota Axio', 'White', current_date + 365, current_date + 365, 'ok', 'ok', 'ok', 'approved', 'standard')
    ON CONFLICT (driver_id) DO NOTHING`, [driverId]);
  const r = await db.query(`INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled, auto_offer, map_enabled, pickup_lat, pickup_lon, base_lkr, km_lkr, radius_km)
    VALUES ('Colombo Fort', 'Galle Face', 120000, true, true, true, 6.9344, 79.8428, 300, 120, 15) RETURNING id`);
  routeId = r.rows[0].id;

  await new Promise((resolve) => authServer.listen(0, '127.0.0.1', resolve));
  const authPort = authServer.address().port;
  issuer = `http://127.0.0.1:${authPort}/auth/v1`;

  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  apiPort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  api = spawn(process.execPath, ['dist/main.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      APP_ENV: 'local',
      PORT: String(apiPort),
      DATABASE_URL: database,
      SUPABASE_URL: `http://127.0.0.1:${authPort}`,
      SUPABASE_JWT_ISSUER: issuer,
      SUPABASE_JWKS_URL: `http://127.0.0.1:${authPort}`,
      PICKUP_PIN_SECRET: randomBytes(32).toString('hex'),
    },
    stdio: 'pipe',
  });

  for (let i = 0; i < 60; i++) {
    try {
      const h = await fetch(`http://127.0.0.1:${apiPort}/health`);
      if (h.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
});

after(async () => {
  api?.kill();
  authServer.close();
  await db.end();
});

test('PickMe rule: unpaid driver commission hides rides and blocks accept until settled by card', async () => {
  // Admin sets commission limit to LKR 100
  const setCfg = await call('POST', '/v1/admin/settings', adminId, { driverCommissionLimitLkr: 100 });
  assert.equal(setCfg.status, 200);

  // Create a ride and dispatch offer to driver while driver has 0 unpaid commission
  const q = await call('POST', '/v1/quotes', riderId, { routeId });
  const trip = await call('POST', '/v1/trips', riderId, { quoteId: q.body.id, paymentMethod: 'cash' });
  assert.equal(trip.status, 200);
  const offerRes = await call('POST', `/v1/admin/trips/${trip.body.id}/offers`, adminId, { driverId });
  assert.equal(offerRes.status, 200);

  // Driver sees offer normally when balance is 0
  const beforeOffers = await call('GET', '/v1/drivers/me/offers', driverId);
  assert.equal(beforeOffers.status, 200);
  assert.equal(beforeOffers.body.length, 1);

  // Simulate unpaid commission of LKR 150 (>= LKR 100 limit)
  await db.query(
    `INSERT INTO yamu.finance_events (id, driver_id, actor_id, kind, amount_minor, reference)
     VALUES ($1, $2, $3, 'adjustment', 15000, 'Unpaid cash commission test')`,
    [randomUUID(), driverId, adminId],
  );

  // Finance endpoint flags ridesHidden = true
  const finBlocked = await call('GET', '/v1/finance', driverId);
  assert.equal(finBlocked.status, 200);
  assert.equal(finBlocked.body.ridesHidden, true);
  assert.equal(finBlocked.body.balance.balanceMinor, 15000);

  // Incoming offers are now HIDDEN from the unpaid driver
  const hiddenOffers = await call('GET', '/v1/drivers/me/offers', driverId);
  assert.equal(hiddenOffers.status, 200);
  assert.equal(hiddenOffers.body.length, 0);

  // Attempting to accept the offer directly is blocked with 409
  const blockedAccept = await call('POST', `/v1/offers/${offerRes.body.id}/accept`, driverId, {});
  assert.equal(blockedAccept.status, 409);

  // Settling without a registered card fails with 409
  const noCardSettle = await call('POST', '/v1/finance/settle-card', driverId, {});
  assert.equal(noCardSettle.status, 409);

  // Driver registers a Commission Card and settles balance
  const addCard = await call('POST', '/v1/cards', driverId, {
    brand: 'Visa', last4: '4242', expMonth: 12, expYear: 2029, holderName: 'Lock Driver', purpose: 'commission_payout',
  });
  assert.equal(addCard.status, 200);

  const settled = await call('POST', '/v1/finance/settle-card', driverId, {});
  assert.equal(settled.status, 200);
  assert.equal(settled.body.ridesHidden, false);
  assert.equal(settled.body.balance.balanceMinor, 0);

  // Rides are IMMEDIATELY visible again!
  const restoredOffers = await call('GET', '/v1/drivers/me/offers', driverId);
  assert.equal(restoredOffers.status, 200);
  assert.equal(restoredOffers.body.length, 1);
});
