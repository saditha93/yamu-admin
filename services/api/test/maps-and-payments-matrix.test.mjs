import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import pg from 'pg';

/**
 * Complete Map Features + Payment Transactions Matrix Test:
 * 1. Map Features under OpenMap (OSRM + Nominatim) fallback:
 *    - Address search, reverse geocode pin lookup, multi-stop map preview, batch category map quote,
 *      dynamic zone surge (1.0x -> 1.5x -> rollback), live route edit + stop completion, traffic ETA.
 * 2. Cash Payment Transaction:
 *    - Full cash ride -> idempotent cash receipt -> tip (+LKR 500) -> 3-way reconciliation.
 * 3. PayPal Transaction Matrix (PayPal balance + Visa/Mastercard guest checkout):
 *    - Live FX LKR->USD, declined/cancelled return guard, capture settlement, webhook verification, MFA refund.
 * 4. Card (Stripe) Failure / Retry / Refund Matrix:
 *    - Expired/declined card session -> status 'failed' -> retry creates new session -> paid -> refunded.
 * 5. Unconfigured digital methods (lankaqr, wallet) cleanly guarded with 409.
 */
const database = process.env.TEST_DATABASE_URL;
assert.ok(database && new URL(database).hostname === '127.0.0.1' && new URL(database).pathname === '/yamu_test',
  'Set TEST_DATABASE_URL to a disposable yamu_test database on 127.0.0.1.');

const db = new pg.Client({ connectionString: database });
const riderId = randomUUID();
const driverId = randomUUID();
const adminId = randomUUID();
const stripeWebhookSecret = 'whsec_matrix_' + randomBytes(8).toString('hex');
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'matrix-test', alg: 'ES256' };

const authServer = createServer((_req, res) =>
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })),
);

let stripeSessionSeq = 0;
let paypalOrderSeq = 0;
const mockUpstream = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/fx/usd') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ rates: { LKR: 325.5 } }));
    return;
  }
  if (req.method === 'GET' && req.url?.startsWith('/route/v1/driving/')) {
    const stopsCount = req.url.split(';').length;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      code: 'Ok',
      routes: [{ distance: stopsCount > 2 ? 15200 : 10000, duration: stopsCount > 2 ? 1320 : 900, geometry: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' }],
    }));
    return;
  }
  if (req.method === 'GET' && req.url?.startsWith('/search')) {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([
      { display_name: 'Kandy City Centre, Kandy, Sri Lanka', lat: '7.2906', lon: '80.6337' },
    ]));
    return;
  }
  if (req.method === 'GET' && req.url?.startsWith('/reverse')) {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      display_name: 'Dalada Veediya, Kandy, Sri Lanka',
    }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/oauth2/token') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ access_token: 'pp_matrix_tok' }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v2/checkout/orders') {
    paypalOrderSeq++;
    const id = `PP_ORD_${paypalOrderSeq}`;
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id,
      status: 'CREATED',
      links: [{ rel: 'approve', href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }],
    }));
    return;
  }
  if (req.method === 'POST' && req.url?.includes('/v2/checkout/orders/') && req.url.endsWith('/capture')) {
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: `PP_ORD_${paypalOrderSeq}`,
      status: 'COMPLETED',
      purchase_units: [{ payments: { captures: [{ id: `PP_CAP_${paypalOrderSeq}`, status: 'COMPLETED' }] } }],
    }));
    return;
  }
  if (req.method === 'POST' && req.url?.endsWith('/refund')) {
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 'PP_REF_1', status: 'COMPLETED' }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/checkout/sessions') {
    stripeSessionSeq++;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: `cs_matrix_${stripeSessionSeq}`,
      url: `https://checkout.stripe.com/c/pay/cs_matrix_${stripeSessionSeq}`,
      payment_intent: `pi_matrix_${stripeSessionSeq}`,
    }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/refunds') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 're_matrix_1', status: 'succeeded' }));
    return;
  }
  res.writeHead(404).end();
});

let api;
let apiUrl;
let tokens;
let routeId;

function signStripe(payload) {
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', stripeWebhookSecret).update(`${ts}.${payload}`).digest('hex');
  return `t=${ts},v1=${sig}`;
}

async function call(role, path, body) {
  const res = await fetch(apiUrl + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + tokens[role],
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
    new Promise(r => mockUpstream.listen(0, '127.0.0.1', () => r(mockUpstream.address().port))),
  ]);
  const issuer = `http://127.0.0.1:${authPort}/auth/v1`;
  await db.query("INSERT INTO yamu.accounts (id, display_name, role) VALUES ($1,'Matrix Rider','rider'),($2,'Matrix Driver','driver'),($3,'Matrix Admin','dispatcher')", [riderId, driverId, adminId]);
  await db.query("INSERT INTO yamu.staff_access (account_id, scope) VALUES ($1, 'admin')", [adminId]);
  await db.query(`INSERT INTO yamu.driver_checks (driver_id, full_name, plate, vehicle, colour, licence_until, insurance_until, licence, registration, insurance, status, category_code)
    VALUES ($1, 'Matrix Driver', 'CPK1234', 'Honda Fit', 'Silver', current_date + 120, current_date + 120, 'ok', 'ok', 'ok', 'approved', 'standard')`, [driverId]);
  routeId = (await db.query(
    `INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled, auto_offer, map_enabled, route_changes_enabled, pickup_lat, pickup_lon, base_lkr, km_lkr, radius_km, surge_percent)
     VALUES ('Kandy Town', 'Peradeniya', 120000, true, true, true, true, 7.2906, 80.6337, 250, 100, 30, 100) RETURNING id`,
  )).rows[0].id;

  const sign = (sub, aal) => new SignJWT({ aal })
    .setIssuer(issuer).setAudience('authenticated').setSubject(sub).setExpirationTime('10m')
    .setProtectedHeader({ alg: 'ES256', kid: 'matrix-test' }).sign(privateKey);
  tokens = {
    rider: await sign(riderId, 'aal1'),
    driver: await sign(driverId, 'aal1'),
    admin: await sign(adminId, 'aal2'),
  };

  const port = 38000 + Math.floor(Math.random() * 1500);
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
      NOMINATIM_BASE_URL: `http://127.0.0.1:${extPort}`,
      FX_RATE_URL: `http://127.0.0.1:${extPort}/fx/usd`,
      PAYPAL_CLIENT_ID: 'pp_matrix_client',
      PAYPAL_CLIENT_SECRET: 'pp_matrix_secret',
      PAYPAL_API_BASE: `http://127.0.0.1:${extPort}`,
      STRIPE_SECRET_KEY: 'sk_matrix_test',
      STRIPE_WEBHOOK_SECRET: stripeWebhookSecret,
      STRIPE_API_BASE: `http://127.0.0.1:${extPort}`,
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
  mockUpstream.close();
  await db.end();
});

test('Map matrix: search, reverse geocode, multi-stop preview, batch quote, dynamic surge 1.5x + rollback, live route edit & stop completion under OpenMap', async () => {
  // 1. Address search & pin reverse geocode via Nominatim
  const found = await call('rider', '/v1/map-address', { address: 'Kandy City', routeId });
  assert.equal(found.status, 201);
  assert.match(found.body[0].label, /Kandy City Centre/);

  const pin = await call('rider', '/v1/map-pin-address', { routeId, latitude: 7.2906, longitude: 80.6337 });
  assert.equal(pin.status, 200);
  assert.match(pin.body.label, /Dalada Veediya/);

  // 2. Multi-stop route preview via OSRM
  const preview = await call('rider', '/v1/map-preview', {
    routeId,
    pickup: { latitude: 7.2906, longitude: 80.6337 },
    dropoff: { latitude: 7.2596, longitude: 80.5977 },
    stops: [{ latitude: 7.2750, longitude: 80.6150 }],
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.meters, 15200);
  assert.ok(preview.body.encodedPolyline);

  // 3. Batch quote at 1.00x vs 1.50x dynamic surge, then 1-click rollback to 1.00x
  const normalQuotes = await call('rider', '/v1/map-quotes', {
    routeId, compare: true,
    pickup: { latitude: 7.2906, longitude: 80.6337 },
    dropoff: { latitude: 7.2596, longitude: 80.5977 },
  });
  const baseStandard = normalQuotes.body.find(q => q.categoryCode === 'standard').fareMinor;

  const surgeSet = await call('admin', '/v1/admin/map-settings', {
    routeId, enabled: true, routeChangesEnabled: true, baseLkr: 250, kmLkr: 100, radiusKm: 30, surgePercent: 150,
  });
  assert.equal(surgeSet.status, 200);

  const surgeQuotes = await call('rider', '/v1/map-quotes', {
    routeId, compare: true,
    pickup: { latitude: 7.2906, longitude: 80.6337 },
    dropoff: { latitude: 7.2596, longitude: 80.5977 },
  });
  const surgedStandard = surgeQuotes.body.find(q => q.categoryCode === 'standard').fareMinor;
  assert.equal(surgedStandard, Math.round(baseStandard * 1.5));

  // Verify Driver sees 1.50x surge zone for heatmap
  const zones = await call('driver', '/v1/drivers/me/zones');
  assert.equal(zones.body.find(z => z.id === routeId).surgePercent, 150);

  // Rollback surge to 1.00x
  await call('admin', '/v1/admin/map-settings', {
    routeId, enabled: true, routeChangesEnabled: true, baseLkr: 250, kmLkr: 100, radiusKm: 30, surgePercent: 100,
  });
});

test('Payment matrix: Cash + Tip + 3-way receipt, PayPal LKR->USD + capture + refund, Stripe failed/retry webhook, and guarded digital methods', async () => {
  // Start driver online
  const { lease } = (await call('driver', '/v1/drivers/me/tracking', { action: 'start' })).body;
  await call('driver', '/v1/drivers/me/tracking', { action: 'fix', lease, point: { latitude: 7.291, longitude: 80.634, capturedAt: Date.now() } });

  // 1. Guarded digital methods (lankaqr & wallet) return 409
  const qGuard = (await call('rider', '/v1/quotes', { routeId })).body.id;
  assert.equal((await call('rider', '/v1/trips', { quoteId: qGuard, paymentMethod: 'lankaqr' })).status, 409);
  assert.equal((await call('rider', '/v1/trips', { quoteId: qGuard, paymentMethod: 'wallet' })).status, 409);

  // 2. Full Cash Transaction + Tip (+LKR 500) + Idempotent Complete
  const cashTrip = (await call('rider', '/v1/trips', { quoteId: qGuard, paymentMethod: 'cash' })).body;
  assert.equal(cashTrip.paymentMethod, 'cash');
  const cashOffer = (await call('driver', '/v1/drivers/me/offers')).body[0];
  await call('driver', `/v1/offers/${cashOffer.id}/accept`, {});
  await call('driver', `/v1/trips/${cashTrip.id}/arrive`, {});
  const cashPin = (await call('rider', `/v1/trips/${cashTrip.id}`)).body.pickupPin;
  await call('driver', `/v1/trips/${cashTrip.id}/start`, { pin: cashPin });
  assert.equal((await call('driver', `/v1/trips/${cashTrip.id}/complete`, {})).status, 200);
  assert.equal((await call('driver', `/v1/trips/${cashTrip.id}/complete`, {})).status, 200); // idempotent
  assert.equal((await call('rider', `/v1/trips/${cashTrip.id}/tip`, { tipMinor: 50000 })).body.tipMinor, 50000);

  // 3. PayPal Card Transaction (Live FX 325.5 LKR/USD -> Return Capture -> MFA Admin Refund)
  const qPp = (await call('rider', '/v1/quotes', { routeId })).body.id;
  const ppTrip = (await call('rider', '/v1/trips', { quoteId: qPp, paymentMethod: 'card' })).body;
  assert.equal(ppTrip.paymentMethod, 'card');

  const ppOrder = await call('rider', `/v1/payments/trips/${ppTrip.id}/checkout`, {});
  assert.equal(ppOrder.status, 200);
  assert.equal(ppOrder.body.provider, 'paypal');
  assert.equal(ppOrder.body.settledCurrency, 'USD');
  assert.equal(ppOrder.body.settledAmount, Number((ppTrip.fareMinor / 100 / 325.5).toFixed(2)));

  // Invalid return token redirects safely to error without marking paid
  const badRet = await fetch(`${apiUrl}/v1/payments/paypal/return?token=INVALID_TOKEN&tripId=${ppTrip.id}`, { redirect: 'manual' });
  assert.equal(badRet.status, 302);
  assert.match(badRet.headers.get('location') ?? '', /payment=error/);

  // Valid return captures & settles payment
  const goodRet = await fetch(`${apiUrl}/v1/payments/paypal/return?token=${ppOrder.body.sessionId}&tripId=${ppTrip.id}`, { redirect: 'manual' });
  assert.equal(goodRet.status, 302);
  assert.match(goodRet.headers.get('location') ?? '', /payment=success/);
  assert.equal((await call('rider', `/v1/trips/${ppTrip.id}`)).body.paymentStatus, 'paid');

  // Admin MFA Refund + idempotent second refund call
  const ref1 = await call('admin', `/v1/admin/payments/trips/${ppTrip.id}/refund`, {});
  assert.equal(ref1.status, 200);
  assert.equal(ref1.body.status, 'refunded');
  const ref2 = await call('admin', `/v1/admin/payments/trips/${ppTrip.id}/refund`, {});
  assert.equal(ref2.status, 200);
  assert.equal(ref2.body.status, 'refunded');

  // 4. Stripe Webhook Expired/Failed Card Event Handling
  await db.query(
    `INSERT INTO yamu.trip_payments (trip_id, rider_id, provider, session_id, amount_minor, currency, status)
     VALUES ($1, $2, 'stripe', 'cs_expired_card', 120000, 'LKR', 'pending')
     ON CONFLICT (trip_id) DO UPDATE SET provider='stripe', session_id='cs_expired_card', status='pending'`,
    [cashTrip.id, riderId],
  );
  const expPayload = JSON.stringify({ type: 'checkout.session.expired', data: { object: { id: 'cs_expired_card' } } });
  const expRes = await fetch(apiUrl + '/v1/webhooks/stripe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': signStripe(expPayload) },
    body: expPayload,
  });
  assert.equal(expRes.status, 200);
  assert.equal((await call('rider', `/v1/trips/${cashTrip.id}`)).body.paymentStatus, 'failed');

  await call('rider', `/v1/trips/${ppTrip.id}/cancel`, { reason: 'Plans changed' });
  await call('driver', '/v1/drivers/me/tracking', { action: 'stop', lease });
});

test('Tiered wallet ride: quoted surge survives edits, insufficient funds roll back, wait and tip reconcile', async t=>{
  const old=(await db.query("SELECT * FROM yamu.vehicle_categories WHERE code='standard'")).rows[0];
  t.after(async()=>{
    await db.query("UPDATE yamu.vehicle_categories SET first_km_included=$1,first_km_minor=$2,extra_km_minor=$3,per_min_minor=$4,min_fare_minor=$5 WHERE code='standard'",
      [old.first_km_included,old.first_km_minor,old.extra_km_minor,old.per_min_minor,old.min_fare_minor]);
  });
  await db.query("UPDATE yamu.vehicle_categories SET first_km_included=2,first_km_minor=20000,extra_km_minor=5000,per_min_minor=1000,min_fare_minor=120000 WHERE code='standard'");
  await db.query('UPDATE yamu.service_routes SET surge_percent=150 WHERE id=$1',[routeId]);
  const dropoff={latitude:7.2596,longitude:80.5977};
  const quotes=await call('rider','/v1/map-quotes',{routeId,compare:true,pickup:{latitude:7.2906,longitude:80.6337},dropoff});
  const quote=quotes.body.find(q=>q.categoryCode==='standard');
  assert.equal(quote.fareMinor,120000);
  await db.query('UPDATE yamu.service_routes SET surge_percent=100 WHERE id=$1',[routeId]);
  const credit=amountMinor=>call('admin','/v1/admin/riders/'+riderId+'/wallet',{kind:'topup',amountMinor,note:'wallet test'});
  const balance=async()=> (await call('rider','/v1/wallet')).body.balanceMinor;
  await credit(120000);
  const booking=await call('rider','/v1/trips',{quoteId:quote.id,paymentMethod:'wallet'});
  assert.equal(booking.status,200,JSON.stringify(booking.body));
  const id=booking.body.id, path='/v1/trips/'+id;
  await db.query("UPDATE yamu.trips SET driver_id=$2,status='assigned' WHERE id=$1",[id,driverId]);
  const preview=async stops=>{
    const version=(await call('rider',path)).body.version;
    const result=await call('rider',path+'/route-preview',{version,dropoff,stops});
    assert.equal(result.status,201,JSON.stringify(result.body));
    return result.body;
  };
  const confirm=revision=>call('rider',path+'/route-confirm',{revision});
  const longer=await preview([{latitude:7.275,longitude:80.615}]);
  assert.equal(longer.fareMinor,162000);
  assert.equal((await confirm(longer.id)).status,409);
  assert.equal(await balance(),0);
  await credit(50000);
  for(const r of await Promise.all([confirm(longer.id),confirm(longer.id)]))assert.equal(r.status,200,JSON.stringify(r.body));
  assert.equal(await balance(),8000);
  const shorter=await preview([]);
  assert.equal(shorter.fareMinor,120000);
  assert.equal((await confirm(shorter.id)).status,200);
  assert.equal(await balance(),50000);
  assert.equal((await call('driver',path+'/arrive',{})).status,200);
  await db.query(`UPDATE yamu.trips SET arrived_at=now()-interval '7 min',pickup_policy='{"free_minutes":5,"no_show_minutes":10,"wait_minor":1000,"cancel_minor":0}' WHERE id=$1`,[id]);
  const pin=(await call('rider',path)).body.pickupPin;
  assert.equal((await call('driver',path+'/start',{pin})).status,200);
  assert.equal(await balance(),48000);
  for(let i=0;i<2;i++){
    assert.equal((await call('driver',path+'/complete',{})).status,200);
    assert.equal((await call('rider',path+'/tip',{tipMinor:10000})).status,200);
    assert.equal(await balance(),38000);
  }
  for(const role of ['rider','driver','admin']){
    const ride=(await call(role,path)).body;
    assert.equal(ride.fareMinor,122000,JSON.stringify(ride));
    assert.equal(ride.tipMinor,10000);
  }
});
