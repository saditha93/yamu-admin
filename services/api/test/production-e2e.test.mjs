import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import pg from 'pg';
import sharp from 'sharp';

/**
 * Full Production-Level E2E Journey Test:
 * 1. Rider Account Creation & Login (recent OTP registration + profile check)
 * 2. Driver Account Creation, KYC Document Submission & Admin MFA Approval
 * 3. Driver Goes Online (GPS lease + presence) & Rider Sees Nearby Supply + Pickup ETA
 * 4. Loyalty / Promo Campaign Creation & Rider Fare Quote with Promo Preview
 * 5. Rider Books Ride with PayPal / Card Payment
 * 6. Driver Receives Auto-Offer, Accepts, Shares GPS & Confirms Traffic ETA
 * 7. Driver Arrives -> Rider Pickup PIN -> Start Ride -> Complete Ride
 * 8. PayPal Checkout (Live FX LKR->USD), Capture, Driver Tip (+LKR 200), Rating & 3-Way Receipt Reconciliation
 */
const database = process.env.TEST_DATABASE_URL;
assert.ok(database && new URL(database).hostname === '127.0.0.1' && new URL(database).pathname === '/yamu_test',
  'Set TEST_DATABASE_URL to a disposable yamu_test database on 127.0.0.1.');

const db = new pg.Client({ connectionString: database });
const riderId = randomUUID();
const driverId = randomUUID();
const adminId = randomUUID();
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'e2e-prod', alg: 'ES256' };

const authServer = createServer((_req, res) =>
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })),
);

let duringCheckout;
const mockExternal = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/fx/usd') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ rates: { LKR: 330 } }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/oauth2/token') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ access_token: 'pp_e2e_token' }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v2/checkout/orders') {
    if(duringCheckout)await duringCheckout();
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: 'ORDER_E2E_001',
      status: 'CREATED',
      links: [{ rel: 'approve', href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER_E2E_001' }],
    }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v2/checkout/orders/ORDER_E2E_001/capture') {
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: 'ORDER_E2E_001',
      status: 'COMPLETED',
      purchase_units: [{ payments: { captures: [{ id: 'CAP_E2E_001', status: 'COMPLETED' }] } }],
    }));
    return;
  }
  if (req.method === 'GET' && req.url?.startsWith('/route/v1/driving/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      code: 'Ok',
      routes: [{ distance: 12400, duration: 1080, geometry: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' }],
    }));
    return;
  }
  res.writeHead(404).end();
});

let api;
let apiUrl;
let tokens;
let routeId;

async function call(role, path, body) {
  const token = tokens[role];
  const res = await fetch(apiUrl + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  await db.connect();
  await db.query('CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, phone text, phone_confirmed_at timestamptz, email text, email_confirmed_at timestamptz)');
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, DATABASE_URL: database, MIGRATION_DATABASE_URL: database } });

  const [authPort, extPort] = await Promise.all([
    new Promise(r => authServer.listen(0, '127.0.0.1', () => r(authServer.address().port))),
    new Promise(r => mockExternal.listen(0, '127.0.0.1', () => r(mockExternal.address().port))),
  ]);
  const issuer = `http://127.0.0.1:${authPort}/auth/v1`;

  // Seed Supabase auth.users with confirmed emails for fresh Rider & Driver registration
  await db.query(
    `INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
     ($1, 'e2e.rider@yamu.taxi', now()),
     ($2, 'e2e.driver@yamu.taxi', now())`,
    [riderId, driverId],
  );
  // Seed MFA Admin staff account
  await db.query("INSERT INTO yamu.accounts (id, display_name, role) VALUES ($1, 'E2E Admin', 'dispatcher')", [adminId]);
  await db.query("INSERT INTO yamu.staff_access (account_id, scope) VALUES ($1, 'admin')", [adminId]);

  // Seed enabled map service area with auto_offer
  routeId = (await db.query(
    `INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled, auto_offer, map_enabled, pickup_lat, pickup_lon, base_lkr, km_lkr, radius_km)
     VALUES ('Badulla Town', 'Ella Railway Station', 180000, true, true, true, 6.9895, 81.0550, 300, 120, 30) RETURNING id`,
  )).rows[0].id;

  const sign = (sub, extra) => new SignJWT(extra)
    .setIssuer(issuer).setAudience('authenticated').setSubject(sub).setExpirationTime('10m')
    .setProtectedHeader({ alg: 'ES256', kid: 'e2e-prod' }).sign(privateKey);

  const recentOtp = [{ method: 'otp', timestamp: Math.floor(Date.now() / 1000) }];
  tokens = {
    rider: await sign(riderId, { aal: 'aal1', amr: recentOtp }),
    driver: await sign(driverId, { aal: 'aal1', amr: recentOtp }),
    admin: await sign(adminId, { aal: 'aal2' }),
  };

  const port = 36000 + Math.floor(Math.random() * 3000);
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
      PAYPAL_CLIENT_ID: 'pp_e2e_client',
      PAYPAL_CLIENT_SECRET: 'pp_e2e_secret',
      PAYPAL_API_BASE: `http://127.0.0.1:${extPort}`,
      FX_RATE_URL: `http://127.0.0.1:${extPort}/fx/usd`,
      OSRM_BASE_URL: `http://127.0.0.1:${extPort}`,
      NODE_ENV: 'test',
      GOOGLE_ROUTES_KEY: '',
      GOOGLE_GEOCODING_KEY: '',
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

test('Full 8-stage production journey: Signup -> Driver KYC -> Nearby ETA -> Loyalty Promo -> Booking -> Traffic ETA -> PIN -> PayPal + Tip + 3-Way Receipt', async () => {
  // 1. Rider & Driver Account Creation + Login Verification
  const riderReg = await call('rider', '/v1/account/register', { role: 'rider', name: 'Nimal Perera' });
  assert.equal(riderReg.status, 200);
  assert.equal(riderReg.body.role, 'rider');

  const driverReg = await call('driver', '/v1/account/register', { role: 'driver', name: 'Kamal Silva' });
  assert.equal(driverReg.status, 200);
  assert.equal(driverReg.body.role, 'driver');

  assert.equal((await call('rider', '/v1/me')).body.role, 'rider');
  assert.equal((await call('driver', '/v1/me')).body.role, 'driver');
  assert.equal((await call('rider', '/v1/account/profile')).body.name, 'Nimal Perera');
  assert.equal((await call('driver', '/v1/account/profile')).body.name, 'Kamal Silva');

  // 2. Driver KYC Registration Flow & Admin MFA Approval
  // Valid 300x300 JPEG base64 for real sharp document verification
  const docJpeg = (await sharp({ create: { width: 300, height: 300, channels: 3, background: { r: 15, g: 61, b: 62 } } }).jpeg().toBuffer()).toString('base64');
  assert.equal((await call('driver','/v1/drivers/me/photos',{profilePhoto:docJpeg,vehiclePhoto:docJpeg})).status,200);
  assert.equal((await call('driver','/v1/cards',{
    brand:'Mastercard',last4:'5555',expMonth:8,expYear:2040,holderName:'Test Driver',purpose:'commission_payout'
  })).status,200);
  const kycSubmit = await call('driver', '/v1/drivers/me/verification', {
    fullName: 'Kamal Silva',
    plate: 'WP CAB-4821',
    vehicle: 'Toyota Prius',
    colour: 'Pearl White',
    categoryCode: 'standard',
    licenceUntil: '2028-12-31',
    insuranceUntil: '2028-12-31',
    licence: docJpeg,
    registration: docJpeg,
    insurance: docJpeg,
  });
  assert.equal(kycSubmit.status, 200);
  assert.equal(kycSubmit.body.status, 'pending');

  const kycApprove = await call('admin', '/v1/admin/verifications', {
    revision: kycSubmit.body.revision,
    action: 'approved',
    reason: 'All Sri Lanka documents verified',
    checked: ['licence', 'registration', 'insurance'],
  });
  assert.equal(kycApprove.status, 200);
  assert.equal(kycApprove.body.status, 'approved');

  // 3. Driver Goes Online & Rider Checks Nearby Drivers + Pickup ETA
  const trackStart = await call('driver', '/v1/drivers/me/tracking', { action: 'start' });
  assert.equal(trackStart.status, 200);
  const lease = trackStart.body.lease;

  const gpsFix = await call('driver', '/v1/drivers/me/tracking', {
    action: 'fix',
    lease,
    point: { latitude: 6.9910, longitude: 81.0560, capturedAt: Date.now() },
  });
  assert.equal(gpsFix.status, 200);
  assert.equal(gpsFix.body.online, true);

  const nearby = await call('rider', '/v1/drivers/nearby?lat=6.9895&lng=81.0550');
  assert.equal(nearby.status, 200);
  assert.equal(nearby.body.drivers.length, 1);
  assert.ok(nearby.body.nearestEtaMinutes >= 2);
  assert.equal(nearby.body.drivers[0].name, undefined); // zero PII

  // 4. Loyalty Promo Campaign + Multi-Category Map Quote (via Free-Map OSRM Fallback)
  const promoCode = 'YAMU100';
  const createPromo = await call('admin', '/v1/admin/promotions', {
    code: promoCode,
    enabled: true,
    percent: 0,
    fixedMinor: 10000, // LKR 100.00 off
    expiresAt: '2028-01-01T00:00:00Z',
    maxUses: 100,
    perRider: 2,
    budgetMinor: 500000,
    firstRide: false,
    categoryCode: null,
    routeId: null,
  });
  assert.equal(createPromo.status, 200);

  const quotes = await call('rider', '/v1/map-quotes', {
    routeId,
    compare: true,
    pickup: { latitude: 6.9895, longitude: 81.0550 },
    dropoff: { latitude: 6.8756, longitude: 81.0472 },
    pickupLabel: 'Badulla Town',
    dropoffLabel: 'Ella Railway Station',
  });
  assert.equal(quotes.status, 201);
  const standardQuote = quotes.body.find(q => q.categoryCode === 'standard');
  assert.ok(standardQuote && standardQuote.meters === 12400);

  const promoApplied = await call('rider', '/v1/promotions/preview', { quoteId: standardQuote.id, code: promoCode });
  assert.equal(promoApplied.status, 200);
  assert.equal(promoApplied.body.discountMinor, 10000);

  // 5. Rider Books Ride with PayPal / Card Payment
  const payCfg = await call('rider', '/v1/payments/config');
  assert.equal(payCfg.body.provider, 'paypal');
  assert.equal(payCfg.body.cardEnabled, true);
  assert.equal(payCfg.body.fxSource, 'live');

  const booked = await call('rider', '/v1/trips', {
    quoteId: standardQuote.id,
    discountMinor: promoApplied.body.discountMinor,
    paymentMethod: 'card',
  });
  assert.equal(booked.status, 200);
  assert.equal(booked.body.status, 'requested');
  assert.equal(booked.body.paymentMethod, 'card');
  const tripId = booked.body.id;

  // 6. Driver Receives Offer, Accepts, Shares GPS & Confirms Traffic ETA
  const offers = await call('driver', '/v1/drivers/me/offers');
  assert.equal(offers.status, 200);
  assert.equal(offers.body.length, 1);

  const accepted = await call('driver', `/v1/offers/${offers.body[0].id}/accept`, {});
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.status, 'assigned');

  await call('driver', '/v1/drivers/me/tracking', {
    action: 'fix',
    lease,
    point: { latitude: 6.9905, longitude: 81.0555, capturedAt: Date.now() },
  });
  const eta = await call('driver', `/v1/trips/${tripId}/eta`);
  assert.equal(eta.status, 200);
  assert.ok(eta.body.eta && eta.body.eta.seconds === 1080);

  // 7. Arrival -> Rider Pickup PIN -> Start Ride -> Complete Ride
  assert.equal((await call('driver', `/v1/trips/${tripId}/arrive`, {})).body.status, 'arrived');
  const riderTrip = await call('rider', `/v1/trips/${tripId}`);
  assert.match(riderTrip.body.pickupPin, /^\d{4}$/);

  assert.equal((await call('driver', `/v1/trips/${tripId}/start`, { pin: riderTrip.body.pickupPin })).body.status, 'in_progress');
  const completed = await call('driver', `/v1/trips/${tripId}/complete`, {});
  assert.equal(completed.status, 200);
  assert.equal(completed.body.status, 'completed');

  // 8. Tip (+LKR 200), Rating, PayPal Checkout + Capture, and 3-Way Receipt Reconciliation
  const tipped = await call('rider', `/v1/trips/${tripId}/tip`, { tipMinor: 20000 });
  assert.equal(tipped.status, 200);
  assert.equal(tipped.body.tipMinor, 20000);

  const rated = await call('rider', '/v1/reviews', { tripId, stars: 5, comment: 'Smooth hill-country ride!' });
  assert.equal(rated.status, 200);

  // Edit the tip while the simulated provider prepares a checkout.
  let edit;
  duringCheckout=async()=>{edit=await call('rider',`/v1/trips/${tripId}/tip`,{tipMinor:30000});};
  const staleCheckout=await call('rider',`/v1/payments/trips/${tripId}/checkout`,{});
  duringCheckout=undefined;
  assert.equal(edit.status,200);
  assert.equal(staleCheckout.status,409);
  assert.equal((await db.query('SELECT 1 FROM yamu.trip_payments WHERE trip_id=$1',[tripId])).rowCount,0);
  assert.equal((await call('rider',`/v1/trips/${tripId}/tip`,{tipMinor:20000})).status,200);
  const checkout = await call('rider', `/v1/payments/trips/${tripId}/checkout`, {});
  assert.equal(checkout.status, 200);
  assert.equal(checkout.body.provider, 'paypal');
  assert.equal(checkout.body.settledCurrency, 'USD');

  const updateTip=tipMinor=>call('rider',`/v1/trips/${tripId}/tip`,{tipMinor});
  assert.equal((await updateTip(30000)).status,409);
  assert.equal((await updateTip(20000)).status,200);
  const captured = await fetch(`${apiUrl}/v1/payments/paypal/return?token=${checkout.body.sessionId}&tripId=${tripId}`, { redirect: 'manual' });
  assert.equal(captured.status, 302);
  assert.match(captured.headers.get('location') ?? '', /payment=success/);

  // 3-Way Reconciliation: Rider, Driver, and Admin see identical fare, discount, tip, and PAID status
  assert.equal((await updateTip(0)).status,409);
  const [rFinal, dFinal, aFinal] = await Promise.all([
    call('rider', `/v1/trips/${tripId}`),
    call('driver', `/v1/trips/${tripId}`),
    call('admin', `/v1/trips/${tripId}`),
  ]);
  for (const view of [rFinal.body, dFinal.body, aFinal.body]) {
    assert.equal(view.status, 'completed');
    assert.equal(view.fareMinor, booked.body.fareMinor);
    assert.equal(view.discountMinor, 10000);
    assert.equal(view.tipMinor, 20000);
    assert.equal(view.paymentMethod, 'card');
    assert.equal(view.paymentStatus, 'paid');
  }

  await call('driver', '/v1/drivers/me/tracking', { action: 'stop', lease });
});
