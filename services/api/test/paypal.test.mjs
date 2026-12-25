import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import pg from 'pg';

const database = process.env.TEST_DATABASE_URL;
assert.ok(database && new URL(database).hostname === '127.0.0.1' && new URL(database).pathname === '/yamu_test',
  'Set TEST_DATABASE_URL to a disposable yamu_test database on 127.0.0.1.');

const db = new pg.Client({ connectionString: database });
const riderId = randomUUID();
const dispatcherId = randomUUID();
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'paypal-test', alg: 'ES256' };
const authServer = createServer((_req, res) =>
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })),
);

let orderCalls = 0;
let captureCalls = 0;
let refundCalls = 0;
const mockPayPal = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/fx/usd') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ rates: { LKR: 300 } }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/oauth2/token') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ access_token: 'pp_test_token' }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v2/checkout/orders') {
    orderCalls++;
    const orderId = 'ORDER_TEST_' + orderCalls;
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: orderId,
      status: 'CREATED',
      links: [{ rel: 'approve', href: `https://www.sandbox.paypal.com/checkoutnow?token=${orderId}` }],
    }));
    return;
  }
  if (req.method === 'POST' && req.url?.endsWith('/capture')) {
    captureCalls++;
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: 'ORDER_TEST_1',
      status: 'COMPLETED',
      purchase_units: [{ payments: { captures: [{ id: 'CAP_TEST_' + captureCalls, status: 'COMPLETED' }] } }],
    }));
    return;
  }
  if (req.method === 'POST' && req.url?.endsWith('/refund')) {
    refundCalls++;
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: 'REFUND_TEST_' + refundCalls,
      status: 'COMPLETED',
    }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/notifications/verify-webhook-signature') {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(raw);
      const valid = parsed.transmission_sig === 'valid-sig';
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        verification_status: valid ? 'SUCCESS' : 'FAILURE',
      }));
    });
    return;
  }
  res.writeHead(404).end();
});

let api;
let apiUrl;
let riderToken;
let dispatcherToken;
let routeId;

async function call(token, path, body) {
  const res = await fetch(apiUrl + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  await db.connect();
  await db.query('CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, phone text, phone_confirmed_at timestamptz, email text, email_confirmed_at timestamptz)');
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, DATABASE_URL: database, MIGRATION_DATABASE_URL: database } });

  const [authPort, ppPort] = await Promise.all([
    new Promise(r => authServer.listen(0, '127.0.0.1', () => r(authServer.address().port))),
    new Promise(r => mockPayPal.listen(0, '127.0.0.1', () => r(mockPayPal.address().port))),
  ]);
  const issuer = `http://127.0.0.1:${authPort}/auth/v1`;
  await db.query("INSERT INTO yamu.accounts (id, display_name, role) VALUES ($1,'PayPal Rider','rider'),($2,'PayPal Admin','dispatcher')", [riderId, dispatcherId]);
  await db.query("INSERT INTO yamu.staff_access (account_id, scope) VALUES ($1, 'admin')", [dispatcherId]);
  routeId = (await db.query("INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled) VALUES ('PayPal Pickup', 'PayPal Dropoff', 150000, true) RETURNING id")).rows[0].id;

  riderToken = await new SignJWT({ aal: 'aal1' }).setIssuer(issuer).setAudience('authenticated').setSubject(riderId).setExpirationTime('10m').setProtectedHeader({ alg: 'ES256', kid: 'paypal-test' }).sign(privateKey);
  dispatcherToken = await new SignJWT({ aal: 'aal2' }).setIssuer(issuer).setAudience('authenticated').setSubject(dispatcherId).setExpirationTime('10m').setProtectedHeader({ alg: 'ES256', kid: 'paypal-test' }).sign(privateKey);

  const port = 35000 + Math.floor(Math.random() * 4000);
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
      PAYPAL_CLIENT_ID: 'pp_client_test',
      PAYPAL_CLIENT_SECRET: 'pp_secret_test',
      PAYPAL_WEBHOOK_ID: 'WH_TEST_1',
      FX_RATE_URL: `http://127.0.0.1:${ppPort}/fx/usd`,
      PAYPAL_API_BASE: `http://127.0.0.1:${ppPort}`,
      STRIPE_SECRET_KEY: '',
    },
    stdio: 'pipe',
  });
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(apiUrl + '/health');
      if (r.ok) break;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
});

after(async () => {
  api?.kill('SIGTERM');
  authServer.close();
  mockPayPal.close();
  await db.end();
});

test('PayPal Orders v2 checkout, LKR->USD conversion, return capture, webhook check, and MFA refund work end-to-end', async () => {
  const cfg = await call(riderToken, '/v1/payments/config');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.body.provider, 'paypal');
  assert.equal(cfg.body.cardEnabled, true);
  assert.equal(cfg.body.settlementCurrency, 'USD');
  assert.equal(cfg.body.fxSource, 'live');
  assert.equal(cfg.body.lkrPerUsd, 300);

  const quote = await call(riderToken, '/v1/quotes', { routeId });
  assert.equal(quote.status, 201);

  const trip = await call(riderToken, '/v1/trips', { quoteId: quote.body.id, paymentMethod: 'card' });
  assert.equal(trip.status, 200);
  assert.equal(trip.body.paymentMethod, 'card');

  // Create PayPal Order (LKR 1,500 -> USD 5.00)
  const order1 = await call(riderToken, `/v1/payments/trips/${trip.body.id}/checkout`, {});
  assert.equal(order1.status, 200);
  assert.equal(order1.body.provider, 'paypal');
  assert.equal(order1.body.settledCurrency, 'USD');
  assert.equal(order1.body.settledAmount, 5);
  assert.match(order1.body.checkoutUrl, /sandbox\.paypal\.com/);

  // Idempotent reuse
  const order2 = await call(riderToken, `/v1/payments/trips/${trip.body.id}/checkout`, {});
  assert.equal(order2.body.sessionId, order1.body.sessionId);
  assert.equal(orderCalls, 1);

  // Return callback captures order and redirects to success
  const ret = await fetch(`${apiUrl}/v1/payments/paypal/return?token=${order1.body.sessionId}&tripId=${trip.body.id}`, { redirect: 'manual' });
  assert.equal(ret.status, 302);
  assert.match(ret.headers.get('location') ?? '', /payment=success/);
  assert.equal(captureCalls, 1);

  const settled = await call(riderToken, `/v1/trips/${trip.body.id}`);
  assert.equal(settled.body.paymentStatus, 'paid');

  // Invalid PayPal webhook rejected
  const badHook = await fetch(apiUrl + '/v1/webhooks/paypal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'paypal-transmission-sig': 'bad-sig' },
    body: JSON.stringify({ event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'CAP_TEST_1' } }),
  });
  assert.equal(badHook.status, 400);

  // MFA Dispatcher refund works once
  assert.equal((await call(riderToken, `/v1/admin/payments/trips/${trip.body.id}/refund`, {})).status, 403);
  const refunded = await call(dispatcherToken, `/v1/admin/payments/trips/${trip.body.id}/refund`, {});
  assert.equal(refunded.status, 200);
  assert.equal(refunded.body.status, 'refunded');
  assert.equal(refundCalls, 1);

  const afterRefund = await call(riderToken, `/v1/trips/${trip.body.id}`);
  assert.equal(afterRefund.body.paymentStatus, 'refunded');
});
