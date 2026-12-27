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
const driverId = randomUUID();
const dispatcherId = randomUUID();
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'group-a-test', alg: 'ES256' };
const authServer = createServer((_req, res) =>
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })),
);

let api;
let apiPort;
let routeId;
let issuer = 'https://auth.test';

const token = async (sub, aal = 'aal1') => new SignJWT({ aal, aud: 'authenticated', role: 'authenticated' })
  .setProtectedHeader({ alg: 'ES256', kid: jwk.kid })
  .setIssuer(issuer)
  .setSubject(sub)
  .setIssuedAt()
  .setExpirationTime('10m')
  .sign(privateKey);

const call = async (method, path, sub, body, aal = 'aal1') => {
  const res = await fetch(`http://127.0.0.1:${apiPort}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await token(sub, aal)}`,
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
    ($1, 'rider', 'Wallet Rider', true),
    ($2, 'driver', 'Payout Driver', true),
    ($3, 'dispatcher', 'Ops Admin', true)
    ON CONFLICT (id) DO NOTHING`, [riderId, driverId, dispatcherId]);
  await db.query(`INSERT INTO yamu.staff_access (account_id, scope) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`, [dispatcherId]);
  const r = await db.query(`INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled, auto_offer, map_enabled, pickup_lat, pickup_lon, base_lkr, km_lkr, radius_km)
    VALUES ('Badulla Town', 'Ella Station', 50000, true, true, true, 6.9895, 81.0550, 200, 100, 25)
    RETURNING id`);
  routeId = r.rows[0].id;

  await new Promise(resolve => authServer.listen(0, '127.0.0.1', resolve));
  const jwksPort = authServer.address().port;
  issuer = `http://127.0.0.1:${jwksPort}/auth/v1`;
  apiPort = 32100 + Math.floor(Math.random() * 500);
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
    },
    stdio: 'pipe',
  });
  for (let i = 0; i < 60; i++) {
    try {
      const r2 = await fetch(`http://127.0.0.1:${apiPort}/health`);
      if (r2.ok) break;
    } catch { /* wait */ }
    await new Promise(r3 => setTimeout(r3, 150));
  }
});

after(async () => {
  api?.kill('SIGTERM');
  authServer.close();
  await db.end();
});

test('Rider Wallet: insufficient balance blocked, Admin credit, wallet ride debit + cancel auto-refund', async () => {
  const quoteRes = await call('POST', '/v1/quotes', riderId, { routeId });
  assert.equal(quoteRes.status, 201);
  const fareMinor = quoteRes.body.fareMinor;
  assert.ok(fareMinor > 0);

  // 1. Insufficient balance blocks wallet booking
  const failBook = await call('POST', '/v1/trips', riderId, { quoteId: quoteRes.body.id, paymentMethod: 'wallet' });
  assert.equal(failBook.status, 409);
  assert.match(failBook.body.message, /Insufficient Yamu Wallet balance/i);

  // 2. Admin credits rider wallet
  const credit = await call('POST', `/v1/admin/riders/${riderId}/wallet`, dispatcherId, {
    kind: 'topup',
    amountMinor: fareMinor + 25000,
    note: 'QA wallet top-up',
  }, 'aal2');
  assert.equal(credit.status, 200);
  assert.equal(credit.body.balanceMinor, fareMinor + 25000);

  // 3. Rider checks wallet balance
  const w1 = await call('GET', '/v1/wallet', riderId);
  assert.equal(w1.status, 200);
  assert.equal(w1.body.balanceMinor, fareMinor + 25000);
  assert.equal(w1.body.entries.length, 1);

  // 4. Rider books ride using Wallet
  const okBook = await call('POST', '/v1/trips', riderId, { quoteId: quoteRes.body.id, paymentMethod: 'wallet' });
  assert.equal(okBook.status, 200);
  assert.equal(okBook.body.paymentMethod, 'wallet');
  assert.equal(okBook.body.paymentStatus, 'paid');

  const w2 = await call('GET', '/v1/wallet', riderId);
  assert.equal(w2.body.balanceMinor, 25000);

  // 5. Cancelling wallet ride auto-refunds the rider's wallet
  const cancel = await call('POST', `/v1/trips/${okBook.body.id}/cancel`, riderId, { reason: 'Plans changed' });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'cancelled');

  const w3 = await call('GET', '/v1/wallet', riderId);
  assert.equal(w3.body.balanceMinor, fareMinor + 25000);
});

test('Pickup Landmarks: Admin creates & toggles landmarks, Rider fetches enabled landmarks for route', async () => {
  const created = await call('POST', '/v1/admin/landmarks', dispatcherId, {
    routeId,
    name: 'Badulla Clock Tower Entrance',
    category: 'gate',
    latitude: 6.9896,
    longitude: 81.0558,
  }, 'aal2');
  assert.equal(created.status, 200);
  const lm = created.body.find(l => l.name === 'Badulla Clock Tower Entrance');
  assert.ok(lm);

  const riderList = await call('GET', `/v1/landmarks/${routeId}`, riderId);
  assert.equal(riderList.status, 200);
  assert.ok(riderList.body.some(l => l.id === lm.id));

  // Toggle disabled
  const disabled = await call('POST', '/v1/admin/landmarks', dispatcherId, { id: lm.id, enabled: false }, 'aal2');
  assert.equal(disabled.status, 200);
  const riderList2 = await call('GET', `/v1/landmarks/${routeId}`, riderId);
  assert.ok(!riderList2.body.some(l => l.id === lm.id));
});

test('Polygon Geofences: Admin saves and reads geofencePolygon on service route', async () => {
  const poly = [[6.98, 81.04], [7.00, 81.04], [7.00, 81.07], [6.98, 81.07]];
  const saved = await call('POST', '/v1/admin/map-settings', dispatcherId, {
    routeId,
    enabled: true,
    baseLkr: 250,
    kmLkr: 110,
    radiusKm: 15,
    surgePercent: 120,
    geofencePolygon: poly,
  }, 'aal2');
  assert.equal(saved.status, 200);
  const updated = saved.body.find(r => r.id === routeId);
  assert.deepEqual(updated.geofencePolygon, poly);
});

test('Driver Online-Ride Payouts: aggregates completed wallet rides and records payout run', async () => {
  // Book a wallet ride and mark it completed for payoutDriver
  const quoteRes = await call('POST', '/v1/quotes', riderId, { routeId });
  assert.equal(quoteRes.status, 201);
  const fareMinor = quoteRes.body.fareMinor;
  const book = await call('POST', '/v1/trips', riderId, { quoteId: quoteRes.body.id, paymentMethod: 'wallet' });
  assert.equal(book.status, 200);
  await db.query(`UPDATE yamu.trips SET driver_id = $2, status = 'completed', tip_minor = 10000 WHERE id = $1`, [book.body.id, driverId]);

  const list1 = await call('GET', '/v1/admin/payouts', dispatcherId, undefined, 'aal2');
  assert.equal(list1.status, 200);
  const drv = list1.body.drivers.find(d => d.driverId === driverId);
  assert.ok(drv);
  assert.equal(Number(drv.payableMinor), fareMinor + 10000);

  const pay=(amountMinor,reference,operationId)=>call('POST','/v1/admin/payouts',dispatcherId,
    {driverId,amountMinor,reference,operationId},'aal2');
  const total=fareMinor+10000;
  assert.equal((await pay(total+1,'too much')).status,409);
  const operationId=randomUUID();
  const retries=await Promise.all([1,2].map(()=>pay(total,'BOC-TRANSFER-2026-001',operationId)));
  assert.equal(retries[0].status,200);
  assert.equal(retries[1].body.id,retries[0].body.id);
  assert.equal((await pay(total-1,'new ref',operationId)).status,409);
  assert.equal((await pay(total,'second transfer')).status,409);
  const rec = await call('POST', '/v1/admin/payouts', dispatcherId, {
    driverId,
    amountMinor: fareMinor + 10000,
    reference: 'BOC-TRANSFER-2026-001',
  }, 'aal2');
  assert.equal(rec.status, 200);

  const list2 = await call('GET', '/v1/admin/payouts', dispatcherId, undefined, 'aal2');
  const drv2 = list2.body.drivers.find(d => d.driverId === driverId);
  assert.equal(Number(drv2.payableMinor), 0);
  assert.equal(list2.body.history.filter(h=>h.driverId===driverId&&h.reference==='BOC-TRANSFER-2026-001').length,1);
  // Another completed ride creates earnings that an offset and payout compete for.
  await call('POST','/v1/admin/riders/'+riderId+'/wallet',dispatcherId,{kind:'topup',amountMinor:fareMinor,note:'Race test'},'aal2');
  const q2=await call('POST','/v1/quotes',riderId,{routeId});
  const ride=await call('POST','/v1/trips',riderId,{quoteId:q2.body.id,paymentMethod:'wallet'});
  assert.equal(ride.status,200);
  await db.query("UPDATE yamu.trips SET driver_id=$2,status='completed' WHERE id=$1",[ride.body.id,driverId]);
  await db.query("INSERT INTO yamu.finance_events VALUES(gen_random_uuid(),$1,$2,'adjustment',$3,'race fixture',now())",[driverId,dispatcherId,fareMinor]);
  const offset=()=>call('POST','/v1/admin/finance/offset',dispatcherId,{driverId},'aal2');
  const race=await Promise.all([offset(),pay(fareMinor,'race transfer')]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  assert.equal((await offset()).status,409);
  assert.equal(Number((await db.query('SELECT sum(amount_minor) total FROM yamu.driver_payouts WHERE driver_id=$1',[driverId])).rows[0].total),total+fareMinor);
});

test('Driver Profile & Vehicle Photos: upload, Driver read, Rider trip read & Admin read', async () => {
  const { default: sharp } = await import('sharp');
  const sampleProfile = (await sharp({ create: { width: 240, height: 240, channels: 3, background: { r: 15, g: 61, b: 62 } } }).jpeg().toBuffer()).toString('base64');
  const sampleVehicle = (await sharp({ create: { width: 320, height: 200, channels: 3, background: { r: 232, g: 168, b: 56 } } }).jpeg().toBuffer()).toString('base64');

  const up = await call('POST', '/v1/drivers/me/photos', driverId, { profilePhoto: sampleProfile, vehiclePhoto: sampleVehicle });
  assert.equal(up.status, 200);
  assert.ok(up.body.profilePhoto && up.body.vehiclePhoto);

  const me = await call('GET', '/v1/drivers/me/photos', driverId);
  assert.equal(me.status, 200);
  assert.ok(me.body.profilePhoto && me.body.vehiclePhoto);

  const adminView = await call('GET', `/v1/admin/drivers/${driverId}/photos`, dispatcherId, undefined, 'aal2');
  assert.equal(adminView.status, 200);
  assert.ok(adminView.body.profilePhoto && adminView.body.vehiclePhoto);

  const tripRow = (await db.query(`SELECT id FROM yamu.trips WHERE driver_id = $1 ORDER BY updated_at DESC LIMIT 1`, [driverId])).rows[0];
  const riderView = await call('GET', `/v1/trips/${tripRow.id}/driver-photos`, riderId);
  assert.equal(riderView.status, 200);
  assert.ok(riderView.body.profilePhoto && riderView.body.vehiclePhoto);
});

test('Saved Payment & Commission Cards: Rider saves card, Driver registers payout card & Admin sees it in Payouts', async () => {
  const rSave = await call('POST', '/v1/cards', riderId, {
    brand: 'Visa', last4: '4242', expMonth: 12, expYear: 2028, holderName: 'Wallet Rider',
  });
  assert.equal(rSave.status, 200);
  assert.equal(rSave.body.length, 1);
  assert.equal(rSave.body[0].last4, '4242');

  const dSave = await call('POST', '/v1/cards', driverId, {
    brand: 'Mastercard', last4: '5555', expMonth: 8, expYear: 2029,
    holderName: 'Payout Driver', bankName: 'Sampath', purpose: 'commission_payout',
  });
  assert.equal(dSave.status, 200);
  assert.equal(dSave.body[0].purpose, 'commission_payout');
  assert.equal(dSave.body[0].bankName, 'Sampath');

  const payouts = await call('GET', '/v1/admin/payouts', dispatcherId, undefined, 'aal2');
  assert.equal(payouts.status, 200);
  const drv = payouts.body.drivers.find(d => d.driverId === driverId);
  assert.equal(drv.payoutCard, 'Mastercard •••• 5555 · Sampath');

  const removed = await call('POST', `/v1/cards/${rSave.body[0].id}/remove`, riderId, {});
  assert.equal(removed.status, 200);
  assert.equal(removed.body.length, 0);
});

test('Wallet search timeout returns the actual debit exactly once',async()=>{
  await call('POST','/v1/admin/riders/'+riderId+'/wallet',dispatcherId,{kind:'topup',amountMinor:100000,note:'Timeout test'},'aal2');
  const balance=async()=> (await call('GET','/v1/wallet',riderId)).body.balanceMinor;
  const before=await balance();
  const quote=await call('POST','/v1/quotes',riderId,{routeId});
  const ride=await call('POST','/v1/trips',riderId,{quoteId:quote.body.id,paymentMethod:'wallet'});
  assert.equal(ride.status,200);
  assert.equal(await balance(),before-quote.body.fareMinor);
  await db.query("UPDATE yamu.trips SET updated_at=now()-interval '6 minutes' WHERE id=$1",[ride.body.id]);
  await Promise.all([1,2].map(()=>call('GET','/v1/trips/active',riderId)));
  assert.equal(await balance(),before);
});

test('Wallet cancellation and no-show keep only the fee on retries',async()=>{
  const balance=async()=> (await call('GET','/v1/wallet',riderId)).body.balanceMinor;
  for(const action of ['cancel','no-show']){
    const before=await balance();
    const quote=await call('POST','/v1/quotes',riderId,{routeId});
    const ride=await call('POST','/v1/trips',riderId,{quoteId:quote.body.id,paymentMethod:'wallet'});
    assert.equal(ride.status,200);
    await db.query(`UPDATE yamu.trips SET status='arrived',driver_id=$2,arrived_at=now()-interval '11 minutes',
      pickup_policy='{"free_minutes":5,"no_show_minutes":10,"wait_minor":1000,"cancel_minor":15000}' WHERE id=$1`,[ride.body.id,driverId]);
    const act=()=>call('POST','/v1/trips/'+ride.body.id+'/'+action,action==='cancel'?riderId:driverId,action==='cancel'?{reason:'Plans changed'}:{});
    for(const result of await Promise.all([act(),act()])){
      assert.equal(result.status,200,JSON.stringify(result.body));
      assert.equal(result.body.cancellationMinor,15000);
    }
    assert.equal(await balance(),before-15000);
  }
});
