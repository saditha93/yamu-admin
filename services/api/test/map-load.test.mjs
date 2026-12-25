import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import pg from 'pg';

/**
 * Simultaneous Multi-Map Load & Google -> OpenMap (OSRM / Nominatim) Failover Test:
 * - Fires 20 simultaneous distinct map-quote requests across 4 concurrent riders (past Google's 10/day local cap)
 * - Fires 15 simultaneous address search requests (past Google's 10/day local geocoding cap)
 * - Verifies 100% HTTP 200/201 success, zero quota overruns, and seamless failover to OSRM & Nominatim.
 */
const database = process.env.TEST_DATABASE_URL;
assert.ok(database && new URL(database).hostname === '127.0.0.1' && new URL(database).pathname === '/yamu_test',
  'Set TEST_DATABASE_URL to a disposable yamu_test database on 127.0.0.1.');

const db = new pg.Client({ connectionString: database });
const riderIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'map-load', alg: 'ES256' };
const authServer = createServer((_req, res) =>
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })),
);

let osrmCalls = 0;
let nominatimCalls = 0;
const mockOpenMap = createServer((req, res) => {
  if (req.method === 'GET' && req.url?.startsWith('/route/v1/driving/')) {
    osrmCalls++;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      code: 'Ok',
      routes: [{ distance: 9800, duration: 840, geometry: '_p~iF~ps|U_ulLnnqC' }],
    }));
    return;
  }
  if (req.method === 'GET' && req.url?.startsWith('/search')) {
    nominatimCalls++;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([
      { display_name: 'Ella Town, Badulla, Sri Lanka', lat: '6.8667', lon: '81.0466' },
    ]));
    return;
  }
  res.writeHead(404).end();
});

let api;
let apiUrl;
let tokens;
let routeId;

before(async () => {
  await db.connect();
  await db.query('CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, phone text, phone_confirmed_at timestamptz, email text, email_confirmed_at timestamptz)');
  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, DATABASE_URL: database, MIGRATION_DATABASE_URL: database } });
  await db.query('DELETE FROM yamu.google_maps_usage');

  const [authPort, osmPort] = await Promise.all([
    new Promise(r => authServer.listen(0, '127.0.0.1', () => r(authServer.address().port))),
    new Promise(r => mockOpenMap.listen(0, '127.0.0.1', () => r(mockOpenMap.address().port))),
  ]);
  const issuer = `http://127.0.0.1:${authPort}/auth/v1`;
  tokens = [];
  for (let i = 0; i < riderIds.length; i++) {
    await db.query("INSERT INTO yamu.accounts (id, display_name, role) VALUES ($1, $2, 'rider')", [riderIds[i], 'Load Rider ' + (i + 1)]);
    tokens.push(await new SignJWT({ aal: 'aal1' })
      .setIssuer(issuer).setAudience('authenticated').setSubject(riderIds[i]).setExpirationTime('10m')
      .setProtectedHeader({ alg: 'ES256', kid: 'map-load' }).sign(privateKey));
  }
  routeId = (await db.query(
    `INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled, auto_offer, map_enabled, pickup_lat, pickup_lon, base_lkr, km_lkr, radius_km)
     VALUES ('Colombo Fort', 'Galle Face', 90000, true, true, true, 6.9344, 79.8428, 250, 110, 30) RETURNING id`,
  )).rows[0].id;

  const port = 37000 + Math.floor(Math.random() * 2000);
  apiUrl = `http://127.0.0.1:${port}`;
  api = spawn(process.execPath, ['--import', './test/maps-fixture.mjs', 'dist/main.js'], {
    env: {
      ...process.env,
      APP_ENV: 'local', // 10/day Google Maps cap
      PORT: String(port),
      DATABASE_URL: database,
      SUPABASE_URL: `http://127.0.0.1:${authPort}`,
      SUPABASE_JWKS_URL: `http://127.0.0.1:${authPort}/jwks`,
      PICKUP_PIN_SECRET: randomBytes(32).toString('hex'),
      GOOGLE_ROUTES_KEY: 'fixture',
      GOOGLE_GEOCODING_KEY: 'fixture',
      FREE_MAPS_FALLBACK: '1',
      OSRM_BASE_URL: `http://127.0.0.1:${osmPort}`,
      NOMINATIM_BASE_URL: `http://127.0.0.1:${osmPort}`,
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
  mockOpenMap.close();
  await db.end();
});

test('20 simultaneous map quotes and 15 simultaneous searches seamlessly fail over from Google Maps to OpenMap after daily limit', async () => {
  // 20 distinct simultaneous map-quote requests across 4 riders (exceeds Google 10/day local cap)
  const quoteRequests = Array.from({ length: 20 }, (_, i) => {
    const token = tokens[i % tokens.length];
    const delta = (i + 1) * 0.002;
    return fetch(apiUrl + '/v1/map-quotes', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        routeId,
        compare: true,
        pickup: { latitude: 6.9344, longitude: 79.8428 },
        dropoff: { latitude: 6.9344 + delta, longitude: 79.8428 + delta },
      }),
      signal: AbortSignal.timeout(8000),
    }).then(async r => ({ status: r.status, body: await r.json() }));
  });
  const quoteResults = await Promise.all(quoteRequests);
  assert.equal(quoteResults.filter(r => r.status === 201).length, 20, 'All 20 simultaneous map quotes must succeed');
  assert.ok(quoteResults.every(r => Array.isArray(r.body) && r.body.length >= 1 && r.body[0].meters > 0 && r.body[0].encodedPolyline));
  assert.ok(osrmCalls >= 10, `Expected >=10 OSRM failover calls after Google 10/day limit, got ${osrmCalls}`);

  // Verify Google Routes quota never exceeded 10
  const usageRows = (await db.query("SELECT service, requests FROM yamu.google_maps_usage WHERE service = 'routes'")).rows;
  assert.equal(usageRows[0].requests, 10);

  // 15 simultaneous address search requests across 4 riders (exceeds Google 10/day geocoding cap)
  const searchRequests = Array.from({ length: 15 }, (_, i) => {
    const token = tokens[i % tokens.length];
    return fetch(apiUrl + '/v1/map-address', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: `Ella Station ${i}` }),
      signal: AbortSignal.timeout(8000),
    }).then(async r => ({ status: r.status, body: await r.json() }));
  });
  const searchResults = await Promise.all(searchRequests);
  assert.equal(searchResults.filter(r => r.status === 200 || r.status === 201).length, 15, 'All 15 simultaneous address searches must succeed');
  assert.ok(nominatimCalls >= 5, `Expected >=5 Nominatim failover calls after Google 10/day limit, got ${nominatimCalls}`);
});
