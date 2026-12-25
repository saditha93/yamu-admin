import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import pg from 'pg';

const database = process.env.TEST_DATABASE_URL;
assert.ok(database && new URL(database).hostname === '127.0.0.1' && new URL(database).pathname === '/yamu_test',
  'Set TEST_DATABASE_URL to a disposable yamu_test database on 127.0.0.1.');

const db = new pg.Client({ connectionString: database });
const webhookSecret = 'whsec_test_' + randomBytes(12).toString('hex');
const riderId = randomUUID();
const dispatcherId = randomUUID();
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'stripe-test', alg: 'ES256' };
const authServer = createServer((_req, res) =>
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })),
);

let checkoutCalls = 0;
let refundCalls = 0;
const mockStripe = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/v1/checkout/sessions') {
    checkoutCalls++;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: 'cs_test_' + checkoutCalls,
      url: 'https://checkout.stripe.com/c/pay/cs_test_' + checkoutCalls,
      payment_intent: 'pi_test_' + checkoutCalls,
    }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/refunds') {
    refundCalls++;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: 're_test_' + refundCalls,
      status: 'succeeded',
    }));
    return;
  }
  res.writeHead(404).end();
});

let api;
let apiUrl;
let riderToken;
let dispatcherToken;
let routeId;

function signStripe(payload) {
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', webhookSecret).update(`${ts}.${payload}`).digest('hex');
  return `t=${ts},v1=${sig}`;
}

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

  const [authPort, stripePort] = await Promise.all([
    new Promise(r => authServer.listen(0, '127.0.0.1', () => r(authServer.address().port))),
    new Promise(r => mockStripe.listen(0, '127.0.0.1', () => r(mockStripe.address().port))),
  ]);
  const issuer = `http://127.0.0.1:${authPort}/auth/v1`;
  await db.query("INSERT INTO yamu.accounts (id, display_name, role) VALUES ($1,'Stripe Rider','rider'),($2,'Stripe Admin','dispatcher')", [riderId, dispatcherId]);
  await db.query("INSERT INTO yamu.staff_access (account_id, scope) VALUES ($1, 'admin')", [dispatcherId]);
  routeId = (await db.query("INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled) VALUES ('Stripe Pickup', 'Stripe Dropoff', 125000, true) RETURNING id")).rows[0].id;

  riderToken = await new SignJWT({ aal: 'aal1' }).setIssuer(issuer).setAudience('authenticated').setSubject(riderId).setExpirationTime('10m').setProtectedHeader({ alg: 'ES256', kid: 'stripe-test' }).sign(privateKey);
  dispatcherToken = await new SignJWT({ aal: 'aal2' }).setIssuer(issuer).setAudience('authenticated').setSubject(dispatcherId).setExpirationTime('10m').setProtectedHeader({ alg: 'ES256', kid: 'stripe-test' }).sign(privateKey);

  const port = 34000 + Math.floor(Math.random() * 5000);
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
      STRIPE_SECRET_KEY: 'sk_test_mock_key',
      STRIPE_WEBHOOK_SECRET: webhookSecret,
      STRIPE_API_BASE: `http://127.0.0.1:${stripePort}`,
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
  mockStripe.close();
  await db.end();
});

test('Stripe checkout session, HMAC webhook settlement, and MFA admin refund work end-to-end', async () => {
  const cfg = await call(riderToken, '/v1/payments/config');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.body.cardEnabled, true);
  assert.equal(cfg.body.provider, 'stripe');

  const quote = await call(riderToken, '/v1/quotes', { routeId });
  assert.equal(quote.status, 201);

  const trip = await call(riderToken, '/v1/trips', { quoteId: quote.body.id, paymentMethod: 'card' });
  assert.equal(trip.status, 200);
  assert.equal(trip.body.paymentMethod, 'card');

  const session1 = await call(riderToken, `/v1/payments/trips/${trip.body.id}/checkout`, {});
  assert.equal(session1.status, 200);
  assert.equal(session1.body.status, 'pending');
  assert.match(session1.body.checkoutUrl, /^https:\/\/checkout\.stripe\.com/);

  // Idempotent reuse of existing pending session
  const session2 = await call(riderToken, `/v1/payments/trips/${trip.body.id}/checkout`, {});
  assert.equal(session2.body.sessionId, session1.body.sessionId);
  assert.equal(checkoutCalls, 1);

  // Invalid webhook signature is rejected
  const eventBody = JSON.stringify({
    type: 'checkout.session.completed',
    data: { object: { id: session1.body.sessionId, payment_intent: 'pi_test_1', metadata: { tripId: trip.body.id } } },
  });
  const badWebhook = await fetch(apiUrl + '/v1/webhooks/stripe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=123,v1=deadbeef' },
    body: eventBody,
  });
  assert.equal(badWebhook.status, 400);

  // Valid signed webhook settles payment
  const goodWebhook = await fetch(apiUrl + '/v1/webhooks/stripe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': signStripe(eventBody) },
    body: eventBody,
  });
  assert.equal(goodWebhook.status, 200);

  const settled = await call(riderToken, `/v1/trips/${trip.body.id}`);
  assert.equal(settled.body.paymentStatus, 'paid');

  // Rider cannot refund; MFA dispatcher can refund once idempotently
  assert.equal((await call(riderToken, `/v1/admin/payments/trips/${trip.body.id}/refund`, {})).status, 403);
  const refunded = await call(dispatcherToken, `/v1/admin/payments/trips/${trip.body.id}/refund`, {});
  assert.equal(refunded.status, 200);
  assert.equal(refunded.body.status, 'refunded');
  assert.equal(refundCalls, 1);

  const afterRefund = await call(riderToken, `/v1/trips/${trip.body.id}`);
  assert.equal(afterRefund.body.paymentStatus, 'refunded');
});
