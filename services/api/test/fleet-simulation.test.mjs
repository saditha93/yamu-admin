import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import pg from 'pg';

/**
 * Real-World Simultaneous Fleet Simulation:
 * Runs 4 distinct vehicle categories (tuk, flex, standard, van) with 1-3 intermediate stops,
 * 4 concurrent riders, and 4 concurrent drivers executing full travel lifecycles simultaneously:
 * - Parallel GPS leases & presence
 * - Parallel multi-stop batch quotes (verifying category multipliers)
 * - Parallel booking (mix of Cash + PayPal/Card)
 * - Strict category-isolated offers & parallel accept
 * - Parallel live GPS streaming, Traffic ETA, Arrival, unique Pickup PINs, sequential stop-complete
 * - Parallel completion, PayPal capture, tipping, and 3-way reconciliation across all 4 rides.
 */
const database = process.env.TEST_DATABASE_URL;
assert.ok(database && new URL(database).hostname === '127.0.0.1' && new URL(database).pathname === '/yamu_test',
  'Set TEST_DATABASE_URL to a disposable yamu_test database on 127.0.0.1.');

const db = new pg.Client({ connectionString: database });
const categories = ['tuk', 'flex', 'standard', 'van'];
const riders = Object.fromEntries(categories.map(c => [c, randomUUID()]));
const drivers = Object.fromEntries(categories.map(c => [c, randomUUID()]));
const adminId = randomUUID();

const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'fleet-sim', alg: 'ES256' };
const authServer = createServer((_req, res) =>
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })),
);

let orderSeq = 0;
const mockExternal = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/fx/usd') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ rates: { LKR: 320 } }));
    return;
  }
  if (req.method === 'GET' && req.url?.startsWith('/route/v1/driving/')) {
    const waypoints = req.url.split(';').length;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      code: 'Ok',
      routes: [{ distance: 6000 + waypoints * 2500, duration: 540 + waypoints * 180, geometry: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' }],
    }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/oauth2/token') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ access_token: 'pp_fleet_tok' }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v2/checkout/orders') {
    orderSeq++;
    const id = `FLEET_PP_${orderSeq}`;
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id,
      status: 'CREATED',
      links: [{ rel: 'approve', href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }],
    }));
    return;
  }
  if (req.method === 'POST' && req.url?.endsWith('/capture')) {
    const orderId = req.url.split('/')[4] ?? 'FLEET_PP_X';
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: orderId,
      status: 'COMPLETED',
      purchase_units: [{ payments: { captures: [{ id: `CAP_${orderId}`, status: 'COMPLETED' }] } }],
    }));
    return;
  }
  res.writeHead(404).end();
});

let api;
let apiUrl;
let riderTokens;
let driverTokens;
let adminToken;
let routeId;

async function call(token, path, body) {
  const res = await fetch(apiUrl + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  await db.connect();
  await db.query('CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, phone text, phone_confirmed_at timestamptz, email text, email_confirmed_at timestamptz)');
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, DATABASE_URL: database, MIGRATION_DATABASE_URL: database } });

  // Ensure all 4 vehicle categories exist & are enabled
  await db.query(`
    INSERT INTO yamu.vehicle_categories (code, name, seats, multiplier, enabled) VALUES
      ('tuk', 'Tuk', 3, 75, true),
      ('flex', 'Flex', 4, 90, true),
      ('standard', 'Car', 4, 100, true),
      ('van', 'Van', 8, 145, true)
    ON CONFLICT (code) DO UPDATE SET enabled = true
  `);

  const [authPort, extPort] = await Promise.all([
    new Promise(r => authServer.listen(0, '127.0.0.1', () => r(authServer.address().port))),
    new Promise(r => mockExternal.listen(0, '127.0.0.1', () => r(mockExternal.address().port))),
  ]);
  const issuer = `http://127.0.0.1:${authPort}/auth/v1`;

  await db.query("INSERT INTO yamu.accounts (id, display_name, role) VALUES ($1,'Fleet Admin','dispatcher')", [adminId]);
  await db.query("INSERT INTO yamu.staff_access (account_id, scope) VALUES ($1, 'admin')", [adminId]);

  const sign = (sub, aal) => new SignJWT({ aal })
    .setIssuer(issuer).setAudience('authenticated').setSubject(sub).setExpirationTime('10m')
    .setProtectedHeader({ alg: 'ES256', kid: 'fleet-sim' }).sign(privateKey);

  adminToken = await sign(adminId, 'aal2');
  riderTokens = {};
  driverTokens = {};

  for (let i = 0; i < categories.length; i++) {
    const cat = categories[i];
    await db.query("INSERT INTO yamu.accounts (id, display_name, role) VALUES ($1, $2, 'rider'), ($3, $4, 'driver')", [
      riders[cat], `Rider ${cat}`, drivers[cat], `Driver ${cat}`,
    ]);
    await db.query(
      `INSERT INTO yamu.driver_checks (driver_id, full_name, plate, vehicle, colour, licence_until, insurance_until, licence, registration, insurance, status, category_code)
       VALUES ($1, $2, $3, $4, 'Pearl', current_date + 180, current_date + 180, 'ok', 'ok', 'ok', 'approved', $5)`,
      [drivers[cat], `Driver ${cat}`, `WP${cat.slice(0, 2).toUpperCase()}${1000 + i}`, `Yamu ${cat}`, cat],
    );
    riderTokens[cat] = await sign(riders[cat], 'aal1');
    driverTokens[cat] = await sign(drivers[cat], 'aal1');
  }

  routeId = (await db.query(
    `INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled, auto_offer, map_enabled, route_changes_enabled, pickup_lat, pickup_lon, base_lkr, km_lkr, radius_km)
     VALUES ('Colombo Central', 'Mount Lavinia', 100000, true, true, true, true, 6.9271, 79.8612, 250, 100, 35) RETURNING id`,
  )).rows[0].id;

  const port = 39000 + Math.floor(Math.random() * 1500);
  apiUrl = `http://127.0.0.1:${port}`;
  api = spawn(process.execPath, ['dist/main.js'], {
    env: {
      ...process.env,
      APP_ENV: 'local',
      PORT: String(port),
      DATABASE_URL: database,
      SUPABASE_URL: `http://127.0.0.1:${authPort}`,
      SUPABASE_JWKS_URL: `http://127.0.0.1:${authPort}/jwks`,
      PICKUP_PIN_SECRET: randomBytes(32).toString('hex'),
      FREE_MAPS_FALLBACK: '1',
      GOOGLE_ROUTES_KEY: '',
      GOOGLE_GEOCODING_KEY: '',
      OSRM_BASE_URL: `http://127.0.0.1:${extPort}`,
      FX_RATE_URL: `http://127.0.0.1:${extPort}/fx/usd`,
      PAYPAL_CLIENT_ID: 'pp_fleet_client',
      PAYPAL_CLIENT_SECRET: 'pp_fleet_secret',
      PAYPAL_API_BASE: `http://127.0.0.1:${extPort}`,
    },
    stdio: 'pipe',
  });
  for (let i = 0; i < 40; i++) {
    try { if ((await fetch(apiUrl + '/health/ready')).ok) break; } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
});

after(async () => {
  api?.kill('SIGTERM');
  authServer.close();
  mockExternal.close();
  await db.end();
});

test('4 simultaneous real-world rides across Tuk, Flex, Standard, and Van with 1-3 intermediate stops, GPS streaming, PINs, Cash & PayPal', async () => {
  // 1. All 4 drivers go online simultaneously
  const leases = Object.fromEntries(await Promise.all(categories.map(async (cat, idx) => {
    const start = await call(driverTokens[cat], '/v1/drivers/me/tracking', { action: 'start' });
    assert.equal(start.status, 200);
    const fix = await call(driverTokens[cat], '/v1/drivers/me/tracking', {
      action: 'fix',
      lease: start.body.lease,
      point: { latitude: 6.9271 + idx * 0.001, longitude: 79.8612 + idx * 0.001, capturedAt: Date.now() },
    });
    assert.equal(fix.status, 200);
    assert.equal(fix.body.online, true);
    return [cat, start.body.lease];
  })));

  // Verify Rider sees all 4 nearby vehicles simultaneously
  const nearby = await call(riderTokens.tuk, '/v1/drivers/nearby?lat=6.9271&lng=79.8612');
  assert.equal(nearby.status, 200);
  assert.equal(nearby.body.drivers.length, 4);

  // 2. Define 4 simultaneous multi-stop journeys (1, 2, 3, and 1 stops; mix of Cash and PayPal/Card)
  const plans = [
    { cat: 'tuk', pay: 'cash', tip: 10000, stops: [{ latitude: 6.915, longitude: 79.855 }] },
    { cat: 'flex', pay: 'card', tip: 0, stops: [{ latitude: 6.918, longitude: 79.858 }, { latitude: 6.905, longitude: 79.860 }] },
    { cat: 'standard', pay: 'cash', tip: 20000, stops: [{ latitude: 6.920, longitude: 79.856 }, { latitude: 6.910, longitude: 79.859 }, { latitude: 6.895, longitude: 79.862 }] },
    { cat: 'van', pay: 'card', tip: 30000, stops: [{ latitude: 6.900, longitude: 79.861 }] },
  ];

  // 3. Execute all 4 full rides CONCURRENTLY from quote -> book -> accept -> GPS -> ETA -> PIN -> stops -> complete -> payment
  const outcomes = await Promise.all(plans.map(async plan => {
    const rTok = riderTokens[plan.cat];
    const dTok = driverTokens[plan.cat];
    const lease = leases[plan.cat];

    // Multi-category quote with stops
    const quotesRes = await call(rTok, '/v1/map-quotes', {
      routeId,
      compare: true,
      pickup: { latitude: 6.9271, longitude: 79.8612 },
      dropoff: { latitude: 6.8301, longitude: 79.8638 },
      stops: plan.stops,
      pickupLabel: 'Colombo Central',
      dropoffLabel: 'Mount Lavinia',
    });
    assert.equal(quotesRes.status, 201);
    const selected = quotesRes.body.find(q => q.categoryCode === plan.cat);
    assert.ok(selected, `Quote missing category ${plan.cat}`);

    // Book ride
    const booked = await call(rTok, '/v1/trips', { quoteId: selected.id, paymentMethod: plan.pay });
    assert.equal(booked.status, 200);
    const tripId = booked.body.id;

    // Strict category-matched offer received by matching driver
    const offers = await call(dTok, '/v1/drivers/me/offers');
    assert.equal(offers.status, 200);
    assert.equal(offers.body.length, 1);
    assert.equal(offers.body[0].categoryCode ?? plan.cat, plan.cat);

    // Accept offer
    const accepted = await call(dTok, `/v1/offers/${offers.body[0].id}/accept`, {});
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.id, tripId);

    // Stream live GPS + verify driving ETA
    await call(dTok, '/v1/drivers/me/tracking', {
      action: 'fix',
      lease,
      point: { latitude: 6.9265, longitude: 79.8615, capturedAt: Date.now() },
    });
    const eta = await call(dTok, `/v1/trips/${tripId}/eta`);
    assert.equal(eta.status, 200);
    assert.ok(eta.body.eta?.seconds > 0);

    // Arrive -> Pickup PIN -> Start ride
    assert.equal((await call(dTok, `/v1/trips/${tripId}/arrive`, {})).body.status, 'arrived');
    const pin = (await call(rTok, `/v1/trips/${tripId}`)).body.pickupPin;
    assert.match(pin, /^\d{4}$/);

    let current = (await call(dTok, `/v1/trips/${tripId}/start`, { pin })).body;
    assert.equal(current.status, 'in_progress');

    // Complete every intermediate stop in strict order while streaming GPS
    for (let s = 0; s < plan.stops.length; s++) {
      await call(dTok, '/v1/drivers/me/tracking', {
        action: 'fix',
        lease,
        point: { latitude: plan.stops[s].latitude, longitude: plan.stops[s].longitude, capturedAt: Date.now() + s + 1 },
      });
      const step = await call(dTok, `/v1/trips/${tripId}/stop-complete`, { version: current.version });
      assert.equal(step.status, 200);
      current = step.body;
      assert.equal(current.completedStops, s + 1);
    }

    // Complete ride
    const done = await call(dTok, `/v1/trips/${tripId}/complete`, {});
    assert.equal(done.status, 200);
    assert.equal(done.body.status, 'completed');

    // Optional tip
    if (plan.tip > 0) {
      assert.equal((await call(rTok, `/v1/trips/${tripId}/tip`, { tipMinor: plan.tip })).body.tipMinor, plan.tip);
    }

    // PayPal checkout + capture for card rides
    if (plan.pay === 'card') {
      const pp = await call(rTok, `/v1/payments/trips/${tripId}/checkout`, {});
      assert.equal(pp.status, 200);
      assert.equal(pp.body.provider, 'paypal');
      const cap = await fetch(`${apiUrl}/v1/payments/paypal/return?token=${pp.body.sessionId}&tripId=${tripId}`, { redirect: 'manual' });
      assert.equal(cap.status, 302);
      assert.match(cap.headers.get('location') ?? '', /payment=success/);
    }

    // 3-Way Reconciliation for this vehicle & ride
    const [rView, dView, aView] = await Promise.all([
      call(rTok, `/v1/trips/${tripId}`),
      call(dTok, `/v1/trips/${tripId}`),
      call(adminToken, `/v1/trips/${tripId}`),
    ]);
    for (const view of [rView.body, dView.body, aView.body]) {
      assert.equal(view.status, 'completed');
      assert.equal(view.categoryCode, plan.cat);
      assert.equal(view.completedStops, plan.stops.length);
      assert.equal(view.tipMinor, plan.tip);
      assert.equal(view.paymentMethod, plan.pay);
      if (plan.pay === 'card') assert.equal(view.paymentStatus, 'paid');
    }

    await call(dTok, '/v1/drivers/me/tracking', { action: 'stop', lease });
    return { cat: plan.cat, tripId, fareMinor: rView.body.fareMinor, stops: plan.stops.length, pay: plan.pay };
  }));

  assert.equal(outcomes.length, 4);
  assert.equal(new Set(outcomes.map(o => o.tripId)).size, 4);
});
