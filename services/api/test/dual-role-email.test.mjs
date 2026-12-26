import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import pg from 'pg';

const dbUrl = process.env.TEST_DATABASE_URL;
if (!dbUrl) throw new Error('Set TEST_DATABASE_URL.');

let db;
let authServer;
let apiProc;
let apiPort;
let privateKey;
const userId = randomUUID();
const email = `dual-${userId.slice(0, 8)}@example.test`;

async function signToken(sub, amr = [{ method: 'otp', timestamp: Math.floor(Date.now() / 1000) }]) {
  const { port } = authServer.address();
  return new SignJWT({ aal: 'aal1', amr })
    .setIssuer(`http://127.0.0.1:${port}/auth/v1`)
    .setAudience('authenticated')
    .setSubject(sub)
    .setExpirationTime('15m')
    .setProtectedHeader({ alg: 'ES256', kid: 'dual-test' })
    .sign(privateKey);
}

async function req(token, path, { method, body, role } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  if (role) headers['x-yamu-role'] = role;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`http://127.0.0.1:${apiPort}${path}`, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json ?? text };
}

before(async () => {
  db = new pg.Client({ connectionString: dbUrl });
  await db.connect();
  await db.query('CREATE SCHEMA IF NOT EXISTS auth');
  await db.query(`CREATE TABLE IF NOT EXISTS auth.users (
    id uuid PRIMARY KEY,
    email text,
    email_confirmed_at timestamptz,
    phone text,
    phone_confirmed_at timestamptz
  )`);

  execFileSync('node', ['scripts/migrate.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: 'pipe',
  });

  const keys = await generateKeyPair('ES256');
  privateKey = keys.privateKey;
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'dual-test', use: 'sig', alg: 'ES256' };
  authServer = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise(resolve => authServer.listen(0, '127.0.0.1', resolve));
  const { port: authPort } = authServer.address();

  apiPort = 4300 + Math.floor(Math.random() * 500);
  apiProc = spawn('node', ['dist/main.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      APP_ENV: 'local',
      PORT: String(apiPort),
      DATABASE_URL: dbUrl,
      SUPABASE_URL: `http://127.0.0.1:${authPort}`,
      PICKUP_PIN_SECRET: '0'.repeat(64),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  apiProc.stderr.on('data', d => { stderr += d.toString(); });

  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${apiPort}/health`);
      if (r.ok) { ready = true; break; }
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  if (!ready) throw new Error(`API did not become ready. stderr=${stderr}`);
});

after(async () => {
  apiProc?.kill('SIGTERM');
  authServer?.close();
  await db?.end();
});

test('same email can register and actively use BOTH Rider and Driver apps without role escalation', async () => {
  await db.query(
    'INSERT INTO auth.users(id, email, email_confirmed_at) VALUES($1, $2, now())',
    [userId, email],
  );
  const token = await signToken(userId);

  // 1. Register as Rider first
  const r1 = await req(token, '/v1/account/register', { role: 'rider', body: { role: 'rider', name: 'Saditha User' } });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.role, 'rider');

  const meRider = await req(token, '/v1/me', { role: 'rider' });
  assert.equal(meRider.status, 200);
  assert.equal(meRider.body.role, 'rider');
  assert.deepEqual(meRider.body.roles, ['rider']);

  // Before registering as Driver, requesting driver context still returns rider (not driver)
  const meDriverBefore = await req(token, '/v1/me', { role: 'driver' });
  assert.equal(meDriverBefore.status, 200);
  assert.equal(meDriverBefore.body.role, 'rider');

  // 2. Register the EXACT SAME email/user as Driver
  const r2 = await req(token, '/v1/account/register', { role: 'driver', body: { role: 'driver', name: 'Saditha User' } });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.role, 'driver');

  // 3. Now /v1/me returns 'driver' for Driver app and 'rider' for Rider app!
  const meDriverAfter = await req(token, '/v1/me', { role: 'driver' });
  assert.equal(meDriverAfter.status, 200);
  assert.equal(meDriverAfter.body.role, 'driver');
  assert.deepEqual(meDriverAfter.body.roles.sort(), ['driver', 'rider']);

  const meRiderAfter = await req(token, '/v1/me', { role: 'rider' });
  assert.equal(meRiderAfter.status, 200);
  assert.equal(meRiderAfter.body.role, 'rider');

  // 4. Can access Rider-only AND Driver-only endpoints with the same token!
  const routes = await req(token, '/v1/routes', { role: 'rider' });
  assert.equal(routes.status, 200);

  const driverPrefs = await req(token, '/v1/drivers/me/preferences', { role: 'driver' });
  assert.equal(driverPrefs.status, 200);

  // 5. Security check: cannot escalate to dispatcher via x-yamu-role header
  const meDispatcher = await req(token, '/v1/me', { role: 'dispatcher' });
  assert.equal(meDispatcher.status, 200);
  assert.notEqual(meDispatcher.body.role, 'dispatcher');

  const adminTrips = await req(token, '/v1/admin/trips', { role: 'dispatcher' });
  assert.equal(adminTrips.status, 403);
});
