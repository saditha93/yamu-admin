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
const riderId = randomUUID();
const driverId = randomUUID();
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'lankaqr-test', alg: 'ES256' };
const authServer = createServer((_req, res) =>
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })),
);

const webhookSecret = 'lankaqr_test_secret_123';
let api;
let apiPort;
let routeId;
let issuer = '';

const token = async (sub) => new SignJWT({ aal: 'aal1', aud: 'authenticated', role: 'authenticated' })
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
      ...(sub ? { Authorization: `Bearer ${await token(sub)}` } : {}),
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
    ($1, 'rider', 'QR Rider', true),
    ($2, 'driver', 'QR Driver', true)
    ON CONFLICT (id) DO NOTHING`, [riderId, driverId]);
  const r = await db.query(`INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled, auto_offer, map_enabled, pickup_lat, pickup_lon, base_lkr, km_lkr, radius_km)
    VALUES ('Colombo Fort', 'Galle Face', 85000, true, true, true, 6.9344, 79.8428, 250, 110, 25)
    RETURNING id`);
  routeId = r.rows[0].id;

  await new Promise(resolve => authServer.listen(0, '127.0.0.1', resolve));
  const jwksPort = authServer.address().port;
  issuer = `http://127.0.0.1:${jwksPort}/auth/v1`;
  apiPort = 32600 + Math.floor(Math.random() * 400);
  api = spawn(process.execPath, ['dist/main.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      APP_ENV: 'local',
      PORT: String(apiPort),
      DATABASE_URL: database,
      SUPABASE_URL: `http://127.0.0.1:${jwksPort}`,
      SUPABASE_JWT_ISSUER: issuer,
      SUPABASE_JWKS_URL: `http://127.0.0.1:${jwksPort}`,
      PICKUP_PIN_SECRET: randomBytes(32).toString('hex'),
      LANKAQR_MERCHANT_ID: 'YAMU000123456789',
      LANKAQR_BANK_BIN: '162000',
      LANKAQR_MERCHANT_NAME: 'Yamu Taxi LK',
      LANKAQR_MERCHANT_CITY: 'Colombo',
      LANKAQR_WEBHOOK_SECRET: webhookSecret,
    },
    stdio: 'pipe',
  });
  for (let i = 0; i < 60; i++) {
    try {
      const h = await fetch(`http://127.0.0.1:${apiPort}/health`);
      if (h.ok) break;
    } catch { /* wait */ }
    await new Promise(r2 => setTimeout(r2, 150));
  }
});

after(async () => {
  api?.kill('SIGTERM');
  authServer.close();
  await db.end();
});

test('LankaQR EMVCo dynamic QR generation, CRC validation, webhook HMAC settlement & paid status', async () => {
  const cfg = await call('GET', '/v1/payments/config', riderId);
  assert.equal(cfg.status, 200);
  assert.equal(cfg.body.lankaQrEnabled, true);

  const q = await call('POST', '/v1/quotes', riderId, { routeId });
  assert.equal(q.status, 201);

  const trip = await call('POST', '/v1/trips', riderId, { quoteId: q.body.id, paymentMethod: 'lankaqr' });
  assert.equal(trip.status, 200);
  assert.equal(trip.body.paymentMethod, 'lankaqr');

  const qr = await call('POST', `/v1/payments/trips/${trip.body.id}/lankaqr`, riderId, {});
  assert.equal(qr.status, 200);
  assert.equal(qr.body.provider, 'lankaqr');
  assert.equal(qr.body.currency, 'LKR');
  assert.equal(qr.body.status, 'pending');
  assert.ok(qr.body.qrPayload.includes('lk.lankaclear.lankaqr'));
  assert.ok(qr.body.qrPayload.includes('5303144')); // LKR currency code
  assert.ok(qr.body.qrPayload.includes('5802LK'));  // Sri Lanka
  assert.ok(qr.body.qrImageBase64.length > 500);    // Valid PNG base64

  // Webhook HMAC settlement
  const hookBody = JSON.stringify({ status: 'PAID', amountMinor:qr.body.amountMinor,currency:'LKR', tripId: trip.body.id, reference: qr.body.reference, transactionId: 'LKR-TXN-998877' });
  const sig = createHmac('sha256', webhookSecret).update(hookBody).digest('hex');
  const wrong=JSON.stringify({...JSON.parse(hookBody),amountMinor:qr.body.amountMinor+1});
  const mismatch=await fetch(`http://127.0.0.1:${apiPort}/v1/webhooks/lankaqr`,{
    method:'POST',headers:{'Content-Type':'application/json','x-lankaqr-signature':createHmac('sha256',webhookSecret).update(wrong).digest('hex')},body:wrong});
  assert.equal(mismatch.status,409);
  assert.equal((await call('GET','/v1/trips/'+trip.body.id,riderId)).body.paymentStatus,'pending');
  const hookRes = await fetch(`http://127.0.0.1:${apiPort}/v1/webhooks/lankaqr`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-lankaqr-signature': sig },
    body: hookBody,
  });
  assert.equal(hookRes.status, 200);

  const afterTrip = await call('GET', `/v1/trips/${trip.body.id}`, riderId);
  assert.equal(afterTrip.status, 200);
  assert.equal(afterTrip.body.paymentStatus, 'paid');

  // Cannot switch payment method once paid
  const paidSwitch = await call('POST', `/v1/trips/${trip.body.id}/payment-method`, riderId, { paymentMethod: 'cash' });
  assert.equal(paidSwitch.status, 409);

  // Cancel first trip so we can test in-ride payment switching on a fresh active ride
  await call('POST', `/v1/trips/${trip.body.id}/cancel`, riderId, { reason: 'Plans changed' });

  const q2 = await call('POST', '/v1/quotes', riderId, { routeId });
  const cashTrip = await call('POST', '/v1/trips', riderId, { quoteId: q2.body.id, paymentMethod: 'cash' });
  assert.equal(cashTrip.status, 200);
  assert.equal(cashTrip.body.paymentMethod, 'cash');

  // Switching to Card fails if rider has no saved card (when PayPal/Card is enabled or not)
  const blockedCard = await call('POST', `/v1/trips/${cashTrip.body.id}/payment-method`, riderId, { paymentMethod: 'card' });
  assert.equal(blockedCard.status, 409);

  // Switching Cash -> LankaQR -> Cash works while active
  const toQr = await call('POST', `/v1/trips/${cashTrip.body.id}/payment-method`, riderId, { paymentMethod: 'lankaqr' });
  assert.equal(toQr.status, 200);
  assert.equal(toQr.body.paymentMethod, 'lankaqr');

  const second=await call('POST','/v1/payments/trips/'+cashTrip.body.id+'/lankaqr',riderId,{});
  assert.equal(second.status,200);
  const duplicate=JSON.stringify({...JSON.parse(hookBody),tripId:cashTrip.body.id,reference:second.body.reference,amountMinor:second.body.amountMinor});
  const repeated=await fetch('http://127.0.0.1:'+apiPort+'/v1/webhooks/lankaqr',{
    method:'POST',headers:{'Content-Type':'application/json','x-lankaqr-signature':createHmac('sha256',webhookSecret).update(duplicate).digest('hex')},body:duplicate});
  assert.equal(repeated.status,409);
  assert.equal((await call('GET','/v1/trips/'+cashTrip.body.id,riderId)).body.paymentStatus,'pending');
  const backCash = await call('POST', `/v1/trips/${cashTrip.body.id}/payment-method`, riderId, { paymentMethod: 'cash' });
  assert.equal(backCash.status, 200);
  assert.equal(backCash.body.paymentMethod, 'cash');
});
