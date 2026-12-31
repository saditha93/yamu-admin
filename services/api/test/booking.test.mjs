import { after, before, beforeEach, test } from 'node:test';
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
const ids = Object.fromEntries(['rider', 'rider2', 'driver', 'driver2', 'dispatcher', 'dispatcher2'].map(role => [role, randomUUID()]));
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'test', alg: 'ES256' };
const auth = createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })));
let api;
let url;
let tokens;
let routeId;
let trip;
let winner;
let pin;

async function call(actor, path, body, appRole) {
  const token = tokens[actor];
  const response = await fetch(url + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(appRole ? {'x-yamu-role':appRole} : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  });
  return { status: response.status, body: await response.json() };
}
async function makeQuote(actor) {
  const result = await call(actor, '/v1/quotes', { routeId });
  assert.equal(result.status, 201);
  return result.body.id;
}

before(async () => {
  await db.connect();
  await db.query('CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, phone text, phone_confirmed_at timestamptz, email text, email_confirmed_at timestamptz)');

  execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: { ...process.env, DATABASE_URL: database, MIGRATION_DATABASE_URL: database } });
  const tokenPort = await new Promise(resolve => auth.listen(0, '127.0.0.1', () => resolve(auth.address().port)));
  const issuer = `http://127.0.0.1:${tokenPort}/auth/v1`;
  tokens = {};
  for (const [name, audience, expiry] of [
    ['expired', 'authenticated', Math.floor(Date.now()/1000)-60],
    ['wrongAudience', 'other', '10m'],
  ]) {
    tokens[name] = await new SignJWT({ aal: 'aal1' })
      .setIssuer(issuer).setAudience(audience).setSubject(ids.rider).setExpirationTime(expiry)
      .setProtectedHeader({ alg: 'ES256', kid: 'test' }).sign(privateKey);
  }
  for (const [name, id] of Object.entries(ids)) {
    const role = name.replace(/2$/, '');
    await db.query('INSERT INTO yamu.accounts (id, display_name, role) VALUES ($1,$2,$3)', [id, name, role]);
    if(role==='dispatcher')await db.query("INSERT INTO yamu.staff_access(account_id,scope) VALUES($1,'admin')",[id]);
    const token = await new SignJWT({ aal: role === 'dispatcher' ? 'aal2' : 'aal1' })
      .setIssuer(issuer).setAudience('authenticated').setSubject(id).setExpirationTime('10m')
      .setProtectedHeader({ alg: 'ES256', kid: 'test' }).sign(privateKey);
    tokens[name] = token;
  }
  for (const id of [ids.driver,ids.driver2]) {
    await db.query(`INSERT INTO yamu.driver_checks(driver_id,full_name,plate,vehicle,colour,licence_until,insurance_until,licence,registration,insurance,status)
      VALUES ($1,'Test driver',$2,'Car','Blue',current_date+90,current_date+90,'test','test','test','approved')`,[id,id.slice(0,8)]);
  }
  tokens.staffWithoutMfa = await new SignJWT({ aal: 'aal1' })
    .setIssuer(issuer).setAudience('authenticated').setSubject(ids.dispatcher).setExpirationTime('10m')
    .setProtectedHeader({ alg: 'ES256', kid: 'test' }).sign(privateKey);
  routeId = (await db.query(
    "INSERT INTO yamu.service_routes (pickup,dropoff,fare_minor) VALUES ('Badulla Railway Station','Ella Railway Station',175000) RETURNING id",
  )).rows[0].id;
  const port = await new Promise(resolve => {
    const socket = createServer();
    socket.listen(0, '127.0.0.1', () => { const p = socket.address().port; socket.close(() => resolve(p)); });
  });
  url = `http://127.0.0.1:${port}`;
  api = spawn(process.execPath, ['--import','./test/maps-fixture.mjs','dist/main.js'], { env: {
    ...process.env, APP_ENV:'staging',GOOGLE_ROUTES_KEY:'fixture',GOOGLE_GEOCODING_KEY:'fixture',FREE_MAPS_FALLBACK:'0',PORT: String(port), DATABASE_URL: database, SUPABASE_URL: issuer.replace('/auth/v1', ''),
    PICKUP_PIN_SECRET: randomBytes(32).toString('hex'),
  }, stdio: ['ignore', 'inherit', 'inherit'] });
  for (let i = 0; i < 40; i++) {
    try { if ((await call(null, '/health/ready')).status === 200) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail('API failed readiness.');
});

beforeEach(async()=>{await db.query('DELETE FROM yamu.request_windows');});

test('fare throttling is atomic, account scoped and recovers after the window',async()=>{
  await db.query("INSERT INTO yamu.request_windows VALUES ($1,'fares',now(),19)",[ids.rider]);
  const attempt=()=>call('rider','/v1/quotes',{routeId,compare:true});
  const pair=await Promise.all([attempt(),attempt()]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[201,429]);
  assert.equal((await call('rider2','/v1/quotes',{routeId})).status,201);
  await db.query("UPDATE yamu.request_windows SET started_at=now()-interval '61 seconds'");
  assert.equal((await attempt()).status,201);
});

after(async () => {
  if (api && api.exitCode === null) {
    const exited = new Promise(resolve => api.once('exit', resolve));
    api.kill();
    await exited;
  }
  auth.close();
  await db.end();
});

test('checks health, identity, role and dispatcher MFA', async () => {
  assert.equal((await call(null, '/health')).status, 200);
  assert.equal((await call(null, '/v1/admin/trips')).status, 401);
  assert.equal((await call('rider', '/v1/admin/trips')).status, 403);
  assert.equal((await call('staffWithoutMfa', '/v1/admin/trips')).status, 403);
  assert.equal((await call('dispatcher', '/v1/admin/trips')).status, 200);
  const drivers = await call('dispatcher', '/v1/admin/drivers');
  assert.deepEqual(drivers.body.filter(driver => [ids.driver, ids.driver2].includes(driver.id)).map(driver => driver.displayName), ['driver','driver2']);
});

test('expired and wrong-audience sessions require sign-in', async () => {
  for (const session of ['expired', 'wrongAudience']) {
    assert.equal((await call(session, '/v1/me')).status, 401);
  }
});

test('explicit app memberships and private response headers',async()=>{
 for(const role of ['driver','dispatcher','rider']){
   assert.deepEqual((await call(role,'/v1/me')).body.roles,[role]);
 }
 assert.equal((await call('rider','/v1/me',undefined,'driver')).body.role,'rider');
 assert.equal((await call('rider','/v1/trips/active',undefined,'driver')).status,403);
 assert.equal((await call('driver','/v1/trips/active',undefined,'rider')).status,403);
 for(const token of [tokens.rider,'invalid']){
   const res=await fetch(url+'/v1/me',{headers:{Authorization:'Bearer '+token}});
   assert.equal(res.headers.get('referrer-policy'),'no-referrer');
   assert.equal(res.headers.has('x-powered-by'),false);
   assert.match(res.headers.get('cache-control'),/no-store/);
   assert.equal(res.headers.get('x-content-type-options'),'nosniff');
   await res.text();
 }
});

test('operational incidents are private, bounded, versioned and reopen on recurrence',async()=>{
 const path='/v1/admin/operations',report='/v1/screen-error';
 for(const role of ['rider','driver','staffWithoutMfa'])assert.equal((await call(role,path)).status,403);
 assert.equal((await call('rider',report,{message:'private'})).status,400);
 assert.equal((await call('dispatcher',report,{})).status,403);
 const read=async()=> (await call('dispatcher',path)).body;
 assert.equal((await call('rider',report,{})).status,201);
 const first=await read();
 assert.ok(first.requests>0&&first.p95>=0&&first.databaseMs>=0);
 const incident=first.incidents.find(i=>i.kind==='rider');
 assert.equal(incident.state,'open');
 const update=state=>call('dispatcher',path,{kind:'rider',version:incident.version,state});
 assert.equal((await update('resolved')).status,409);
 assert.deepEqual((await Promise.all([update('reviewing'),update('reviewing')])).map(r=>r.status).sort(),[201,409]);
 assert.equal((await call('dispatcher',path,{kind:'rider',version:incident.version+1,state:'resolved'})).status,201);
 for(let i=0;i<3;i++)assert.equal((await call('rider',report,{})).status,201);
 assert.equal((await call('rider',report,{})).status,429);
 const latest=await read();
 assert.equal(latest.history[0].state,'resolved');
 const reopened=latest.incidents.find(i=>i.kind==='rider');
 assert.equal(reopened.state,'open');assert.equal(reopened.occurrences,3);
 assert.ok(!JSON.stringify(latest).includes(ids.rider));
});

test('staff invitations are single-use, email-bound, MFA-protected and enforce scope',async()=>{
  const id=randomUUID();
  const email='finance@example.test';
  await db.query('INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,now())',[id,email]);
  const issuer=`http://127.0.0.1:${auth.address().port}/auth/v1`;
  const sign=aal=>new SignJWT({aal}).setIssuer(issuer).setAudience('authenticated').setSubject(id).setExpirationTime('10m').setProtectedHeader({alg:'ES256',kid:'test'}).sign(privateKey);
  const path='/v1/admin/staff';
  assert.equal((await call('rider',path)).status,403);
  const created=await call('dispatcher',path,{action:'invite',name:'Finance QA',email,scope:'finance'});
  assert.equal(created.status,200);
  const token=created.body.token;
  tokens.invitee=await sign('aal1');
  assert.equal((await call('invitee','/v1/staff/redeem',{token})).status,403);
  tokens.invitee=await sign('aal2');
  assert.equal((await call('invitee','/v1/staff/redeem',{token})).status,200);
  assert.equal((await call('invitee','/v1/staff/redeem',{token})).status,403);
  assert.equal((await call('invitee','/v1/me')).body.scope,'finance');
  assert.equal((await call('invitee','/v1/admin/finance')).status,200);
  assert.equal((await call('invitee','/v1/admin/trips')).status,403);
  assert.equal((await call('invitee',path)).status,403);
  assert.equal((await call('dispatcher',path,{action:'scope',id,scope:'support'})).status,200);
  assert.equal((await call('invitee','/v1/admin/finance')).status,403);
  assert.equal((await call('invitee','/v1/admin/privacy')).status,200);
  assert.equal((await call('dispatcher',path,{action:'access',id,enabled:false})).status,200);
  assert.equal((await call('invitee','/v1/me')).status,403);
  assert.equal((await call('dispatcher',path,{action:'access',id,enabled:true})).status,200);
  assert.equal((await call('invitee','/v1/me')).status,200);
});
test('staff invitation replacement, expiry, revocation, suspension and role boundaries', async()=>{
 const id=randomUUID(),email='staff-'+id+'@example.test',path='/v1/admin/staff';
 const staff=body=>call('dispatcher',path,body);
 const invite=async(scope='dispatch')=>(await staff({action:'invite',name:'Local operator',scope,email})).body.token;
 const redeem=token=>call('operator','/v1/staff/redeem',{token});
 const issuer=`http://127.0.0.1:${auth.address().port}/auth/v1`;
 tokens.operator=await new SignJWT({aal:'aal2'}).setIssuer(issuer).setAudience('authenticated').setSubject(id).setExpirationTime('10m').setProtectedHeader({alg:'ES256',kid:'test'}).sign(privateKey);
 await db.query('INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,now())',[id,email]);
 const first=await invite(),second=await invite();
 assert.equal((await redeem(first)).status,403);
 const team=(await staff()).body;
 assert.equal(team.staff.find(row=>row.self).id,ids.dispatcher);
 const revoke={action:'revoke',id:team.invites.find(row=>row.email===email&&!row.revokedAt).id};
 assert.equal((await staff(revoke)).status,200);
 assert.equal((await staff(revoke)).status,409);
 assert.equal((await redeem(second)).status,403);
 const expired=await invite();
 await db.query("UPDATE yamu.staff_invites SET expires_at=now()-interval '1 second' WHERE email=$1",[email]);
 assert.equal((await redeem(expired)).status,403);
 const valid=await invite();
 assert.deepEqual((await Promise.all([redeem(valid),redeem(valid)])).map(x=>x.status).sort(),[200,403]);
 const photos='drivers/'+ids.driver+'/photos';
 for(const [scope,allowed] of Object.entries({dispatch:['trips','drivers'],verification:['verifications',photos],
   finance:['finance','payouts'],support:['safety','riders']})){
  assert.equal((await staff({action:'scope',scope,id})).status,200);
  for(const endpoint of ['staff','trips','drivers','finance','payouts','safety','riders','verifications',photos]){
   const result=await call('operator','/v1/admin/'+endpoint);
   assert.equal(result.status,allowed.includes(endpoint)?200:403,scope+' '+endpoint);
  }
 }
 assert.equal((await staff({action:'access',id:ids.dispatcher,enabled:false})).status,409);
 assert.equal((await staff({action:'access',id,enabled:false})).status,200);
 const reInvite=await invite('admin');
 assert.equal((await redeem(reInvite)).status,403);
 assert.equal((await call('operator','/v1/me')).status,403);
 const events=(await db.query("SELECT action,detail FROM yamu.staff_access_events WHERE detail LIKE 'Local operator%'")).rows;
 assert.ok(events.some(e=>e.action==='invitation revoked'));
 assert.ok(events.some(e=>e.action==='invitation created'));
 for(const code of [first,second,valid,reInvite])assert.ok(!JSON.stringify(events).includes(code));
});

test('mobile profiles are private, can edit only their own display name and preserve role',async()=>{
  const path='/v1/account/profile';
  assert.equal((await call(null,path)).status,401);
  assert.equal((await call('dispatcher',path)).status,403);
  assert.equal((await call('rider',path)).body.name,'rider');
  assert.equal((await call('rider',path,{name:' ',role:'driver'})).status,400);
  assert.equal((await call('rider',path,{name:'Updated Rider'})).body.name,'Updated Rider');
  assert.equal((await call('driver',path)).body.name,'driver');
  assert.equal((await call('rider','/v1/me')).body.role,'rider');
  await call('rider',path,{name:'rider'});
});

test('privacy requests are scoped, duplicate-safe and reviewed only by MFA staff',async()=>{
  const path='/v1/account/privacy';
  assert.equal((await call(null,path)).status,401);
  const submitted=await call('rider',path,{kind:'deletion'});
  assert.equal(submitted.status,200);
  const id=submitted.body[0].id;
  assert.equal((await call('rider',path,{kind:'deletion'})).body.length,1);
  assert.equal((await call('driver',path)).body.length,0);
  assert.equal((await call('rider','/v1/admin/privacy')).status,403);
  assert.equal((await call('staffWithoutMfa','/v1/admin/privacy')).status,403);
  assert.equal((await call('dispatcher','/v1/admin/privacy',{id,action:'closed',note:'Handled'})).status,409);
  assert.equal((await call('dispatcher','/v1/admin/privacy',{id,action:'reviewing',note:'Review started'})).status,200);
  assert.equal((await call('dispatcher','/v1/admin/privacy',{id,action:'closed',note:'Handled'})).status,200);
  assert.equal((await call('rider',path)).body[0].status,'closed');
});

test('registration requires recent OTP and a confirmed email or phone, and allows companion rider/driver role',async()=>{
  const {port}=auth.address();
  const id=randomUUID();
  const sign=async(timestamp)=>new SignJWT({aal:'aal1',amr:[{method:'otp',timestamp}]})
    .setIssuer(`http://127.0.0.1:${port}/auth/v1`).setAudience('authenticated').setSubject(id).setExpirationTime('10m')
    .setProtectedHeader({alg:'ES256',kid:'test'}).sign(privateKey);
  const path='/v1/account/register';
  const now=Math.floor(Date.now()/1000);
  const profile={role:'driver',name:'New Driver'};
  tokens.register=await sign(now);
  assert.equal((await call('register',path,profile)).status,403);
  await db.query("INSERT INTO auth.users(id,phone,phone_confirmed_at) VALUES($1,'+94770000000',now())",[id]);
  tokens.register=await sign(now-601);
  assert.equal((await call('register',path,profile)).status,403);
  tokens.register=await sign(now);
  assert.equal((await call('register',path,profile)).status,200);
  assert.equal((await call('register',path,profile)).status,200);
  assert.equal((await call('register',path,{...profile,role:'rider'})).status,200);
  assert.equal((await call('register',path,{...profile,role:'dispatcher'})).status,400);
  const emailId=randomUUID();
  tokens.register=await new SignJWT({aal:'aal1',amr:[{method:'otp',timestamp:now}]})
    .setIssuer(`http://127.0.0.1:${port}/auth/v1`).setAudience('authenticated').setSubject(emailId).setExpirationTime('10m')
    .setProtectedHeader({alg:'ES256',kid:'test'}).sign(privateKey);
  await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)',[emailId,'new-rider@example.test']);
  assert.equal((await call('register',path,{role:'rider',name:'New Rider'})).status,403);
  await db.query('UPDATE auth.users SET email_confirmed_at=now() WHERE id=$1',[emailId]);
  assert.equal((await call('register',path,{role:'rider',name:'New Rider'})).status,200);
  assert.equal((await call('register',path,{role:'driver',name:'New Rider'})).status,200);
  await db.query('UPDATE yamu.accounts SET enabled=false WHERE id=$1',[emailId]);
  assert.equal((await call('register',path,{role:'rider',name:'New Rider'})).status,403);
  await db.query("UPDATE yamu.request_windows SET attempts=8 WHERE subject=$1 AND operation='registration'",[emailId]);
  assert.equal((await call('register',path,profile)).status,429);
});

test('freezes fare, rejects expired quotes and deduplicates simultaneous booking retries', async () => {
  const old = await makeQuote('rider2');
  await db.query("UPDATE yamu.quotes SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [old]);
  assert.equal((await call('rider2', '/v1/trips', { quoteId: old })).status, 409);
  const quoteId = await makeQuote('rider');
  await db.query('UPDATE yamu.service_routes SET fare_minor = 195000 WHERE id = $1', [routeId]);
  assert.equal((await call('rider2', '/v1/trips', { quoteId })).status, 404);
  const [a, b] = await Promise.all(Array.from({ length: 2 }, () => call('rider', '/v1/trips', { quoteId })));
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.body.id, b.body.id);
  assert.equal(a.body.fareMinor, 175000);
  assert.equal((await call('rider', '/v1/trips', { quoteId: await makeQuote('rider') })).status, 409);
  for (const changed of [{paymentMethod:'wallet'}, {discountMinor:1}]) {
    assert.equal((await call('rider','/v1/trips',{quoteId,...changed})).status,409);
  }
  trip = a.body.id;
});

test('awards one driver in a concurrent accept and keeps the pickup PIN private', async () => {
  const offers = await Promise.all(['driver', 'driver2'].map(driver =>
    call('dispatcher', `/v1/admin/trips/${trip}/offers`, { driverId: ids[driver] })));
  assert.deepEqual(offers.map(item => item.status), [200, 200]);
  const accept = i => call(i ? 'driver2' : 'driver', '/v1/offers/'+offers[i].body.id+'/accept', {});
  const [a, b, againA, againB] = await Promise.all([accept(0),accept(1),accept(0),accept(1)]);
  assert.deepEqual([againA.status,againB.status],[a.status,b.status]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  winner = a.status === 200 ? 'driver' : 'driver2';
  const expected = { name: 'Test', plate: ids[winner].slice(0,8), vehicle: 'Car', colour: 'Blue' };
  assert.deepEqual((await call('rider','/v1/trips/active')).body.trip.pickupIdentity, expected);
  assert.equal((await call(winner,'/v1/trips/'+trip)).body.pickupIdentity, undefined);
  await db.query("UPDATE yamu.driver_checks SET vehicle='Changed' WHERE driver_id=$1",[ids[winner]]);
  assert.deepEqual((await call('dispatcher','/v1/admin/trips')).body.find(t=>t.id===trip).pickupIdentity, expected);
  assert.equal((await call(winner === 'driver' ? 'driver2' : 'driver', `/v1/trips/${trip}`)).status, 404);
  assert.equal((await call(winner, `/v1/trips/${trip}/arrive`, {})).status, 200);
  assert.equal((await call(winner, `/v1/trips/${trip}`)).body.pickupPin, undefined);
  assert.equal((await call('dispatcher', `/v1/trips/${trip}`)).body.pickupPin, undefined);
  const rider = await call('rider', '/v1/trips/active');
  assert.deepEqual(rider.body.trip.pickupIdentity, expected);
  pin = rider.body.trip.pickupPin;
  assert.match(pin, /^\d{4}$/);
});

test('trip chat is private to the active pair and retries send only once', async()=>{
  const path='/v1/trips/'+trip+'/chat';
  const message={id:randomUUID(),message:'I am at the entrance.'};
  const result=await Promise.all([call('rider',path,message),call('rider',path,message)]);
  assert.deepEqual(result.map(item=>item.status),[200,200]);
  assert.equal(result[0].body.length,1);
  assert.equal(result[0].body[0].mine,true);
  const received=await call(winner,path);
  assert.equal(received.body[0].body,message.message);
  assert.equal(received.body[0].mine,false);
  assert.equal((await call('rider2',path)).status,404);
  assert.equal((await call('dispatcher',path)).status,403);
  assert.equal((await call('rider',path,{...message,message:'Different message'})).status,409);
});

test('restricts GPS to the assigned driver and rider, rejecting invalid or outdated fixes', async () => {
  const path = '/v1/trips/' + trip;
  const send = (actor, data) => call(actor, path + '/location', data);
  const fix = { latitude: 6.9, longitude: 80.1, capturedAt: Date.now() - 1000 };
  assert.equal((await send('rider', fix)).status, 403);
  assert.equal((await send(winner === 'driver' ? 'driver2' : 'driver', fix)).status, 404);
  assert.equal((await send(winner, { ...fix, longitude: 181 })).status, 400);
  assert.equal((await send(winner, { ...fix, capturedAt: Date.now() - 31000 })).status, 409);
  assert.equal((await send(winner, { ...fix, capturedAt: Date.now() + 60000 })).status, 409);
  assert.equal((await send(winner, fix)).body.updated, true);
  assert.equal((await send(winner, { ...fix, latitude: 7, capturedAt: fix.capturedAt - 1 })).body.updated, false);
  assert.equal((await call('rider', path)).body.driverLocation.latitude, fix.latitude);
  assert.equal((await call('rider2', path)).status, 404);
  assert.equal((await call('dispatcher', path)).body.driverLocation, undefined);
  await db.query("UPDATE yamu.trip_locations SET captured_at = now() - interval '31 seconds' WHERE trip_id = $1", [trip]);
  assert.equal((await call('rider', path)).body.driverLocation, undefined);
  assert.equal((await send(winner, fix)).body.updated, true);
  assert.equal((await call('rider', '/v1/trips/active')).body.trip.driverLocation.longitude, fix.longitude);
});

test('trip sharing is private, revocable, expiring and closed when the ride ends', async () => {
  const path = '/v1/trips/'+trip+'/sharing';
  const view = token => call(null,'/v1/public/trip-share',{token});
  assert.equal((await call('rider2',path,{action:'create'})).status,404);
  assert.equal((await call(null,path,{action:'create'})).status,401);
  const first=await call('rider',path,{action:'create'});
  assert.equal(first.status,200);
  const token=first.body.token;
  assert.match(token,/^[A-Za-z0-9_-]{43}$/);
  const snapshot=await view(token);
  assert.equal(snapshot.status,200);
  assert.equal(snapshot.body.status,'arrived');
  assert.ok(snapshot.body.position);
  assert.deepEqual(Object.keys(snapshot.body).sort(),['completedStops','dropoff','expiresAt','pickup','position','status','vehicle']);
  assert.equal((await call('rider',path)).body.active,true);
  assert.equal((await call('rider2',path)).status,404);
  const next=(await call('rider',path,{action:'create'})).body.token;
  assert.equal((await view(token)).status,404);
  assert.equal((await view(next)).status,200);
  const driverToken=(await call(winner,path,{action:'create'})).body.token;
  assert.equal((await view(driverToken)).status,200);
  await db.query("UPDATE yamu.trip_locations SET captured_at=now()-interval '31 seconds' WHERE trip_id=$1",[trip]);
  assert.equal((await view(next)).body.position,null);
  await call('rider',path,{action:'revoke'});
  assert.equal((await view(next)).status,404);
  assert.equal((await view(driverToken)).status,200);
  const adminPath='/v1/admin/trips/'+trip+'/sharing';
  assert.equal((await call('rider',adminPath)).status,403);
  assert.equal((await call('staffWithoutMfa',adminPath)).status,403);
  assert.equal((await call('dispatcher',adminPath)).body.shares.length,1);
  assert.equal((await call('dispatcher',adminPath,{})).status,200);
  assert.equal((await view(driverToken)).status,404);
  const expired=(await call('rider',path,{action:'create'})).body.token;
  await db.query("UPDATE yamu.trip_shares SET expires_at=now()-interval '1 second' WHERE trip_id=$1",[trip]);
  assert.equal((await view(expired)).status,404);
  const final=(await call('rider',path,{action:'create'})).body.token;
  assert.equal((await view(final)).status,200);
  globalThis.closedShare=final;
});

test('trusted contacts are private, validated, editable and capped for both roles',async()=>{
  const path='/v1/safety/contacts';
  const save={action:'save',name:'Test contact',phone:'+94700000001'};
  const rider=await call('rider',path,save);assert.equal(rider.status,200);const id=rider.body[0].id;
  assert.deepEqual((await call(winner,path)).body,[]);
  assert.equal((await call('dispatcher',path)).status,403);
  assert.equal((await call('rider2',path,{...save,id})).status,409);
  assert.equal((await call('rider',path,save)).status,409);
  assert.equal((await call('rider',path,{...save,phone:'abc'})).status,400);
  const changed=await call('rider',path,{...save,id,name:'Updated'});assert.equal(changed.body[0].name,'Updated');
  assert.equal((await call(winner,path,save)).status,200);
  await call('rider2',path,{action:'remove',id});assert.equal((await call('rider',path)).body.length,1);
  for(let i=2;i<=5;i++)assert.equal((await call('rider',path,{...save,phone:'+9470000000'+i})).status,200);
  assert.equal((await call('rider',path,{...save,phone:'+94700000006'})).status,409);
  assert.equal((await call('rider',path,{action:'remove',id})).body.length,4);
});

test('SOS is idempotent, records current trip and GPS, and requires MFA dispatcher ownership',async()=>{
  const path='/v1/safety/incident',admin='/v1/admin/safety';
  const data={tripId:trip,requestId:randomUUID(),category:'Unsafe situation',location:{latitude:6.9,longitude:80.1,capturedAt:Date.now()}};
  const [one,two]=await Promise.all([call('rider',path,data),call('rider',path,data)]);
  assert.equal(one.status,200);assert.equal(one.body.id,two.body.id);assert.equal(one.body.tripId,trip);
  assert.equal((await call('rider',path,{...data,requestId:randomUUID()})).body.id,one.body.id);
  assert.equal((await call('rider2',path)).body.incident,null);
  assert.equal((await call(null,path,data)).status,401);
  assert.equal((await call('dispatcher',path,data)).status,403);
  const driver=await call(winner,path,{...data,requestId:randomUUID(),location:{...data.location,capturedAt:Date.now()-60000}});assert.equal(driver.status,200);assert.equal(driver.body.tripId,trip);
  assert.equal((await call('staffWithoutMfa',admin)).status,403);assert.equal((await call('rider',admin)).status,403);
  const queue=(await call('dispatcher',admin)).body.incidents;
  assert.equal(queue.find(i=>i.id===one.body.id).location.latitude,6.9);assert.equal(queue.find(i=>i.id===driver.body.id).location,null);
  assert.equal((await call('dispatcher',admin,{action:'resolve',id:one.body.id,resolution:'Test'})).status,409);
  const claimed=await Promise.all(['dispatcher','dispatcher2'].map(role=>call(role,admin,{action:'acknowledge',id:one.body.id})));assert.deepEqual(claimed.map(r=>r.status).sort(),[200,409]);
  const owner=claimed[0].status===200?'dispatcher':'dispatcher2',other=owner==='dispatcher'?'dispatcher2':'dispatcher';
  assert.ok((await call('rider',path)).body.incident.acknowledgedAt);
  assert.equal((await call(other,admin,{action:'resolve',id:one.body.id,resolution:'Test'})).status,409);
  assert.equal((await call(owner,admin,{action:'resolve',id:one.body.id,resolution:'Staging test resolved'})).status,200);
  assert.ok((await call('rider',path)).body.incident.resolvedAt);
  assert.equal((await call('rider',path,data)).body.id,one.body.id);
  await call('dispatcher',admin,{action:'acknowledge',id:driver.body.id});await call('dispatcher',admin,{action:'resolve',id:driver.body.id,resolution:'Staging driver test resolved'});
});

test('validates PIN, persists attempts and records a single cash receipt on retries', async () => {
  const wrong = pin === '0000' ? '1111' : '0000';
  assert.equal((await call(winner, `/v1/trips/${trip}/start`, { pin: wrong })).status, 409);
  assert.equal((await db.query('SELECT failed_pin_attempts FROM yamu.trips WHERE id = $1', [trip])).rows[0].failed_pin_attempts, 1);
  assert.equal((await call(winner, `/v1/trips/${trip}/start`, { pin })).body.status, 'in_progress');
  const [cancel, ...attempts] = await Promise.all([
    call('rider','/v1/trips/'+trip+'/cancel',{}),
    ...Array.from({length: 4}, () => call(winner, '/v1/trips/'+trip+'/complete', {})),
  ]);
  assert.equal(cancel.status,409);
  assert.ok(attempts.every(item=>item.status===200 && item.body.cashRecordedAt));
  assert.equal(new Set(attempts.map(item=>item.body.cashRecordedAt)).size,1);
  assert.equal((await call('rider','/v1/trips/'+trip)).body.pickupIdentity,undefined);
  assert.ok(attempts.every(item => item.body.status === 'completed'));
  assert.equal((await db.query('SELECT * FROM yamu.cash_receipts WHERE trip_id = $1', [trip])).rowCount, 1);
  assert.equal((await db.query('SELECT * FROM yamu.trip_locations WHERE trip_id = $1', [trip])).rowCount, 0);
  assert.equal((await call(winner, '/v1/trips/' + trip + '/location',
    { latitude: 7, longitude: 80, capturedAt: Date.now() })).status, 409);
  const list = (await call('dispatcher', '/v1/admin/trips')).body;
  assert.equal(list.find(item => item.id === trip).fareMinor, 175000);
  assert.ok(list.find(item => item.id === trip).cashRecordedAt);
});

test('safety preferences are opt-in, policy changes require admin and matching version',async()=>{
  const prefs='/v1/safety/preferences',policy='/v1/admin/safety-policy';
  assert.equal((await call('rider',prefs)).body.checks,false);
  assert.equal((await call('rider',prefs,{checks:true,reminders:true})).body.checks,true);
  assert.equal((await call('rider2',prefs)).body.reminders,false);
  assert.equal((await call('rider',policy)).status,403);
  const version=(await call('dispatcher',policy)).body.version;
  const input={version,checks:false,reminders:false,ratings:false,minutes:7};
  assert.equal((await call('dispatcher',policy,{...input,minutes:2})).status,400);
  assert.equal((await call('dispatcher',policy,input)).status,200);
  assert.equal((await call('dispatcher',policy,input)).status,409);
  assert.equal((await call('rider',prefs)).body.allowChecks,false);
  assert.equal((await call(winner,'/v1/passenger-reviews',{tripId:trip,stars:5})).status,409);
  assert.equal((await call('dispatcher',policy,{version:version+1,checks:true,reminders:true,ratings:true,minutes:5})).status,200);
});

test('only completing driver can review a passenger once and individual ratings stay private',async()=>{
  const path='/v1/passenger-reviews',data={tripId:trip,stars:4};
  assert.equal((await call('rider',path,data)).status,403);
  assert.equal((await call(winner==='driver'?'driver2':'driver',path,data)).status,409);
  assert.equal((await call(winner,path,{...data,stars:0})).status,400);
  const result=await Promise.all([call(winner,path,data),call(winner,path,data)]);
  assert.deepEqual(result.map(r=>r.status),[200,200]);
  assert.equal((await call(winner,path,{...data,stars:1})).status,409);
  for(const role of ['rider',winner]){
    const expected=role===winner?4:undefined;
    assert.equal((await call(role,'/v1/history')).body.items[0].passengerStars,expected);
    assert.equal((await call(role,'/v1/trips/'+trip)).body.passengerStars,expected);
  }
  assert.equal((await call('rider','/v1/safety/preferences')).body.average,null);
  assert.equal((await call('dispatcher','/v1/admin/safety-policy')).body.count,1);
});

test('completed rides invalidate public shares and cannot create new links',async()=>{
  assert.equal((await call(null,'/v1/public/trip-share',{token:globalThis.closedShare})).status,404);
  assert.equal((await call('rider','/v1/trips/'+trip+'/sharing',{action:'create'})).status,404);
});

test('shows the same cash receipt only to the ride participants', async () => {
  const rider = await call('rider', '/v1/receipts');
  const driver = await call(winner, '/v1/receipts');
  assert.equal(rider.status, 200);
  assert.deepEqual(driver.body, rider.body);
  assert.equal(rider.body.length, 1);
  assert.equal(rider.body[0].id, trip);
  assert.equal(rider.body[0].fareMinor, 175000);
  const crm=(await call('dispatcher','/v1/admin/riders')).body.find(row=>row.id===ids.rider);
  assert.equal(Number(crm.spendMinor),rider.body[0].fareMinor);
  assert.ok(rider.body[0].cashRecordedAt);
  assert.deepEqual((await call('rider2', '/v1/receipts')).body, []);
  assert.deepEqual((await call(winner === 'driver' ? 'driver2' : 'driver', '/v1/receipts')).body, []);
  assert.equal((await call('dispatcher', '/v1/receipts')).status, 403);
});

test('ratings require a completed ride and its rider, protect comments and preserve gross receipts', async () => {
  const review = {tripId:trip,stars:4,comment:'Private sample'};
  const rate = (actor,values={}) => call(actor,'/v1/reviews',{...review,...values});
  assert.equal((await rate('rider2')).status,404);
  assert.equal((await rate(winner)).status,403);
  assert.equal((await rate('rider',{stars:6})).status,400);
  assert.equal((await rate('rider',{comment:'x'.repeat(501)})).status,400);
  assert.deepEqual((await Promise.all([rate('rider'),rate('rider')])).map(v=>v.status),[200,200]);
  assert.equal((await rate('rider',{stars:2})).status,409);
  assert.equal((await call('rider','/v1/history')).body.items[0].review.comment,review.comment);
  assert.equal((await call(winner,'/v1/history')).body.items[0].review,null);
  assert.equal((await call('rider','/v1/earnings')).status,403);
  assert.deepEqual((await call(winner,'/v1/earnings')).body,{rides:1,total:175000,today:175000,week:175000,ratings:1,average:4});
  const other = winner==='driver'?'driver2':'driver';
  assert.equal((await call(other,'/v1/earnings')).body.total,0);
  assert.equal((await call('dispatcher','/v1/admin/feedback',{list:'reviews'})).body.items[0].comment,review.comment);
});

test('only the reporting participant and MFA dispatch see a case, and only its owner can resolve it',async()=>{
  const report={tripId:trip,category:'Fare',details:'Example issue'};
  const send=(who)=>call(who,'/v1/support',report);
  const inbox=(list='active')=>call('dispatcher','/v1/admin/feedback',{list});
  const update=(actor,action,id,reply)=>call(actor,'/v1/admin/support',{id,action,reply});
  assert.equal((await send('rider2')).status,404);
  assert.deepEqual((await Promise.all([send('rider'),send('rider')])).map(r=>r.status),[200,200]);
  assert.equal((await call(winner,'/v1/history')).body.items[0].issue,null);
  for (const who of ['staffWithoutMfa','rider',winner]) assert.equal((await call(who,'/v1/admin/feedback',{list:'active'})).status,403);
  const list=(await inbox()).body.items;
  assert.equal(list.length,1);
  const id=list[0].id;
  assert.equal((await update('dispatcher','resolve',id,'Closed')).status,409);
  const staff=['dispatcher','dispatcher2'];
  const race=await Promise.all(staff.map(who=>update(who,'claim',id)));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const owner=staff[race.findIndex(r=>r.status===200)];
  assert.equal((await update(staff.find(who=>who!==owner),'resolve',id,'Not mine')).status,409);
  assert.equal((await update(owner,'resolve',id,'Checked sample')).status,200);
  assert.equal((await update(owner,'resolve',id,'Overwrite')).status,409);
  assert.equal((await inbox()).body.items.length,0);
  assert.equal((await inbox('resolved')).body.items[0].reply,'Checked sample');
  assert.equal((await call('rider','/v1/history')).body.items[0].issue.reply,'Checked sample');
  assert.equal((await send(winner)).body.status,'Open');
  assert.equal((await call(winner,'/v1/history')).body.items[0].issue.reply,null);
});

test('rejects expired offers and locks pickup after five incorrect PINs', async () => {
  const quoteId = await makeQuote('rider');
  const { body: newTrip } = await call('rider', '/v1/trips', { quoteId });
  const first = await call('dispatcher', `/v1/admin/trips/${newTrip.id}/offers`, { driverId: ids[winner] });
  await db.query("UPDATE yamu.offers SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [first.body.id]);
  assert.equal((await call(winner, `/v1/offers/${first.body.id}/accept`, {})).status, 409);
  const second = await call('dispatcher', `/v1/admin/trips/${newTrip.id}/offers`, { driverId: ids[winner] });
  assert.equal((await call(winner, `/v1/offers/${second.body.id}/accept`, {})).status, 200);
  assert.equal((await call(winner, `/v1/trips/${newTrip.id}/arrive`, {})).status, 200);
  assert.equal((await call(winner, '/v1/trips/' + newTrip.id + '/location',
    { latitude: 7, longitude: 80, capturedAt: Date.now() })).status, 200);
  const correct = (await call('rider', `/v1/trips/${newTrip.id}`)).body.pickupPin;
  for (let i = 0; i < 5; i++) {
    assert.equal((await call(winner, `/v1/trips/${newTrip.id}/start`, { pin: correct === '0000' ? '1111' : '0000' })).status, 409);
  }
  assert.equal((await call(winner, `/v1/trips/${newTrip.id}/start`, { pin: correct })).status, 409);
  assert.equal((await call('rider', `/v1/trips/${newTrip.id}`)).body.pickupPin, undefined);
  assert.equal((await call('dispatcher', `/v1/trips/${newTrip.id}/cancel`, {})).body.status, 'cancelled');
  assert.equal((await db.query('SELECT * FROM yamu.trip_locations WHERE trip_id = $1', [newTrip.id])).rowCount, 0);
});

test('automatic offers require configured routes and fresh nearby drivers, with manual fallback', async () => {
  const mode = '/v1/admin/matching';
  const setting = { routeId, enabled: true };
  const presence = '/v1/drivers/me/presence';
  const point = { latitude: 7, longitude: 81, capturedAt: Date.now() };
  assert.equal((await call('driver', mode, setting)).status, 403);
  assert.equal((await call('staffWithoutMfa', mode, setting)).status, 403);
  assert.equal((await call('dispatcher', mode, setting)).status, 409);
  assert.equal((await call('rider', presence, { point })).status, 403);
  await db.query('UPDATE yamu.service_routes SET pickup_lat=7, pickup_lon=81 WHERE id=$1', [routeId]);
  assert.equal((await call('dispatcher', mode, setting)).status, 200);
  const report = async (driver, latitude) => {
    const result = await call(driver, presence, { point: { ...point, latitude, capturedAt: Date.now() } });
    assert.equal(result.body.online, true);
  };
  const check = async expected => {
    const booking = await call('rider', '/v1/trips', { quoteId: await makeQuote('rider') });
    assert.equal(booking.status, 200);
    const id = booking.body.id;
    const offers = await db.query('SELECT driver_id FROM yamu.offers WHERE trip_id=$1', [id]);
    assert.deepEqual(offers.rows.map(row => row.driver_id), expected ? [ids[expected]] : []);
    assert.equal((await call('rider', '/v1/trips/' + id + '/cancel', {})).status, 200);
  };
  await report('driver', 7.01);
  await report('driver2', 7.002);
  await check('driver2');
  await db.query("UPDATE yamu.driver_presence SET captured_at=now()-interval '1 minute' WHERE driver_id=$1", [ids.driver2]);
  await check('driver');
  await report('driver', 7.2);
  await check(null);
  await report('driver', 7);
  assert.equal((await call('driver', presence, { point: null })).body.online, false);
  await check(null);
  await report('driver2', 7);
  assert.equal((await call('dispatcher', mode, { ...setting, enabled: false })).status, 200);
  await check(null);
  await call('driver2', presence, { point: null });
});

test('driver release keeps the booking, isolates the old assignment and dispatches a replacement once',async()=>{
  const mode=enabled=>call('dispatcher','/v1/admin/matching',{routeId,enabled});
  await mode(true);
  const presence=(who,latitude)=>call(who,'/v1/drivers/me/presence',{point:{latitude,longitude:81,capturedAt:Date.now()}});
  await presence('driver',7.001);
  const ride=(await call('rider','/v1/trips',{quoteId:await makeQuote('rider')})).body;
  const path='/v1/trips/'+ride.id;
  const offers=async who=>(await call(who,'/v1/drivers/me/offers')).body.filter(o=>o.tripId===ride.id);
  const accept=(who,offer)=>call(who,'/v1/offers/'+offer.id+'/accept',{});
  const original=(await offers('driver'))[0];
  assert.ok(original);
  await presence('driver2',7.002);
  const oldOffer=(await call('dispatcher','/v1/admin/trips/'+ride.id+'/offers',{driverId:ids.driver2})).body;
  const assigned=await accept('driver',original);
  assert.equal(assigned.status,200);
  const release=(who,version)=>call(who,path+'/release',{reason:'vehicle',version});
  assert.equal((await release('driver2',assigned.body.version)).status,404);
  assert.equal((await release('rider',assigned.body.version)).status,403);
  const message={id:randomUUID(),message:'First driver only'};
  assert.equal((await call('rider',path+'/chat',message)).status,200);
  const link=(await call('driver',path+'/sharing',{action:'create'})).body.token;
  await call('driver',path+'/location',{latitude:7,longitude:81,capturedAt:Date.now()});
  const arrival=(await call('driver',path+'/arrive',{})).body;
  assert.equal((await release('driver',assigned.body.version)).status,409);
  const retry=()=>release('driver',arrival.version);
  const results=await Promise.all([retry(),retry()]);
  assert.deepEqual(results.map(r=>r.status),[200,200],JSON.stringify(results));
  const rider=async()=>(await call('rider',path)).body;
  const waiting=await rider();
  assert.equal(waiting.status,'requested');
  assert.equal(waiting.dispatchRound,1);
  assert.equal(waiting.fareMinor,ride.fareMinor);
  assert.equal(waiting.cancellationMinor,0);
  for(const key of ['pickupIdentity','driverLocation','pickupPin','arrivedAt','releases'])assert.equal(waiting[key],undefined,key);
  assert.equal((await call('driver',path)).status,404);
  await presence('driver',7);
  assert.deepEqual(await offers('driver'),[]);
  assert.equal((await call('dispatcher','/v1/admin/trips/'+ride.id+'/offers',{driverId:ids.driver})).status,409);
  assert.equal((await accept('driver',original)).status,409);
  assert.equal((await accept('driver2',oldOffer)).status,409);
  const next=await offers('driver2');
  assert.equal(next.length,1);
  assert.equal((await accept('driver2',next[0])).status,200);
  assert.equal((await retry()).status,200);
  assert.equal((await rider()).status,'assigned');
  assert.equal((await call('driver',path+'/chat')).status,404);
  assert.deepEqual((await call('driver2',path+'/chat')).body,[]);
  assert.equal((await call('rider',path+'/chat',{...message,id:randomUUID()})).status,409);
  assert.equal((await call('rider',path+'/chat',{id:randomUUID(),message:'New pickup',dispatchRound:1})).status,200);
  assert.equal((await call('driver2',path+'/chat')).body[0].body,'New pickup');
  assert.equal((await call(null,'/v1/public/trip-share',{token:link})).status,404);
  const admin=(await call('dispatcher','/v1/admin/trips')).body.find(t=>t.id===ride.id);
  assert.deepEqual(admin.releases.map(r=>r.reason),['vehicle']);
  await call('driver2',path+'/arrive',{});
  const started=await call('driver2',path+'/start',{pin:(await rider()).pickupPin});
  assert.equal(started.status,200);
  assert.equal((await release('driver2',started.body.version)).status,409);
  assert.equal((await call('driver2',path+'/complete',{})).body.fareMinor,ride.fareMinor);
  await mode(false);
  await call('driver','/v1/drivers/me/presence',{point:null});
});

test('simultaneous requests do not double-offer a single nearby driver', async () => {
  const mode = '/v1/admin/matching';
  assert.equal((await call('dispatcher', mode, { routeId, enabled: true })).status, 200);
  const point = { latitude: 7, longitude: 81, capturedAt: Date.now() };
  assert.equal((await call('driver', '/v1/drivers/me/presence', { point })).body.online, true);
  const riders = ['rider', 'rider2'];
  const quotes = await Promise.all(riders.map(makeQuote));
  const rides = await Promise.all(riders.map((actor, i) => call(actor, '/v1/trips', { quoteId: quotes[i] })));
  assert.deepEqual(rides.map(row => row.status), [200, 200]);
  const offered = await db.query('SELECT driver_id FROM yamu.offers WHERE trip_id = ANY($1::uuid[])',
    [rides.map(row => row.body.id)]);
  assert.deepEqual(offered.rows, [{ driver_id: ids.driver }]);
  for (const ride of rides) await call('dispatcher', '/v1/trips/' + ride.body.id + '/cancel', {});
  await call('driver', '/v1/drivers/me/presence', { point: null });
  await call('dispatcher', mode, { routeId, enabled: false });
});

test('simultaneous dispatchers cannot reserve one driver for different waiting trips', async()=>{
  const rides=await Promise.all(['rider','rider2'].map(async rider=>{
    const result=await call(rider,'/v1/trips',{quoteId:await makeQuote(rider)});
    assert.equal(result.status,200);
    return result.body.id;
  }));
  const offer=i=>call(i?'dispatcher2':'dispatcher','/v1/admin/trips/'+rides[i]+'/offers',{driverId:ids.driver});
  try {
    const results=await Promise.all([offer(0),offer(1)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const winner=results.findIndex(r=>r.status===200);
    assert.equal((await offer(winner)).body.id,results[winner].body.id);
    assert.equal((await call('driver','/v1/drivers/me/offers')).body.length,1);
    assert.equal((await call('dispatcher','/v1/trips/'+rides[winner]+'/cancel',{})).status,200);
    assert.equal((await offer(1-winner)).status,200);
  } finally {
    for(const id of rides)await call('dispatcher','/v1/trips/'+id+'/cancel',{});
  }
});

test('maps usage is dispatcher-only and concurrent quota reservations cannot exceed the limit', async()=>{
  const path='/v1/admin/google-maps-usage';
  assert.equal((await call('rider',path)).status,403);
  assert.equal((await call('staffWithoutMfa',path)).status,403);
  await db.query("INSERT INTO yamu.google_maps_usage(day,service,requests) VALUES ((now() AT TIME ZONE 'America/Los_Angeles')::date,'routes',24)");
  const connections=Array.from({length:4},()=>new pg.Client({connectionString:database}));
  await Promise.all(connections.map(c=>c.connect()));
  try {
    const results=await Promise.all(connections.map(c=>c.query("INSERT INTO yamu.google_maps_usage(day,service,requests) VALUES ((now() AT TIME ZONE 'America/Los_Angeles')::date,'routes',1) ON CONFLICT(day,service) DO UPDATE SET requests=yamu.google_maps_usage.requests+1 WHERE yamu.google_maps_usage.requests<25 RETURNING requests")));
    assert.equal(results.filter(r=>r.rowCount===1).length,1);
    const usage=(await call('dispatcher',path)).body;
    assert.equal(usage.today,25);
    assert.equal(usage.geocoding.today,0);
    assert.equal(usage.monthlyLimit,775);
  } finally { await Promise.all(connections.map(c=>c.end())); }
});

test('map pricing checks area, role, distance, frozen rates and selected pickup matching', async () => {
  const settings = '/v1/admin/map-settings';
  const tariff = {routeId, enabled:true, radiusKm:15, baseLkr:200, kmLkr:92};
  const pickup = {latitude:7.08,longitude:81};
  const pins = {routeId,pickup,dropoff:{latitude:7.09,longitude:81}};
  const quote = body => call('rider','/v1/map-quotes',body);
  assert.equal((await quote(pins)).status,409);
  assert.equal((await call('rider',settings,tariff)).status,403);
  assert.equal((await call('staffWithoutMfa',settings,tariff)).status,403);
  assert.equal((await call('dispatcher',settings,{...tariff,kmLkr:-1})).status,400);
  assert.equal((await call('dispatcher',settings,tariff)).status,200);
  assert.equal((await call('driver','/v1/map-quotes',pins)).status,403);
  assert.equal((await quote({...pins,fareMinor:1})).status,400);
  assert.equal((await quote({...pins,dropoff:pickup})).status,400);
  assert.equal((await quote({...pins,dropoff:{latitude:8,longitude:81}})).status,400);
  assert.equal((await quote({...pins,pickup:{latitude:8,longitude:81}})).status,400);
  assert.equal((await call('rider','/v1/drivers/me/map-center')).status,403);
  assert.deepEqual((await call('driver','/v1/drivers/me/map-center')).body,{center:{latitude:7,longitude:81}});
  const compare={...pins,compare:true};
  await db.query("INSERT INTO yamu.request_windows VALUES ($1,'maps',now(),30)",[ids.rider]);
  assert.equal((await call('rider','/v1/map-preview',pins)).status,429);
  await db.query("DELETE FROM yamu.request_windows WHERE operation='maps'");
  const exhausted=await quote(compare);
  assert.equal(exhausted.status,409);
  assert.equal(exhausted.body.code,'ROAD_LIMIT');
  await db.query("DELETE FROM yamu.google_maps_usage WHERE service='routes'");
  const single=await quote(compare);
  assert.equal(single.body.length,1);
  await db.query("UPDATE yamu.vehicle_categories SET enabled=true WHERE code='xl'");
  const batch=await quote(compare);
  assert.deepEqual(batch.body.map(q=>[q.categoryCode,q.fareMinor,q.durationSeconds]),[['standard',30230,300],['xl',45346,300]]);
  assert.equal((await call('dispatcher','/v1/admin/google-maps-usage')).body.today,1);
  await db.query("UPDATE yamu.vehicle_categories SET enabled=false WHERE code='xl'");
  assert.equal((await call('rider','/v1/trips',{quoteId:batch.body[1].id})).status,409);
  const original = await quote(pins);
  assert.equal(original.status,201);
  assert.equal(original.body.meters,1112);
  assert.equal(original.body.fareMinor,30230);
  await call('dispatcher',settings,{...tariff,baseLkr:300});
  assert.equal((await quote(pins)).body.fareMinor,40230);
  await call('dispatcher','/v1/admin/matching',{routeId,enabled:true});
  await call('driver','/v1/drivers/me/presence',{point:{...pickup,capturedAt:Date.now()}});
  const booking = await call('rider','/v1/trips',{quoteId:original.body.id});
  assert.equal(booking.body.fareMinor,30230);
  assert.deepEqual(booking.body.mapDetails.pickup,pickup);
  const offers = (await call('driver','/v1/drivers/me/offers')).body;
  assert.equal(offers.length,1);
  assert.equal(offers[0].tripId,booking.body.id);
  await call('rider','/v1/trips/'+booking.body.id+'/cancel',{});
  await call('driver','/v1/drivers/me/presence',{point:null});
  const pending = await quote(pins);
  await call('dispatcher',settings,{...tariff,enabled:false});
  assert.equal((await call('rider','/v1/trips',{quoteId:pending.body.id})).status,409);
});

test('ordered stops, completed-stop gates and route revision ownership/version checks',async()=>{
  const tariff={routeId,enabled:true,radiusKm:15,baseLkr:200,kmLkr:92};
  await call('dispatcher','/v1/admin/map-settings',tariff);
  const pickup={latitude:7,longitude:81},stop={latitude:7.01,longitude:81},dropoff={latitude:7.02,longitude:81};
  const pins={routeId,pickup,dropoff,stops:[stop]};
  assert.equal((await call('rider','/v1/map-quotes',{...pins,stops:[pickup]})).status,400);
  const quote=(await call('rider','/v1/map-quotes',pins)).body;
  const trip=(await call('rider','/v1/trips',{quoteId:quote.id})).body;
  const path='/v1/trips/'+trip.id;
  assert.deepEqual(trip.mapDetails.stops,[stop]);
  const offer=(await call('dispatcher','/v1/admin/trips/'+trip.id+'/offers',{driverId:ids.driver})).body;
  const assigned=(await call('driver','/v1/offers/'+offer.id+'/accept',{})).body;
  const estimate=await call('rider',path+'/route-preview',{dropoff:{latitude:7.03,longitude:81},stops:[stop],version:assigned.version});
  assert.equal(estimate.body.dropoff,'Museum entrance');
  assert.ok(estimate.body.encodedPolyline);
  const revision=randomUUID();
  const revised={...trip.mapDetails,dropoff:{latitude:7.03,longitude:81},meters:3336,fareMinor:50691};
  await db.query("INSERT INTO yamu.route_revisions(id,trip_id,actor_id,base_version,details,fare_minor,dropoff) VALUES($1,$2,$3,$4,$5,$6,$7)",[revision,trip.id,ids.rider,assigned.version,revised,50691,estimate.body.dropoff]);
  assert.equal((await call('rider2',path+'/route-confirm',{revision})).status,404);
  const changes=await Promise.all([call('rider',path+'/route-confirm',{revision}),call('rider',path+'/route-confirm',{revision})]);
  assert.deepEqual(changes.map(x=>x.status),[200,200]);
  assert.equal(changes[0].body.version,changes[1].body.version);
  assert.equal((await call('rider','/v1/places/'+routeId)).body.recent[0].addressLabel,'Museum entrance');
  assert.equal((await call('driver',path)).body.fareMinor,50691);
  await call('driver',path+'/arrive',{});
  const pin=(await call('rider',path)).body.pickupPin;
  const started=(await call('driver',path+'/start',{pin})).body;
  assert.equal((await call('driver',path+'/complete',{})).status,409);
  assert.equal((await call('driver',path+'/stop-complete',{version:started.version-1})).status,409);
  const completion=await call('driver',path+'/stop-complete',{version:started.version});
  assert.equal(completion.body.completedStops,1);
  const invalid=await call('rider',path+'/route-preview',{version:completion.body.version,dropoff,stops:[]});
  assert.equal(invalid.status,409);
  const end=await call('driver',path+'/complete',{});
  assert.equal(end.body.fareMinor,50691);
  assert.ok(end.body.cashRecordedAt);
  await call('dispatcher','/v1/admin/map-settings',{...tariff,enabled:false});
});

test('late drivers race for one waiting ride, then an expired offer goes to a different driver', async () => {
  const report = driver => call(driver, '/v1/drivers/me/presence',
    { point: { latitude: 7, longitude: 81, capturedAt: Date.now() } });
  const matching = enabled => call('dispatcher', '/v1/admin/matching', { routeId, enabled });
  const book = async () => (await call('rider', '/v1/trips', { quoteId: await makeQuote('rider') })).body.id;
  const cancel = id => call('rider', '/v1/trips/' + id + '/cancel', {});
  const offers = async id => (await db.query('SELECT driver_id FROM yamu.offers WHERE trip_id=$1', [id])).rows;
  await matching(true);
  const id = await book();
  assert.deepEqual(await offers(id), []);
  const responses = await Promise.all(['driver', 'driver2'].map(report));
  assert.deepEqual(responses.map(r => r.body.online), [true, true]);
  const first = await offers(id);
  assert.equal(first.length, 1);
  const original = first[0].driver_id === ids.driver ? 'driver' : 'driver2';
  const other = original === 'driver' ? 'driver2' : 'driver';
  await report(other);
  assert.equal((await offers(id)).length, 1);
  await db.query("UPDATE yamu.offers SET expires_at=now()-interval '1 second' WHERE trip_id=$1", [id]);
  await report(original);
  assert.equal((await offers(id)).length, 1);
  await matching(false);
  await report(other);
  assert.equal((await offers(id)).length, 1);
  await matching(true);
  await report(other);
  assert.deepEqual(new Set((await offers(id)).map(o => o.driver_id)), new Set([ids.driver, ids.driver2]));
  await cancel(id);
  await matching(false);
  const old = await book();
  await db.query("UPDATE yamu.trips SET updated_at=now()-interval '6 minutes' WHERE id=$1", [old]);
  await matching(true);
  await report(other);
  assert.deepEqual(await offers(old), []);
  await cancel(old);
  for (const driver of ['driver', 'driver2']) await call(driver, '/v1/drivers/me/presence', { point: null });
});

test('rider cancellation after assignment clears GPS and frees both parties for another booking', async () => {
  const presence = '/v1/drivers/me/presence';
  const point = () => ({ latitude: 7, longitude: 81, capturedAt: Date.now() });
  await db.query('UPDATE yamu.service_routes SET pickup_lat=7, pickup_lon=81 WHERE id=$1', [routeId]);
  await call('dispatcher', '/v1/admin/matching', { routeId, enabled: true });
  const assign = async () => {
    assert.equal((await call('driver', presence, { point: point() })).body.online, true);
    const ride = await call('rider', '/v1/trips', { quoteId: await makeQuote('rider') });
    assert.equal(ride.status, 200);
    const offers = (await call('driver', '/v1/drivers/me/offers')).body;
    const offer = offers.find(item => item.tripId === ride.body.id);
    assert.ok(offer);
    assert.equal((await call('driver', '/v1/offers/' + offer.id + '/accept', {})).body.status, 'assigned');
    return '/v1/trips/' + ride.body.id;
  };
  const path = await assign();
  assert.equal((await call('driver', path + '/location', point())).body.updated, true);
  assert.equal((await call('rider', path)).body.driverLocation.latitude, 7);
  const cancel = () => call('rider', path + '/cancel', {});
  const [first, retry] = await Promise.all([cancel(), cancel()]);
  assert.equal(first.body.status, 'cancelled');
  assert.equal(first.body.version, retry.body.version);
  assert.equal((await call('driver', path + '/arrive', {})).status, 409);
  assert.equal((await call('driver', path + '/location', point())).status, 409);
  for (const actor of ['rider', 'driver', 'dispatcher']) {
    const result = (await call(actor, path)).body;
    assert.equal(result.pickupIdentity, undefined);
    assert.equal(result.status, 'cancelled');
    assert.equal(result.driverLocation, undefined);
    assert.equal(result.cashRecordedAt, null);
  }
  for (const actor of ['rider', 'driver']) {
    assert.equal((await call(actor, '/v1/trips/active')).body.trip, null);
  }
  const next = await assign();
  assert.notEqual(next, path);
  assert.equal((await call('rider', next + '/cancel', {})).body.status, 'cancelled');
  await call('dispatcher', '/v1/admin/matching', { routeId, enabled: false });
});

test('decline hands off once, blocks reassignment to the same driver and preserves the cancellation reason', async () => {
  await call('dispatcher','/v1/admin/matching',{routeId,enabled:true});
  for (const driver of ['driver','driver2']) {
    await call(driver,'/v1/drivers/me/presence',{point:{latitude:7,longitude:81,capturedAt:Date.now()}});
  }
  const ride = (await call('rider','/v1/trips',{quoteId:await makeQuote('rider')})).body;
  assert.ok(Date.parse(ride.searchUntil) > Date.parse(ride.serverTime));
  const path = '/v1/trips/'+ride.id;
  const offers = async who => (await call(who,'/v1/drivers/me/offers')).body;
  const first = (await offers('driver')).length ? 'driver' : 'driver2';
  const other = first === 'driver' ? 'driver2' : 'driver';
  const [offer] = await offers(first);
  assert.ok(Date.parse(offer.expiresAt) - Date.parse(offer.serverTime) <= 45000);
  const respond = (who,action) => call(who,'/v1/offers/'+offer.id+'/'+action,{});
  assert.equal((await respond(other,'decline')).status,404);
  assert.equal((await respond('rider','decline')).status,403);
  assert.deepEqual((await Promise.all([1,2].map(()=>respond(first,'decline')))).map(r=>r.status),[200,200]);
  assert.equal((await respond(first,'accept')).status,409);
  assert.equal((await call('dispatcher','/v1/admin/trips/'+ride.id+'/offers',{driverId:ids[first]})).status,409);
  assert.deepEqual(await offers(first),[]);
  const queued = (await call('dispatcher','/v1/admin/trips')).body.find(t=>t.id===ride.id);
  assert.deepEqual(queued.declinedDrivers,[{id:ids[first], name:first}]);
  assert.equal((await call('rider',path)).body.declinedDrivers,undefined);
  const next = await offers(other);
  assert.equal(next.length,1);
  assert.equal(next[0].tripId,ride.id);
  const race = await Promise.all(['accept','decline'].map(action=>call(other,'/v1/offers/'+next[0].id+'/'+action,{})));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  assert.equal((await call('rider',path+'/cancel',{reason:'No driver available'})).status,400);
  assert.equal((await call('rider',path+'/cancel',{reason:'Wrong pickup'})).body.cancellationReason,'Wrong pickup');
  assert.equal((await call('rider',path+'/cancel',{reason:'Other'})).body.cancellationReason,'Wrong pickup');
  assert.equal((await call('dispatcher',path)).body.cancellationReason,'Wrong pickup');
  await call('dispatcher','/v1/admin/matching',{routeId,enabled:false});
  for (const driver of ['driver','driver2']) await call(driver,'/v1/drivers/me/presence',{point:null});
});

test('search timeout caps the last offer, rejects late acceptance and releases rider once', async () => {
  const book = async () => (await call('rider','/v1/trips',{quoteId:await makeQuote('rider')})).body;
  const ride = await book();
  const path = '/v1/trips/'+ride.id;
  await db.query("UPDATE yamu.trips SET updated_at=now()-interval '290 seconds' WHERE id=$1",[ride.id]);
  const send = () => call('dispatcher','/v1/admin/trips/'+ride.id+'/offers',{driverId:ids.driver});
  const offer = (await send()).body;
  assert.ok(Date.parse(offer.expiresAt) < Date.now()+11000);
  await db.query("UPDATE yamu.trips SET updated_at=now()-interval '301 seconds' WHERE id=$1",[ride.id]);
  assert.equal((await call('driver','/v1/offers/'+offer.id+'/accept',{})).status,409);
  assert.deepEqual((await call('driver','/v1/drivers/me/offers')).body,[]);
  const reads = await Promise.all(['dispatcher','rider'].map(role=>call(role,path)));
  for (const read of reads) {
    assert.equal(read.body.status,'cancelled');
    assert.equal(read.body.cancellationReason,'No driver available');
  }
  await db.query('INSERT INTO yamu.trip_payments(trip_id,rider_id,amount_minor) VALUES($1,$2,10000)',[ride.id,ids.rider]);
  await db.query("UPDATE yamu.trip_payments SET status='failed' WHERE trip_id=$1",[ride.id]);
  const alerts=(await call('dispatcher','/v1/admin/operations')).body.incidents;
  for(const kind of ['booking','payment'])assert.ok(alerts.some(i=>i.kind===kind&&i.state==='open'));
  await db.query('DELETE FROM yamu.trip_payments WHERE trip_id=$1',[ride.id]);
  assert.equal((await send()).status,409);
  const events = await db.query("SELECT actor_id FROM yamu.trip_events WHERE trip_id=$1 AND status='cancelled'",[ride.id]);
  assert.deepEqual(events.rows,[{actor_id:null}]);
  assert.equal((await call('rider','/v1/trips/active')).body.trip,null);
  const again = await book();
  assert.equal(again.status,'requested');
  await call('rider','/v1/trips/'+again.id+'/cancel',{});
});

test('reservations enforce roles, pickup window, quote ownership, spacing and idempotency',async()=>{
  await db.query('UPDATE yamu.service_routes SET auto_offer=true,pickup_lat=7,pickup_lon=81 WHERE id=$1',[routeId]);
  const url='/v1/schedules', admin='/v1/admin/schedules';
  const quote=(await call('rider','/v1/quotes',{routeId})).body;
  assert.equal(quote.schedule.leadMinutes,15);
  const pickupAt=new Date(Date.now()+3600000).toISOString();
  const body={quoteId:quote.id,pickupAt};
  for (const role of ['rider','driver','staffWithoutMfa']) assert.equal((await call(role,admin)).status,403);
  assert.equal((await call('driver',url,body)).status,403);
  assert.equal((await call('rider2',url,body)).status,409);
  for (const minutes of [5,12000]) assert.equal((await call('rider',url,{...body,pickupAt:new Date(Date.now()+minutes*60000).toISOString()})).status,409);
  const results=await Promise.all([call('rider',url,body),call('rider',url,body)]);
  assert.deepEqual(results.map(x=>x.status),[201,201]);
  assert.equal(results[1].body.length,1);
  const id=results[0].body[0].id;
  assert.equal((await call('rider','/v1/trips',{quoteId:quote.id})).status,409);
  assert.equal((await call('rider2',url)).body.length,0);
  assert.equal((await call('rider2',url+'/'+id+'/cancel',{})).status,409);
  assert.equal((await call('rider',url,{quoteId:await makeQuote('rider'),pickupAt})).status,409);
  assert.equal((await call('dispatcher',admin,{action:'dispatch',id})).status,409);
  assert.equal((await db.query('SELECT yamu.dispatch_due() AS n')).rows[0].n,0);
  assert.equal((await call('rider',url+'/'+id+'/cancel',{})).body.length,0);
});

test('scheduled map rides remember the destination once without changing favourites',async()=>{
  await db.query('UPDATE yamu.service_routes SET map_enabled=true WHERE id=$1',[routeId]);
  const q=await call('rider','/v1/map-quotes',{routeId,pickup:{latitude:7,longitude:81},dropoff:{latitude:7.006,longitude:81},dropoffLabel:'Town Hall'});
  const body={quoteId:q.body.id,pickupAt:new Date(Date.now()+3600000).toISOString()};
  const result=await call('rider','/v1/schedules',body);
  assert.equal(result.status,201);
  assert.equal((await call('rider','/v1/schedules',body)).status,201);
  const list=(await call('rider','/v1/places/'+routeId)).body;
  assert.equal(list.recent.filter(item=>item.addressLabel==='Town Hall').length,1);
  await call('rider','/v1/schedules/'+result.body[0].id+'/cancel',{});
});

test('paused schedules preserve reservations, concurrent workers offer once at original fare after quote expiry',async()=>{
  const url='/v1/schedules', admin='/v1/admin/schedules';
  const quote=(await call('rider','/v1/quotes',{routeId})).body;
  const pickupAt=new Date(Date.now()+3600000).toISOString();
  const id=(await call('rider',url,{quoteId:quote.id,pickupAt})).body[0].id;
  const policy={action:'policy',routeId,enabled:false,leadMinutes:30,horizonDays:3};
  assert.equal((await call('dispatcher',admin,policy)).body.items[0].id,id);
  assert.equal((await call('rider',url,{quoteId:await makeQuote('rider'),pickupAt:new Date(Date.now()+86400000).toISOString()})).status,409);
  await db.query("UPDATE yamu.quotes SET expires_at=now()-interval '1 minute' WHERE id=$1",[quote.id]);
  await db.query("UPDATE yamu.scheduled_rides SET pickup_at=now()+interval '4 minutes' WHERE id=$1",[id]);
  await db.query('DELETE FROM yamu.driver_presence');
  await call('driver','/v1/drivers/me/presence',{point:{latitude:7,longitude:81,capturedAt:Date.now()}});
  await Promise.all([db.query('SELECT yamu.dispatch_due()'),call('dispatcher',admin,{action:'dispatch',id})]);
  const offers=(await call('driver','/v1/drivers/me/offers')).body;
  assert.equal(offers.length,1);
  assert.equal(offers[0].fareMinor,quote.fareMinor);
  const trip=(await call('driver','/v1/offers/'+offers[0].id+'/accept',{})).body;
  assert.ok(trip.pickupAt);
  assert.equal(trip.pickupAt,offers[0].pickupAt);
  assert.equal((await call('rider','/v1/trips/active')).body.trip.id,trip.id);
  await call('rider','/v1/trips/'+trip.id+'/cancel',{reason:'Plans changed'});
  await call('dispatcher',admin,{...policy,enabled:true});
  await db.query('DELETE FROM yamu.driver_presence');
});

test('admin cancellation, missed windows, conflicting active trips and no driver produce visible outcomes',async()=>{
  const url='/v1/schedules',admin='/v1/admin/schedules';
  async function create(minutes=4){
    const body={quoteId:await makeQuote('rider'),pickupAt:new Date(Date.now()+3600000).toISOString()};
    const id=(await call('rider',url,body)).body[0].id;
    await db.query('UPDATE yamu.scheduled_rides SET pickup_at=now()+make_interval(mins=>$2) WHERE id=$1',[id,minutes]);
    return id;
  }
  const id=await create();
  assert.equal((await call('dispatcher',admin,{action:'cancel',id,reason:'Service paused'})).status,200);
  assert.ok((await call('rider',url)).body.some(x=>x.reason==='Service paused'));
  await create(-1);
  await db.query('SELECT yamu.dispatch_due()');
  assert.ok((await call('rider',url)).body.some(x=>x.reason==='Pickup time passed'));
  await create();
  const trip=(await call('rider','/v1/trips',{quoteId:await makeQuote('rider')})).body;
  await db.query('SELECT yamu.dispatch_due()');
  assert.ok((await call('rider',url)).body.some(x=>x.reason==='Another ride is active'));
  await call('rider','/v1/trips/'+trip.id+'/cancel',{});
  const last=await create();
  assert.equal((await call('dispatcher',admin,{action:'dispatch',id:last})).status,200);
  await db.query("UPDATE yamu.trips SET updated_at=now()-interval '6 minutes' WHERE status='requested'");
  await db.query('SELECT yamu.dispatch_due()');
  assert.ok((await call('rider',url)).body.some(x=>x.reason==='No driver available'));
  await db.query('UPDATE yamu.service_routes SET auto_offer=false WHERE id=$1',[routeId]);
});

test('dispatch and cancellation serialize and prevent an orphan trip',async()=>{
  await db.query('UPDATE yamu.service_routes SET auto_offer=true WHERE id=$1',[routeId]);
  const quoteId=await makeQuote('rider');
  const pickupAt=new Date(Date.now()+7200000).toISOString();
  const id=(await call('rider','/v1/schedules',{quoteId,pickupAt})).body[0].id;
  await db.query("UPDATE yamu.scheduled_rides SET pickup_at=now()+interval '4 minutes' WHERE id=$1",[id]);
  const [cancel,dispatch]=await Promise.all([
    call('rider','/v1/schedules/'+id+'/cancel',{}),
    call('dispatcher','/v1/admin/schedules',{action:'dispatch',id}),
  ]);
  assert.deepEqual([cancel.status,dispatch.status].sort(),[200,409]);
  const trips=await db.query('SELECT id FROM yamu.trips WHERE quote_id=$1',[quoteId]);
  assert.equal(trips.rowCount,dispatch.status===200 ? 1 : 0);
  if (trips.rowCount) await call('rider','/v1/trips/'+trips.rows[0].id+'/cancel',{});
  await db.query('UPDATE yamu.service_routes SET auto_offer=false WHERE id=$1',[routeId]);
});

test('expired and consumed fares cannot be reserved, concurrent immediate and advance intent have one winner',async()=>{
  await db.query('UPDATE yamu.service_routes SET auto_offer=true WHERE id=$1',[routeId]);
  const pickupAt=new Date(Date.now()+7200000).toISOString();
  const expired=await makeQuote('rider');
  await db.query("UPDATE yamu.quotes SET expires_at=now()-interval '1 minute' WHERE id=$1",[expired]);
  assert.equal((await call('rider','/v1/schedules',{quoteId:expired,pickupAt})).status,409);
  const quoteId=await makeQuote('rider');
  const [now,later]=await Promise.all([
    call('rider','/v1/trips',{quoteId}),call('rider','/v1/schedules',{quoteId,pickupAt}),
  ]);
  assert.deepEqual([now.status,later.status].sort(),[201,409]);
  if (now.status===201) await call('rider','/v1/trips/'+now.body.id+'/cancel',{});
  else await call('rider','/v1/schedules/'+later.body[0].id+'/cancel',{});
  await db.query('UPDATE yamu.service_routes SET auto_offer=false WHERE id=$1',[routeId]);
});

test('push registrations are private, role-bound, replaceable and removable only by their owner', async()=>{
  const token='t'.repeat(64), next='u'.repeat(64), register='/v1/push/register', remove='/v1/push/remove';
  assert.equal((await call(null,register,{token,role:'rider'})).status,401);
  assert.equal((await call('rider',register,{token,role:'driver'})).status,403);
  assert.equal((await call('driver',register,{token:'short',role:'driver'})).status,400);
  for (const input of [{token},{token},{token:next,previous:token}])
    assert.deepEqual((await call('rider',register,{role:'rider',...input})).body,{enabled:true});
  await call('rider2',remove,{token:next});
  assert.deepEqual((await db.query('SELECT account_id,token FROM yamu.push_devices')).rows,[{account_id:ids.rider,token:next}]);
  await call('rider2',register,{role:'rider',token:next});
  assert.deepEqual((await db.query('SELECT account_id FROM yamu.push_devices')).rows,[{account_id:ids.rider2}]);
  await call('rider2',remove,{token:next});
  assert.equal((await db.query('SELECT 1 FROM yamu.push_devices')).rowCount,0);
});

test('secondary app receives its own localized alerts and loses access on role removal',async()=>{
  const token='Z'.repeat(64),original=(await db.query('SELECT roles FROM yamu.accounts WHERE id=$1',[ids.rider])).rows[0].roles;
  const roles=async list=>db.query('UPDATE yamu.accounts SET roles=$2 WHERE id=$1',[ids.rider,list]);
  const claim='SELECT * FROM public.yamu_claim_localized_push()';
  try {
    await roles(['rider','driver']);
    assert.equal((await call('rider','/v1/push/register',{role:'driver',token,language:'ta'},'driver')).status,200);
    await db.query(`INSERT INTO yamu.push_jobs(device,event_key,kind,expires)
      SELECT id,'check','verification',now()+interval '1 minute' FROM yamu.push_devices WHERE token=$1`,[token]);
    const job=(await db.query(claim)).rows[0];
    assert.deepEqual([job.role,job.language,job.token],['driver','ta',token]);
    await db.query('UPDATE yamu.push_jobs SET available=now() WHERE id=$1',[job.job_id]);
    await roles(['rider']);
    assert.equal((await db.query(claim)).rowCount,0);
  } finally {
    await db.query('DELETE FROM yamu.push_devices WHERE token=$1',[token]);
    await roles(original);
  }
});

test('dual-role devices receive only their app events with independent locale and sign-out',async()=>{
  const rider='R'.repeat(64), driver='D'.repeat(64), extra='X'.repeat(64);
  const register='/v1/push/register', remove='/v1/push/remove';
  const claim=async()=> (await db.query('SELECT * FROM public.yamu_claim_localized_push()')).rows
    .map(j=>[j.kind,j.role,j.token,j.language]).sort();
  const original=(await db.query('SELECT roles FROM yamu.accounts WHERE id=$1',[ids.driver])).rows[0].roles;
  try {
    await db.query("UPDATE yamu.accounts SET roles=ARRAY['driver','rider'] WHERE id=$1",[ids.driver]);
    assert.equal((await call('driver',register,{role:'driver',token:driver,language:'ta'})).status,200);
    assert.equal((await call('driver',register,{role:'rider',token:extra,previous:driver},'rider')).status,200);
    await call('driver',remove,{token:driver},'rider');
    await call('rider',register,{role:'rider',token:rider,language:'si'});
    const quoteId=await makeQuote('rider');
    const ride=(await call('rider','/v1/trips',{quoteId})).body.id;
    const recovered=(await call('rider','/v1/trips/active')).body.trips.find(t=>t.quoteId===quoteId);
    assert.equal(recovered.id,ride);
    assert.equal((await call('rider','/v1/trips',{quoteId})).body.id,ride);
    const offer=(await call('dispatcher','/v1/admin/trips/'+ride+'/offers',{driverId:ids.driver})).body;
    assert.deepEqual(await claim(),[['offer','driver',driver,'ta']]);
    await call('driver','/v1/offers/'+offer.id+'/accept',{});
    assert.equal((await call('driver','/v1/trips/active')).body.trip.id,ride);
    assert.equal((await call('driver','/v1/trips/active',undefined,'rider')).body.trip,null);
    assert.equal((await call('driver','/v1/trips/'+ride,undefined,'rider')).status,404);
    assert.deepEqual(await claim(),[['assigned','rider',rider,'si'],['driver_assigned','driver',driver,'ta']]);
    await call('rider','/v1/trips/'+ride+'/cancel',{});
    assert.deepEqual(await claim(),[['cancelled','driver',driver,'ta'],['cancelled','rider',rider,'si']]);
    await call('driver',remove,{token:driver});
    assert.deepEqual((await db.query('SELECT token FROM yamu.push_devices WHERE account_id=$1',[ids.driver])).rows,[{token:extra}]);
  } finally {
    await call('driver',remove,{token:extra},'rider');
    await call('driver',remove,{token:driver});
    await call('rider',remove,{token:rider});
    await db.query('UPDATE yamu.accounts SET roles=$2 WHERE id=$1',[ids.driver,original]);
  }
});

test('offer, assignment, arrival and cancellation pushes respect leases, stale state and sign-out',async()=>{
  const tokens={rider:'r'.repeat(64),driver:'d'.repeat(64),driver2:'e'.repeat(64)};
  for (const [name,token] of Object.entries(tokens)) await call(name,'/v1/push/register',{role:name.replace('2',''),token,language:name==='rider'?'si':name==='driver'?'ta':'en'});
  const ride=(await call('rider','/v1/trips',{quoteId:await makeQuote('rider')})).body.id;
  const offer=async driver=> (await call('dispatcher','/v1/admin/trips/'+ride+'/offers',{driverId:ids[driver]})).body;
  const first=await offer('driver');
  const claim='SELECT * FROM public.yamu_claim_localized_push()';
  const worker=new pg.Client({connectionString:database});
  await worker.connect();
  try {
    const jobs=(await Promise.all([db.query(claim),worker.query(claim)])).flatMap(r=>r.rows);
    assert.equal(jobs.length,1); assert.equal(jobs[0].token,tokens.driver);
    assert.equal(jobs[0].kind,'offer');assert.equal(jobs[0].language,'ta');
    await db.query("UPDATE yamu.push_jobs SET available=now()-interval '1 second'");
    const retry=(await db.query(claim)).rows[0];
    assert.equal(retry.attempt,2);
    await db.query("SELECT public.yamu_finish_push($1,1,'sent')",[retry.job_id]);
    assert.equal((await db.query('SELECT 1 FROM yamu.push_jobs')).rowCount,1);
    await db.query("SELECT public.yamu_finish_push($1,2,'sent')",[retry.job_id]);
    assert.equal((await db.query('SELECT 1 FROM yamu.push_jobs')).rowCount,0);
    await offer('driver2');
    await call('driver','/v1/offers/'+first.id+'/accept',{});
    const assigned=(await db.query(claim)).rows;
    assert.deepEqual(assigned.map(j=>[j.kind,j.token]).sort(),[
      ['assigned',tokens.rider],['driver_assigned',tokens.driver],['offer_closed',tokens.driver2]
    ]);
    await call('driver','/v1/trips/'+ride+'/arrive',{});
    assert.deepEqual((await db.query(claim)).rows.map(j=>j.kind),['arrived']);
    await call('rider','/v1/trips/'+ride+'/cancel',{});
    const cancelled=(await db.query(claim)).rows;
    assert.deepEqual(cancelled.map(j=>j.role).sort(),['driver','rider']);
    const stale=cancelled.find(j=>j.role==='driver');
    await db.query("SELECT public.yamu_finish_push($1,1,'invalid')",[stale.job_id]);
    assert.equal((await db.query('SELECT 1 FROM yamu.push_devices WHERE account_id=$1',[ids.driver])).rowCount,0);
  } finally {
    await worker.end();
    for(const [name,token] of Object.entries(tokens))await call(name,'/v1/push/remove',{token});
  }
  assert.equal((await db.query('SELECT 1 FROM yamu.push_jobs')).rowCount,0);
});

test('private driver review gates dispatch, invalidates old decisions and withdraws offers on suspension', async () => {
  const sharp = (await import('sharp')).default;
  const photo = (await sharp(randomBytes(640 * 480 * 3), {raw:{width:640,height:480,channels:3}}).jpeg().toBuffer()).toString('base64');
  const form = { fullName:'Sample Driver', vehicle:'Test Car', plate:'abc-1234', colour:'Red',
    licenceUntil:'2099-01-01', insuranceUntil:'2099-02-02', licence:photo, registration:photo, insurance:photo };
  const mine = '/v1/drivers/me/verification';
  const queue = '/v1/admin/verifications';
  const status = async () => (await call('driver',mine)).body;
  const review = (revision,action,reason='',checked=[]) => call('dispatcher',queue,{revision,action,reason,checked});
  const all = ['licence','registration','insurance'];
  await db.query('DELETE FROM yamu.driver_checks');
  assert.equal((await status()).status,'missing');
  for (const actor of ['driver','rider','staffWithoutMfa']) assert.equal((await call(actor,queue)).status,403);
  assert.equal((await call('rider',mine,form)).status,403);
  assert.equal((await call('driver',mine,{...form,insurance:'/9j/AAAA'})).status,400);
  assert.equal((await call('driver',mine,form)).status,400);
  for(const role of ['driver','driver2']){
    assert.equal((await call(role,'/v1/drivers/me/photos',{profilePhoto:photo,vehiclePhoto:photo})).status,200);
    assert.equal((await call(role,'/v1/cards',{
      brand:'Mastercard',last4:'5555',expMonth:8,expYear:2040,holderName:'Test Driver',purpose:'commission_payout'
    })).status,200);
  }
  assert.equal((await call('driver',mine,{...form,licenceUntil:'2001-01-01'})).status,409);
  assert.equal((await call('driver',mine,{...form,categoryCode:'unknown-class'})).status,409);
  const pending = await call('driver',mine,{...form,categoryCode:'standard'});
  assert.equal(pending.status,200);
  assert.equal(pending.body.plate,'ABC1234');
  assert.equal(pending.body.categoryCode,'standard');
  assert.equal((await call('driver',mine,form)).status,409);
  const revision = pending.body.revision;
  const list = (await call('dispatcher',queue)).body;
  assert.equal(list[0].revision,revision);
  assert.equal(list[0].licence,undefined);
  const doc = queue+'/'+revision+'/licence';
  for (const actor of ['driver','driver2','staffWithoutMfa']) assert.equal((await call(actor,doc)).status,403);
  assert.ok((await call('dispatcher',doc)).body.photo.startsWith('/9j/'));
  const point = {latitude:7,longitude:81,capturedAt:Date.now()};
  const presence = '/v1/drivers/me/presence';
  assert.equal((await call('driver',presence,{point})).body.online,false);
  const ride = await call('rider','/v1/trips',{quoteId:await makeQuote('rider')});
  const offer = () => call('dispatcher','/v1/admin/trips/'+ride.body.id+'/offers',{driverId:ids.driver});
  assert.equal((await offer()).status,409);
  assert.equal((await review(revision,'approved','',Array(3).fill('licence'))).status,400);
  assert.equal((await review(revision,'rejected')).status,400);
  assert.equal((await review(revision,'rejected','Unreadable plate')).status,200);
  assert.equal((await status()).reason,'Unreadable plate');
  assert.equal((await call('dispatcher',doc)).status,404);
  const next = (await call('driver',mine,form)).body;
  assert.equal((await review(revision,'approved','',all)).status,409);
  const concurrent = await Promise.all([1,2].map(()=>review(next.revision,'approved','',all)));
  assert.deepEqual(concurrent.map(item=>item.status).sort(),[200,409]);
  const duplicate = await call('driver2',mine,form);
  assert.equal((await review(duplicate.body.revision,'approved','',all)).status,409);
  assert.equal((await call('driver',presence,{point})).body.online,true);
  const sent = await offer();
  assert.equal(sent.status,200);
  assert.equal((await review((await status()).revision,'suspended','Check insurance')).status,200);
  assert.equal((await call('driver',mine,form)).status,409);
  assert.deepEqual((await call('dispatcher','/v1/admin/drivers')).body,[]);
  assert.equal((await review((await status()).revision,'pending','Review again')).status,200);
  assert.equal((await review((await status()).revision,'approved','',all)).status,200);
  assert.equal((await call('driver','/v1/offers/'+sent.body.id+'/accept',{})).status,409);
  await db.query('UPDATE yamu.driver_checks SET insurance_until=current_date-1 WHERE driver_id=$1',[ids.driver]);
  assert.equal((await status()).status,'expired');
  assert.equal((await offer()).status,409);
  assert.equal((await call('driver',mine,form)).body.status,'pending');
  const log = await db.query('SELECT actor_id FROM yamu.driver_check_events WHERE driver_id=$1 AND action=$2',[ids.driver,'approved']);
  assert.deepEqual(log.rows.map(row=>row.actor_id),[ids.dispatcher,ids.dispatcher]);
  assert.equal((await call('rider','/v1/trips/'+ride.body.id+'/cancel',{})).status,200);
});

test('history pages do not overlap and cancelled rides cannot be rated',async()=>{
  const first=(await call('rider','/v1/history')).body;
  assert.equal(first.items.length,10);
  assert.ok(first.next);
  const second=(await call('rider','/v1/history?before='+first.next)).body;
  assert.ok(second.items.length);
  assert.ok(second.items.every(item=>first.items.every(other=>other.id!==item.id)));
  assert.equal((await call('rider','/v1/history?before=bad')).status,400);
  assert.equal((await call('dispatcher','/v1/history')).status,403);
  const cancelled=first.items.find(t=>t.status==='cancelled');
  assert.equal((await call('rider','/v1/reviews',{tripId:cancelled.id,stars:4,comment:''})).status,404);
});

test('places are private per rider and area, names unique, and admins see counts only', async () => {
  await db.query('UPDATE yamu.service_routes SET map_enabled=true,pickup_lat=7,pickup_lon=81,radius_km=15 WHERE id=$1',[routeId]);
  const path='/v1/places/'+routeId;
  const admin='/v1/admin/places';
  const save={action:'save',label:'Home',latitude:7.02,longitude:81};
  for (const role of ['driver','dispatcher']) {
    assert.equal((await call(role,path)).status,403);
    assert.equal((await call(role,path,save)).status,403);
  }
  for (const role of ['driver','rider','staffWithoutMfa']) {
    assert.equal((await call(role,admin)).status,403);
    assert.equal((await call(role,admin,{enabled:false,days:0})).status,403);
  }
  assert.equal((await call('rider',path,{...save,latitude:8})).status,400);
  assert.equal((await call('rider',path,{...save,label:' '})).status,400);
  const race=await Promise.all([save,{...save,label:'home'}].map(body=>call('rider',path,body)));
  assert.deepEqual(race.map(x=>x.status).sort(),[200,409]);
  const id=race.find(x=>x.status===200).body.saved[0].id;
  assert.deepEqual((await call('rider2',path)).body.saved,[]);
  assert.equal((await call('rider2',path,{action:'rename',id,label:'Work'})).status,404);
  await call('rider2',path,{action:'remove',id});
  assert.equal((await call('rider',path,{action:'rename',id,label:'Work'})).body.saved[0].label,'Work');
  const stats=(await call('dispatcher',admin)).body;
  assert.deepEqual(Object.keys(stats).sort(),['days','enabled','recent','saved']);
  assert.equal(stats.saved,1);
  assert.equal((await call('dispatcher',admin,{enabled:true,days:91})).status,400);
  await call('dispatcher',admin,{enabled:false,days:30});
  assert.equal((await call('rider',path,save)).status,409);
  assert.deepEqual((await call('rider',path,{action:'remove',id})).body.saved,[]);
  await call('dispatcher',admin,{enabled:true,days:30});
});

test('only booked destinations become recent, capped at ten, removable, expiring and independent of history',async()=>{
  const path='/v1/places/'+routeId;
  const list=async()=> (await call('rider',path)).body.recent;
  const days=async days=>call('dispatcher','/v1/admin/places',{enabled:true,days});
  await call('rider',path,{action:'clear'});
  const quote=async (latitude,dropoffLabel)=>(await call('rider','/v1/map-quotes',{routeId,dropoffLabel,pickup:{latitude:7,longitude:81},dropoff:{latitude,longitude:81}})).body.id;
  const book=async quoteId=>{
    const result=await call('rider','/v1/trips',{quoteId});
    assert.equal(result.status,200);
    await call('rider','/v1/trips/'+result.body.id+'/cancel',{});
  };
  const first=await quote(7.01,'Central Station');
  assert.deepEqual(await list(),[]);
  await book(first);
  await book(first);
  await book(await quote(7.01));
  assert.equal((await list()).length,1);
  assert.equal((await list())[0].addressLabel,'Central Station');
  assert.equal((await list())[0].label,null);
  await book(await quote(7.01,'Station entrance'));
  assert.equal((await list())[0].addressLabel,'Station entrance');
  await db.query("UPDATE yamu.rider_places SET address_label=NULL WHERE rider_id=$1 AND label IS NULL",[ids.rider]);
  const {readFile}=await import('node:fs/promises');
  await db.query(await readFile(new URL('../db/037_restore_recent_names.sql',import.meta.url),'utf8'));
  assert.equal((await list())[0].addressLabel,'Station entrance');
  for(let i=2;i<=11;i++) await book(await quote(7+i/100));
  const items=await list();
  assert.equal(items.length,10);
  assert.equal(items[0].latitude,7.11);
  assert.ok(!items.find(p=>p.latitude===7.01));
  assert.deepEqual((await call('rider2',path)).body.recent,[]);
  assert.equal((await call('rider',path,{action:'remove',id:items[0].id})).body.recent.length,9);
  await db.query("UPDATE yamu.rider_places SET used_at=now()-interval '3 days' WHERE rider_id=$1 AND label IS NULL",[ids.rider]);
  await days(2);
  await days(30);
  assert.deepEqual(await list(),[]);
  await days(0);
  await book(await quote(7.02));
  assert.deepEqual(await list(),[]);
  assert.ok((await call('rider','/v1/history')).body.items.length);
  await days(30);
});


test('background tracking rotates leases, expires stale availability and shares only active trip fixes',async()=>{
  const path='/v1/drivers/me/tracking';
  const point={latitude:7,longitude:81,capturedAt:Date.now()};
  assert.equal((await call('rider',path,{action:'start'})).status,403);
  await db.query("UPDATE yamu.driver_checks SET status='approved',licence_until=current_date+90,insurance_until=current_date+90 WHERE driver_id=$1",[ids.driver]);
  const first=await call('driver',path,{action:'start'});
  assert.equal(first.status,200);
  const lease=first.body.lease;
  assert.equal((await call('driver',path,{action:'fix',lease,point})).body.online,true);
  assert.equal((await call('driver',path)).body.online,true);
  await db.query("UPDATE yamu.driver_presence SET captured_at=now()-interval '31 seconds' WHERE driver_id=$1",[ids.driver]);
  assert.equal((await call('driver',path)).body.online,false);
  const newLease=(await call('driver',path,{action:'start'})).body.lease;
  assert.notEqual(lease,newLease);
  assert.equal((await call('driver',path,{action:'fix',lease,point})).status,409);
  assert.equal((await call('driver',path,{action:'fix',lease:newLease,point:{...point,capturedAt:Date.now()}})).status,200);
  assert.equal((await call('driver',path,{action:'stop',lease:newLease})).body.online,false);
  assert.equal((await call('driver',path,{action:'fix',lease:newLease,point})).status,409);
  assert.equal((await call('driver',path)).body.online,false);
  assert.equal((await call('driver','/v1/drivers/me/presence',{point})).status,409);
});

test('vehicle category pricing is frozen and only category-matched drivers can accept',async()=>{
  const path='/v1/admin/categories';
  assert.equal((await call('rider',path)).status,403);
  assert.equal((await call('staffWithoutMfa',path)).status,403);
  const category={action:'save',code:'xl',name:'XL',seats:6,multiplier:150,enabled:true};
  assert.equal((await call('dispatcher',path,category)).status,200);
  assert.ok((await call('rider','/v1/categories')).body.some(c=>c.code==='xl'));
  const route=(await db.query("INSERT INTO yamu.service_routes(pickup,dropoff,fare_minor,enabled) VALUES('Category pickup','Category destination',100000,true) RETURNING id")).rows[0].id;
  await db.query("UPDATE yamu.driver_checks SET status='approved',plate='XLTEST02',licence_until=current_date+90,insurance_until=current_date+90 WHERE driver_id=$1",[ids.driver2]);
  await db.query("UPDATE yamu.offers SET expires_at=now()-interval '1 second' WHERE driver_id=$1 AND accepted_at IS NULL",[ids.driver2]);
  assert.equal((await call('dispatcher',path,{action:'assign',driverId:ids.driver2,code:'xl'})).status,200);
  const options=await call('rider2','/v1/quotes',{routeId:route,compare:true});
  assert.equal(options.body.find(q=>q.categoryCode==='xl').fareMinor,150000);
  const quoted=await call('rider2','/v1/quotes',{routeId:route,categoryCode:'xl'});assert.equal(quoted.status,201);assert.equal(quoted.body.fareMinor,150000);
  await call('dispatcher',path,{...category,multiplier:200});
  const booked=await call('rider2','/v1/trips',{quoteId:quoted.body.id});assert.equal(booked.status,200);assert.equal(booked.body.categoryCode,'xl');assert.equal(booked.body.fareMinor,150000);
  const offerPath='/v1/admin/trips/'+booked.body.id+'/offers';assert.equal((await call('dispatcher',offerPath,{driverId:ids.driver})).status,409);
  await call('driver2','/v1/drivers/me/presence',{point:{latitude:7,longitude:81,capturedAt:Date.now()}});
  const offered=await call('dispatcher',offerPath,{driverId:ids.driver2});assert.equal(offered.status,200);
  assert.equal((await call('driver2','/v1/offers/'+offered.body.id+'/accept',{})).body.categoryCode,'xl');
  assert.equal((await call('dispatcher',path,{action:'assign',driverId:ids.driver2,code:'standard'})).status,409);
  await call('driver2','/v1/trips/'+booked.body.id+'/arrive',{});const pin=(await call('rider2','/v1/trips/'+booked.body.id)).body.pickupPin;
  assert.equal((await call('driver2','/v1/trips/'+booked.body.id+'/start',{pin})).status,200);
  const final=await call('driver2','/v1/trips/'+booked.body.id+'/complete',{});assert.equal(final.body.fareMinor,150000);
  await call('dispatcher',path,{...category,enabled:false});assert.equal((await call('rider2','/v1/quotes',{routeId:route,categoryCode:'xl'})).status,404);
});

test('guest rides keep the passenger name private and clear it after completion or cancellation', async () => {
  const quoteId = await makeQuote('rider2');
  assert.equal((await call('rider2', '/v1/trips', { quoteId, guestName: '   ' })).status, 400);
  assert.equal((await call('rider2', '/v1/trips', { quoteId, guestName: '077 123 4567' })).status, 400);
  const guestName = '  නදී පෙරේරා  ';
  const booked = await call('rider2', '/v1/trips', { quoteId, guestName });
  assert.equal(booked.status, 200);
  assert.equal(booked.body.guestName, guestName.trim());
  const path = '/v1/trips/' + booked.body.id;
  const retry = await call('rider2', '/v1/trips', { quoteId, guestName: 'Different Passenger' });
  assert.equal(retry.body.id, booked.body.id);
  assert.equal(retry.body.guestName, guestName.trim());
  assert.equal((await call('rider', path)).status, 404);
  assert.equal((await call('driver2', path)).status, 404);
  assert.equal((await call('rider2', '/v1/trips/active')).body.trip.guestName, guestName.trim());
  assert.equal((await call('dispatcher', '/v1/admin/trips')).body.find(t => t.id === booked.body.id).guestName, guestName.trim());

  await db.query("UPDATE yamu.driver_checks SET category_code='standard' WHERE driver_id=$1", [ids.driver2]);
  await call('driver2', '/v1/drivers/me/presence', { point: { latitude: 7, longitude: 81, capturedAt: Date.now() } });
  const offer = await call('dispatcher', '/v1/admin/trips/' + booked.body.id + '/offers', { driverId: ids.driver2 });
  assert.equal(offer.status, 200);
  const offers = await call('driver2', '/v1/drivers/me/offers');
  assert.equal(offers.body.find(o => o.id === offer.body.id).guestName, undefined);
  const accepted = await call('driver2', '/v1/offers/' + offer.body.id + '/accept', {});
  assert.equal(accepted.body.guestName, guestName.trim());
  assert.equal((await call('driver2', path + '/arrive', {})).status, 200);
  assert.equal((await call('driver2', path)).body.pickupPin, undefined);
  assert.equal((await call('dispatcher', path)).body.pickupPin, undefined);
  const { pickupPin } = (await call('rider2', path)).body;
  assert.match(pickupPin, /^\d{4}$/);
  assert.equal((await call('driver2', path + '/start', { pin: pickupPin })).status, 200);
  const completed = await call('driver2', path + '/complete', {});
  assert.equal(completed.body.status, 'completed');
  assert.equal(completed.body.guestName, undefined);
  assert.equal((await call('driver2','/v1/passenger-reviews',{tripId:booked.body.id,stars:5})).status,409);
  assert.equal(completed.body.fareMinor, booked.body.fareMinor);

  const nextQuote = await makeQuote('rider2');
  const next = await call('rider2', '/v1/trips', { quoteId: nextQuote, guestName: 'Guest Rider' });
  const cancelled = await call('rider2', '/v1/trips/' + next.body.id + '/cancel', { reason: 'Plans changed' });
  assert.equal(cancelled.body.status, 'cancelled');
  assert.equal(cancelled.body.guestName, undefined);
  const { rows } = await db.query('SELECT guest_name FROM yamu.trips WHERE id IN ($1,$2)', [booked.body.id, next.body.id]);
  assert.deepEqual(rows, [{ guest_name: null }, { guest_name: null }]);
});

test('commission receipts and immutable settlements reconcile without duplicate charges',async()=>{
 const path='/v1/admin/finance';
 assert.equal((await call('rider',path)).status,403);
 assert.equal((await call('staffWithoutMfa',path)).status,403);
 assert.equal((await call('rider','/v1/finance')).status,403);
 assert.equal((await call('dispatcher',path,{action:'rate',code:'standard',bps:1250})).status,200);
 const quoteId=await makeQuote('rider2');
 const booked=await call('rider2','/v1/trips',{quoteId});
 assert.equal(booked.status,200);
 await call('driver2','/v1/drivers/me/presence',{point:{latitude:7,longitude:81,capturedAt:Date.now()}});
 const offer=await call('dispatcher','/v1/admin/trips/'+booked.body.id+'/offers',{driverId:ids.driver2});
 assert.equal(offer.status,200);
 await call('driver2','/v1/offers/'+offer.body.id+'/accept',{});
 const ride='/v1/trips/'+booked.body.id;
 await call('driver2',ride+'/arrive',{});
 const {pickupPin}= (await call('rider2',ride)).body;
 await call('driver2',ride+'/start',{pin:pickupPin});
 assert.equal((await call('driver2',ride+'/complete',{})).status,200);
 assert.equal((await call('driver2',ride+'/complete',{})).status,200);
 const fee=Math.round(booked.body.fareMinor*0.125);
 assert.equal((await call('driver2','/v1/finance')).body.balance.balanceMinor,fee);
 await call('dispatcher',path,{action:'rate',code:'standard',bps:0});
 const entry={action:'entry',id:randomUUID(),driverId:ids.driver2,kind:'settlement',amountMinor:fee,reference:'Test cash receipt'};
 const replies=await Promise.all([call('dispatcher',path,entry),call('dispatcher',path,entry)]);
 assert.ok(replies.every(r=>r.status===200));
 assert.equal((await call('dispatcher',path,{...entry,id:randomUUID()})).status,409);
 const finance=(await call('driver2','/v1/finance')).body;
 assert.equal(finance.balance.balanceMinor,0);
 assert.equal(finance.balance.commissionMinor,fee);
 assert.equal(finance.entries.length,1);
 assert.equal((await call('driver','/v1/finance')).body.entries.length,0);
 const adjustment={...entry,id:randomUUID(),kind:'adjustment',amountMinor:100,reference:'Audited adjustment'};
 assert.equal((await call('dispatcher',path,adjustment)).status,200);
 assert.equal((await call('driver2','/v1/finance')).body.balance.balanceMinor,100);
});

test('pickup waiting is frozen at arrival, charged once, and early no-show is rejected',async()=>{
 const settings='/v1/admin/pickup-policy';
 assert.equal((await call('rider',settings)).status,403);
 const policy={action:'policy',freeMinutes:1,noShowMinutes:3,waitMinor:500,cancelMinor:15000};
 assert.equal((await call('dispatcher',settings,policy)).status,200);
 async function arrive(){
  const quoteId=await makeQuote('rider2');
  const booked=await call('rider2','/v1/trips',{quoteId});
  assert.equal(booked.status,200);
  await call('driver2','/v1/drivers/me/presence',{point:{latitude:7,longitude:81,capturedAt:Date.now()}});
  const offer=await call('dispatcher','/v1/admin/trips/'+booked.body.id+'/offers',{driverId:ids.driver2});
  assert.equal(offer.status,200);
  assert.equal((await call('driver2','/v1/offers/'+offer.body.id+'/accept',{})).status,200);
  const path='/v1/trips/'+booked.body.id;
  assert.equal((await call('driver2',path+'/arrive',{})).status,200);
  return {booked:booked.body,path};
 }
 const {booked,path}=await arrive();
 assert.equal((await call('driver2',path+'/no-show',{})).status,409);
 await db.query("UPDATE yamu.trips SET arrived_at=now()-interval '2 minutes 10 seconds' WHERE id=$1",[booked.id]);
 const first=(await call('driver2',path)).body.arrivedAt;
 assert.equal((await call('driver2',path+'/arrive',{})).body.arrivedAt,first);
 await call('dispatcher',settings,{...policy,waitMinor:900});
 let pin=(await call('rider2',path)).body.pickupPin;
 const started=await call('driver2',path+'/start',{pin});
 assert.equal(started.body.waitingMinor,500);
 assert.equal(started.body.fareMinor,booked.fareMinor+500);
 assert.equal((await call('driver2',path+'/start',{pin})).body.waitingMinor,500);
 assert.equal((await call('driver2',path+'/complete',{})).body.fareMinor,booked.fareMinor+500);
 const next=await arrive();
 await db.query("UPDATE yamu.trips SET arrived_at=now()-interval '4 minutes' WHERE id=$1",[next.booked.id]);
 assert.equal((await call('rider2',next.path+'/no-show',{})).status,404);
 const noShow=await call('driver2',next.path+'/no-show',{});
 assert.equal(noShow.body.status,'cancelled');
 assert.equal(noShow.body.cancellationMinor,15000);
 assert.equal((await call('driver2',next.path+'/no-show',{})).body.cancellationMinor,15000);
 assert.equal((await call('dispatcher',settings,{action:'waive',tripId:next.booked.id,reason:'QA waiver'})).status,200);
 assert.equal((await call('rider2',next.path)).body.cancellationMinor,0);
 const last=await arrive();
 assert.equal((await call('rider2',last.path+'/cancel',{reason:'Plans changed'})).body.cancellationMinor,15000);
 assert.equal((await call('dispatcher',settings,{action:'waive',tripId:last.booked.id,reason:'QA cancellation waiver'})).status,200);
 await call('dispatcher',settings,{...policy,freeMinutes:5,noShowMinutes:10,waitMinor:0,cancelMinor:0});
});

test('explicit additional passenger bookings are isolated and limited to three active slots',async()=>{
 assert.equal((await call('rider','/v1/admin/concurrent-rides')).status,403);
 assert.equal((await call('dispatcher','/v1/admin/concurrent-rides',{action:'policy',maxRides:3})).status,200);
 const first=await call('rider2','/v1/trips',{quoteId:await makeQuote('rider2')});
 assert.equal(first.status,200);
 const quotes=await Promise.all([1,2,3].map(()=>makeQuote('rider2')));
 assert.equal((await call('rider2','/v1/trips',{quoteId:quotes[0],additionalRide:true})).status,409);
 const requests=await Promise.all(quotes.map((quoteId,i)=>call('rider2','/v1/trips',{quoteId,additionalRide:true,guestName:'Guest '+['One','Two','Three'][i]})));
 assert.deepEqual(requests.map(r=>r.status).sort(),[200,200,409]);
 const active=(await call('rider2','/v1/trips/active')).body;
 assert.equal(active.trips.length,3);
 assert.equal(active.trip.id,first.body.id);
 assert.equal(new Set(active.trips.map(t=>t.id)).size,3);
 const other=active.trips.find(t=>t.id!==first.body.id);
 assert.equal((await call('rider','/v1/trips/'+other.id)).status,404);
 await db.query("UPDATE yamu.driver_checks SET status='approved',category_code='standard',licence_until=current_date+90,insurance_until=current_date+90 WHERE driver_id=ANY($1::uuid[])",[[ids.driver,ids.driver2]]);
 const pair=[['driver',first.body.id],['driver2',other.id]];
 for(const [name,id] of pair){
  const tracking='/v1/drivers/me/tracking';
  const enabled=await call(name,tracking,{action:'start'});
  assert.equal(enabled.status,200);
  assert.equal((await call(name,tracking,{action:'fix',lease:enabled.body.lease,point:{latitude:7,longitude:81,capturedAt:Date.now()}})).status,200);
  const offer=await call('dispatcher','/v1/admin/trips/'+id+'/offers',{driverId:ids[name]});
  assert.equal(offer.status,200);
  assert.equal((await call(name,'/v1/offers/'+offer.body.id+'/accept',{})).status,200);
  assert.equal((await call(name,'/v1/trips/active')).body.trip.id,id);
 }
 assert.equal((await call('driver','/v1/trips/'+other.id)).status,404);
 // Never infer the wrong ride when two drivers are assigned.
 for(const [tripId,expected] of [[undefined,null],[randomUUID(),null],[other.id,other.id],[first.body.id,first.body.id]]){
   const report=await call('rider2','/v1/safety/incident',{tripId,requestId:randomUUID(),category:'Other'});
   assert.equal(report.status,200);
   assert.equal(report.body.tripId,expected);
   const id=report.body.id;
   assert.equal((await call('dispatcher','/v1/admin/safety',{action:'acknowledge',id})).status,200);
   assert.equal((await call('dispatcher','/v1/admin/safety',{action:'resolve',id,resolution:'Local check'})).status,200);
 }
 const settings='/v1/admin/concurrent-rides';
 assert.equal((await call('dispatcher',settings)).body.groups.find(group=>group.riderId===ids.rider2).rides.length,3);
 assert.equal((await call('dispatcher',settings,{action:'policy',maxRides:1})).status,200);
 assert.equal((await call('rider2','/v1/trips/active')).body.trips.length,3);

 assert.equal((await call('dispatcher',settings,{action:'cancel',tripId:other.id})).status,200);
 assert.equal((await call('rider2','/v1/trips/active')).body.trips.length,2);
 for(const trip of active.trips.filter(t=>t.id!==other.id))await call('rider2','/v1/trips/'+trip.id+'/cancel',{reason:'Plans changed'});
});

test('campaign preview, redemption limits and driver compensation reconcile',async()=>{
 const campaign={code:'QA2026',enabled:true,percent:10,fixedMinor:0,expiresAt:new Date(Date.now()+3600000).toISOString(),maxUses:1,perRider:1,budgetMinor:100000,firstRide:false,categoryCode:'standard',routeId:null};
 assert.equal((await call('rider','/v1/admin/promotions',campaign)).status,403);
 assert.equal((await call('dispatcher','/v1/admin/promotions',campaign)).status,200);
 const quoteId=await makeQuote('rider2');
 const preview=await call('rider2','/v1/promotions/preview',{quoteId,code:campaign.code});
 assert.equal(preview.status,200);
 assert.equal(preview.body.discountMinor,Math.round(preview.body.originalFareMinor*.1));
 assert.equal((await call('rider','/v1/promotions/preview',{quoteId,code:campaign.code})).status,409);
 const booked=await call('rider2','/v1/trips',{quoteId,discountMinor:preview.body.discountMinor});
 assert.equal(booked.status,200);
 assert.equal(booked.body.fareMinor,preview.body.fareMinor);
 assert.equal((await call('rider2','/v1/trips',{quoteId,discountMinor:preview.body.discountMinor})).body.id,booked.body.id);
 const other=await makeQuote('rider');
 assert.equal((await call('rider','/v1/promotions/preview',{quoteId:other,code:campaign.code})).status,409);
 const before=(await call('driver2','/v1/finance')).body.balance;
 const track='/v1/drivers/me/tracking';
 const {lease}=(await call('driver2',track,{action:'start'})).body;
 await call('driver2',track,{action:'fix',lease,point:{latitude:7,longitude:81,capturedAt:Date.now()}});
 const offer=await call('dispatcher','/v1/admin/trips/'+booked.body.id+'/offers',{driverId:ids.driver2});
 assert.equal(offer.status,200);
 await call('driver2','/v1/offers/'+offer.body.id+'/accept',{});
 const path='/v1/trips/'+booked.body.id;
 await call('driver2',path+'/arrive',{});
 await call('driver2',path+'/start',{pin:(await call('rider2',path)).body.pickupPin});
 assert.equal((await call('driver2',path+'/complete',{})).body.fareMinor,preview.body.fareMinor);
 const after=(await call('driver2','/v1/finance')).body.balance;
 assert.equal(after.grossMinor-before.grossMinor,preview.body.originalFareMinor);
 assert.equal(after.discountMinor-before.discountMinor,preview.body.discountMinor);
 assert.equal(after.balanceMinor-before.balanceMinor,-preview.body.discountMinor);
 assert.equal((await call('dispatcher','/v1/admin/promotions')).body.campaigns.find(p=>p.code===campaign.code).completed,preview.body.discountMinor);
 await call('driver2',track,{action:'stop',lease});
});

test('referrals reward a referrer only after an eligible first completed ride',async()=>{
 const fresh=randomUUID();
 await db.query("INSERT INTO yamu.accounts(id,display_name,role) VALUES($1,'New Rider','rider')",[fresh]);
 tokens.newRider=await new SignJWT({aal:'aal1'})
  .setIssuer('http://127.0.0.1:'+auth.address().port+'/auth/v1').setAudience('authenticated').setSubject(fresh).setExpirationTime('10m')
  .setProtectedHeader({alg:'ES256',kid:'test'}).sign(privateKey);
 const settings='/v1/admin/promotions';
 assert.equal((await call('dispatcher',settings,{action:'referral',enabled:true,rewardMinor:5000,budgetMinor:5000})).status,200);
 const referrer=(await call('rider','/v1/referrals')).body;
 const own=(await call('newRider','/v1/referrals')).body;
 assert.equal((await call('newRider','/v1/referrals',{code:own.code})).status,409);
 assert.equal((await call('newRider','/v1/referrals',{code:referrer.code})).status,200);
 assert.equal((await call('newRider','/v1/referrals',{code:referrer.code})).status,200);
 assert.equal((await call('rider','/v1/referrals')).body.rewards.length,0);
 const booked=await call('newRider','/v1/trips',{quoteId:await makeQuote('newRider')});
 assert.equal(booked.status,200);
 const track='/v1/drivers/me/tracking';
 const {lease}=(await call('driver2',track,{action:'start'})).body;
 await call('driver2',track,{action:'fix',lease,point:{latitude:7,longitude:81,capturedAt:Date.now()}});
 const offer=await call('dispatcher','/v1/admin/trips/'+booked.body.id+'/offers',{driverId:ids.driver2});
 assert.equal(offer.status,200);
 await call('driver2','/v1/offers/'+offer.body.id+'/accept',{});
 const path='/v1/trips/'+booked.body.id;
 await call('driver2',path+'/arrive',{});
 await call('driver2',path+'/start',{pin:(await call('newRider',path)).body.pickupPin});
 assert.equal((await call('driver2',path+'/complete',{})).status,200);
 assert.equal((await call('driver2',path+'/complete',{})).status,200);
 const reward=(await call('rider','/v1/referrals')).body.rewards;
 assert.equal(reward.length,1);
 assert.equal(reward[0].rewardMinor,5000);
 assert.equal((await call('newRider','/v1/promotions/preview',{quoteId:await makeQuote('newRider'),code:reward[0].code})).status,409);
 const preview=await call('rider','/v1/promotions/preview',{quoteId:await makeQuote('rider'),code:reward[0].code});
 assert.equal(preview.body.discountMinor,5000);
 await call('driver2',track,{action:'stop',lease});
});

test('driver preferences persist On My Way destination and back-to-back ride toggle',async()=>{
 assert.equal((await call('rider','/v1/drivers/me/preferences')).status,403);
 const initial=await call('driver','/v1/drivers/me/preferences');
 assert.equal(initial.status,200);
 assert.deepEqual(initial.body,{destinationLabel:null,acceptNextRide:false});
 const saved=await call('driver','/v1/drivers/me/preferences',{destinationLabel:'Ella Town',acceptNextRide:true});
 assert.equal(saved.status,200);
 assert.deepEqual(saved.body,{destinationLabel:'Ella Town',acceptNextRide:true});
 const cleared=await call('driver','/v1/drivers/me/preferences',{destinationLabel:null});
 assert.equal(cleared.status,200);
 assert.deepEqual(cleared.body,{destinationLabel:null,acceptNextRide:true});
});

test('trips record cash paymentMethod and guard unconfigured digital checkout',async()=>{
 const quoteId=await makeQuote('rider');
 const blocked=await call('rider','/v1/trips',{quoteId,paymentMethod:'lankaqr'});
 assert.equal(blocked.status,409);
 const booked=await call('rider','/v1/trips',{quoteId,paymentMethod:'cash'});
 assert.equal(booked.status,200);
 assert.equal(booked.body.paymentMethod,'cash');
 await call('rider','/v1/trips/'+booked.body.id+'/cancel',{reason:'Plans changed'});
});

test('nearby drivers returns anonymized supply with ETA and driver zones exposes surge multipliers',async()=>{
 assert.equal((await call('driver','/v1/drivers/nearby?lat=7&lng=81')).status,403);
 assert.equal((await call('rider','/v1/drivers/me/zones')).status,403);
 const track='/v1/drivers/me/tracking';
 const {lease}=(await call('driver2',track,{action:'start'})).body;
 await call('driver2',track,{action:'fix',lease,point:{latitude:7.005,longitude:81.005,capturedAt:Date.now()}});
 const nearby=await call('rider','/v1/drivers/nearby?lat=7&lng=81');
 assert.equal(nearby.status,200);
 assert.ok(nearby.body.drivers.length>=1);
 assert.equal(typeof nearby.body.nearestEtaMinutes,'number');
 assert.equal(nearby.body.drivers[0].driverId,undefined);
 assert.equal(nearby.body.drivers[0].name,undefined);
 const zones=await call('driver2','/v1/drivers/me/zones');
 assert.equal(zones.status,200);
 assert.ok(Array.isArray(zones.body));
 await call('driver2',track,{action:'stop',lease});
});

test('back-to-back pre-queuing offers next ride to an in_progress driver with acceptNextRide enabled',async()=>{
 await call('dispatcher','/v1/admin/matching',{routeId,enabled:true});
 await call('driver','/v1/drivers/me/preferences',{acceptNextRide:true});
 const track='/v1/drivers/me/tracking';
 const {lease}=(await call('driver',track,{action:'start'})).body;
 try {
  await call('driver',track,{action:'fix',lease,point:{latitude:7,longitude:81,capturedAt:Date.now()}});
  const r1=await call('rider','/v1/trips',{quoteId:await makeQuote('rider')});
  assert.equal(r1.status,200);
  const o1=(await call('driver','/v1/drivers/me/offers')).body[0];
  assert.ok(o1);
  await call('driver','/v1/offers/'+o1.id+'/accept',{});
  await call('driver','/v1/trips/'+r1.body.id+'/arrive',{});
  const pin1=(await call('rider','/v1/trips/'+r1.body.id)).body.pickupPin;
  await call('driver','/v1/trips/'+r1.body.id+'/start',{pin:pin1});
  await call('driver',track,{action:'fix',lease,point:{latitude:7,longitude:81,capturedAt:Date.now()+50}});
  // Second rider books while driver is still in_progress -> driver gets pre-queued offer
  const r2=await call('rider2','/v1/trips',{quoteId:await makeQuote('rider2')});
  assert.equal(r2.status,200);
  const queuedOffers=(await call('driver','/v1/drivers/me/offers')).body;
  assert.ok(queuedOffers.some(o=>o.id), 'Expected back-to-back pre-queued offer for in_progress driver');
  await call('driver','/v1/trips/'+r1.body.id+'/complete',{});
  await call('rider2','/v1/trips/'+r2.body.id+'/cancel',{reason:'Plans changed'});
 } finally {
  await call('driver','/v1/drivers/me/preferences',{acceptNextRide:false});
  await call('driver',track,{action:'stop',lease});
 }
});

test('admin can create new pricing plans and custom RBAC roles with audit logging',async()=>{
 assert.equal((await call('rider','/v1/admin/roles')).status,403);
 const plan=await call('dispatcher','/v1/admin/pricing-plans',{
  pickup:'Galle Fort',dropoff:'Unawatuna',latitude:6.0329,longitude:80.2168,baseLkr:300,kmLkr:120,radiusKm:25,surgePercent:110,
 });
 assert.equal(plan.status,200);
 assert.equal(plan.body.pickup,'Galle Fort');
 assert.equal(plan.body.surgePercent,110);

 const roles=await call('dispatcher','/v1/admin/roles',{
  code:'regional_lead',name:'Regional Manager',description:'Manages Uva & Southern zones',
  permissions:['dispatch','pricing','analytics','broadcast'],
 });
 assert.equal(roles.status,200);
 assert.ok(roles.body.some(r=>r.code==='regional_lead'&&r.permissions.includes('pricing')));

 assert.equal((await call('rider','/v1/admin/settings')).status,403);
 const updatedSettings=await call('dispatcher','/v1/admin/settings',{
  dailyQuestTargetRides:8,dailyQuestBonusLkr:750,docExpiryWarningDays:45,tipPresetsLkr:[150,300,600],
  announcementBanner:'Sinhala & Tamil New Year surge active',
 });
 assert.equal(updatedSettings.status,200);
 assert.equal(updatedSettings.body.dailyQuestTargetRides,8);
 const pub=await call('rider','/v1/config/public');
 assert.equal(pub.status,200);
 assert.deepEqual(pub.body.tipPresetsLkr,[150,300,600]);
 assert.equal(pub.body.docExpiryWarningDays,45);
});
