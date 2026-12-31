import twilio from 'twilio';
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
const voiceOrigin='https://voice.example.test',voiceNumber='+15005550006',voiceSid='AC'+'a'.repeat(32),voiceToken=randomBytes(20).toString('hex');
const riderPhone='+94700000001',driverPhone='+94700000002';
async function webhook(endpoint,from,digits,signed=true){
 const url=voiceOrigin+'/v1/voice/'+endpoint;
 const body={From:from,To:voiceNumber,AccountSid:voiceSid,Direction:'inbound',CallSid:'CA'+'1'.repeat(32),...(digits?{Digits:digits}:{})};
 const res=await fetch('http://127.0.0.1:'+apiPort+'/v1/voice/'+endpoint,{method:'POST',
 headers:{'x-twilio-signature':signed?twilio.getExpectedTwilioSignature(voiceToken,url,body):'invalid'},body:new URLSearchParams(body)});
 return {status:res.status,xml:await res.text()};
}
const referrerId = randomUUID();
const riderId = randomUUID();
const driverId = randomUUID();
const adminId = randomUUID();
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'p1-test', alg: 'ES256' };
const authServer = createServer((_req, res) =>
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })),
);

let api, apiPort, routeId, issuer = '';

const token = async (sub, aal = 'aal1') => new SignJWT({ aal, aud: 'authenticated', role: 'authenticated' })
  .setProtectedHeader({ alg: 'ES256', kid: jwk.kid })
  .setIssuer(issuer).setSubject(sub).setIssuedAt().setExpirationTime('10m').sign(privateKey);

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
  await db.query('CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users(id uuid PRIMARY KEY, phone text,phone_confirmed_at timestamptz,email text,email_confirmed_at timestamptz)');
  await db.query('INSERT INTO auth.users(id,phone,phone_confirmed_at) VALUES($1,$2,now()),($3,$4,now())',[riderId,riderPhone.slice(1),driverId,driverPhone]);
  execFileSync(process.execPath, ['scripts/migrate.mjs'], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: database }, stdio: 'pipe',
  });
  await db.query(`INSERT INTO yamu.accounts (id, role, display_name, enabled) VALUES
    ($1, 'rider', 'Referrer Rider', true),
    ($2, 'rider', 'New Rider', true),
    ($3, 'driver', 'P1 Driver', true),
    ($4, 'dispatcher', 'P1 Admin', true) ON CONFLICT (id) DO NOTHING`, [referrerId, riderId, driverId, adminId]);
  await db.query(`INSERT INTO yamu.staff_access (account_id, scope) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`, [adminId]);
  await db.query(`INSERT INTO yamu.driver_checks (driver_id, full_name, plate, vehicle, colour, licence_until, insurance_until, licence, registration, insurance, status, category_code)
    VALUES ($1, 'P1 Driver', 'WP CAB-5555', 'Toyota Prius', 'Silver', current_date + 365, current_date + 365, 'ok', 'ok', 'ok', 'approved', 'standard') ON CONFLICT (driver_id) DO NOTHING`, [driverId]);
  const r = await db.query(`INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled, auto_offer, map_enabled, pickup_lat, pickup_lon, base_lkr, km_lkr, radius_km)
    VALUES ('Colombo Fort', 'Galle Face', 100000, true, true, true, 6.9344, 79.8428, 300, 120, 15) RETURNING id`);
  routeId = r.rows[0].id;

  await new Promise(resolve => authServer.listen(0, '127.0.0.1', resolve));
  const authPort = authServer.address().port;
  issuer = `http://127.0.0.1:${authPort}/auth/v1`;
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  apiPort = probe.address().port;
  await new Promise(resolve => probe.close(resolve));

  api = spawn(process.execPath, ['dist/main.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env, APP_ENV: 'local', PORT: String(apiPort), DATABASE_URL: database,
      SUPABASE_URL: `http://127.0.0.1:${authPort}`, SUPABASE_JWT_ISSUER: issuer, SUPABASE_JWKS_URL: `http://127.0.0.1:${authPort}`,
      TWILIO_ACCOUNT_SID:voiceSid,TWILIO_AUTH_TOKEN:voiceToken,TWILIO_VOICE_NUMBER:voiceNumber,YAMU_VOICE_ORIGIN:voiceOrigin,
      PICKUP_PIN_SECRET: randomBytes(32).toString('hex'),
    },
    stdio: 'pipe',
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${apiPort}/health`)).ok) break; } catch {}
    await new Promise(r2 => setTimeout(r2, 150));
  }
});

after(async () => { api?.kill(); authServer.close(); await db.end(); });

test('P1: Packages CRUD, 30-day Driver Statement, Privacy-Masked Call & Auto Referral Wallet Credit', async () => {
  // 1. Packages visible to rider + Admin CRUD
  const pkgs = await call('GET', '/v1/packages', riderId);
  assert.equal(pkgs.status, 200);
  assert.ok(pkgs.body.length >= 3);

  const createdPkg = await call('POST', '/v1/admin/packages', adminId, {
    code: 'AIRPORT_VIP', name: 'Airport Express Return', kind: 'airport',
    hours: 6, includedKm: 90, extraKmMinor: 16000, baseFareMinor: 950000, description: 'BIA return transfer', enabled: true,
  });
  assert.equal(createdPkg.status, 200);
  assert.ok(createdPkg.body.some(p => p.code === 'AIRPORT_VIP'));

  // 2. Referral enrollment + Auto Wallet Credit on first completed ride
  await db.query(`UPDATE yamu.referral_policy SET enabled = true, reward_minor = 25000, budget_minor = 1000000, updated_by = $1`, [adminId]);
  const refInfo = await call('GET', '/v1/referrals', referrerId);
  assert.equal(refInfo.status, 200);
  const applyRef = await call('POST', '/v1/referrals', riderId, { code: refInfo.body.code });
  assert.equal(applyRef.status, 200);

  const q = await call('POST', '/v1/quotes', riderId, { routeId });
  const trip = await call('POST', '/v1/trips', riderId, { quoteId: q.body.id, paymentMethod: 'cash' });
  const offer = await call('POST', `/v1/admin/trips/${trip.body.id}/offers`, adminId, { driverId });
  await call('POST', `/v1/offers/${offer.body.id}/accept`, driverId, {});

  const ask=async who=>call('POST',`/v1/trips/${trip.body.id}/call`,who,{});
  const setCalls=async enabled=>call('POST','/v1/admin/settings',adminId,{rideCallsEnabled:enabled,supportPhone:'+94112009268'});
  await setCalls(false);
  assert.equal((await ask(riderId)).body.privacyMasked,false);
  assert.equal((await ask(referrerId)).status,404);
  const enabled=await setCalls(true);
  assert.equal(enabled.body.voiceConfigured,true);
  const rCall=await ask(riderId);
  assert.equal(rCall.body.dialNumber,voiceNumber);
  assert.equal(rCall.body.privacyMasked,true);
  assert.match(rCall.body.pin,/^[0-9]{6}$/);
  assert.ok(!JSON.stringify(rCall.body).includes(driverPhone.slice(1)));
  assert.equal((await webhook('incoming',riderPhone,null,false)).status,403);
  assert.match((await webhook('incoming',riderPhone)).xml,/<Gather/);
  const connect=(from,pin)=>webhook('connect',from,pin);
  assert.doesNotMatch((await connect(driverPhone,rCall.body.pin)).xml,/<Dial/);
  const attempts=await Promise.all([connect(riderPhone,rCall.body.pin),connect(riderPhone,rCall.body.pin)]);
  const calls=attempts.filter(a=>a.xml.includes('<Dial'));
  assert.equal(calls.length,1);
  assert.ok(calls[0].xml.includes('callerId="'+voiceNumber+'"'));
  assert.ok(calls[0].xml.includes(driverPhone));
  const dCall=await ask(driverId);
  assert.ok((await connect(driverPhone,dCall.body.pin)).xml.includes(riderPhone));
  const old=await ask(driverId);
  await db.query("UPDATE yamu.ride_calls SET expires_at=now()-interval '1 second' WHERE trip_id=$1",[trip.body.id]);
  assert.doesNotMatch((await connect(driverPhone,old.body.pin)).xml,/<Dial/);
  const replaced=await ask(driverId);
  await db.query("UPDATE yamu.trips SET dispatch_round=dispatch_round+1 WHERE id=$1",[trip.body.id]);
  assert.doesNotMatch((await connect(driverPhone,replaced.body.pin)).xml,/<Dial/);
  const stopped=await ask(riderId);
  await setCalls(false);
  assert.doesNotMatch((await connect(riderPhone,stopped.body.pin)).xml,/<Dial/);
  await setCalls(true);
  await db.query('UPDATE auth.users SET phone_confirmed_at=null WHERE id=$1',[driverId]);
  assert.equal((await ask(riderId)).body.mode,'support');
  await db.query('UPDATE auth.users SET phone_confirmed_at=now() WHERE id=$1',[driverId]);
  const final=await ask(riderId);
  assert.equal((await ask(riderId)).status,429);

  // Complete the trip -> triggers auto referral wallet credit for BOTH referrer and rider
  await call('POST', `/v1/trips/${trip.body.id}/arrive`, driverId, {});
  const riderView = await call('GET', `/v1/trips/${trip.body.id}`, riderId);
  await call('POST', `/v1/trips/${trip.body.id}/start`, driverId, { pin: riderView.body.pickupPin });
  const done = await call('POST', `/v1/trips/${trip.body.id}/complete`, driverId, {});
  assert.equal(done.status, 200);
  assert.equal((await ask(driverId)).status,409);
  assert.doesNotMatch((await connect(riderPhone,final.body.pin)).xml,/<Dial/);
  await setCalls(false);

  const referrerWallet = await call('GET', '/v1/wallet', referrerId);
  const riderWallet = await call('GET', '/v1/wallet', riderId);
  assert.equal(referrerWallet.body.balanceMinor, 25000);
  assert.equal(riderWallet.body.balanceMinor, 25000);

  // 4. Driver 30-day earnings & downloadable CSV statement
  const monthly = await call('GET', '/v1/earnings/monthly', driverId);
  assert.equal(monthly.status, 200);
  assert.equal(monthly.body.days.length, 30);
  assert.equal(monthly.body.monthRides, 1);
  assert.ok(monthly.body.statementCsv.includes('Date,Rides,Gross LKR,Commission LKR,Net LKR'));
});

test('Guest fallback, chat-only support and cancellation invalidate ride calling',async()=>{
 const settings=(rideCallsEnabled,supportPhone)=>call('POST','/v1/admin/settings',adminId,{rideCallsEnabled,supportPhone});
 await settings(true,'');
 try{
  const {rows:[trip]}=await db.query(`WITH q AS (
   INSERT INTO yamu.quotes(rider_id,route_id,pickup,dropoff,fare_minor)
   VALUES($1,$2,'North','South',100000) RETURNING id)
   INSERT INTO yamu.trips(quote_id,rider_id,driver_id,status,guest_name)
   SELECT id,$1,$3,'assigned','Guest' FROM q RETURNING id`,[riderId,routeId,driverId]);
  const ask=()=>call('POST','/v1/trips/'+trip.id+'/call',driverId,{});
  assert.equal((await ask()).body.mode,'unavailable');
  await db.query('UPDATE yamu.trips SET guest_name=null WHERE id=$1',[trip.id]);
  const {body}=await ask();
  assert.equal(body.mode,'masked_proxy');
  await db.query("UPDATE yamu.trips SET status='cancelled', cancellation_reason='Customer cancelled' WHERE id=$1",[trip.id]);
  assert.equal((await ask()).status,409);
  assert.doesNotMatch((await webhook('connect',driverPhone,body.pin)).xml,/<Dial/);
 }finally{await settings(false,'+94 11 200 9268');}
});
