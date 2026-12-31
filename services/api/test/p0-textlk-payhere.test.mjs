import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import pg from 'pg';

const database = process.env.TEST_DATABASE_URL;
assert.ok(database && new URL(database).hostname === '127.0.0.1' && new URL(database).pathname === '/yamu_test',
  'Set TEST_DATABASE_URL to a disposable yamu_test database on 127.0.0.1.');

const db = new pg.Client({ connectionString: database });
const riderId = randomUUID();
const smsUserId = randomUUID();
const merchantId = '1220001';
const merchantSecret = 'PayHereTestSecret12345';

const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...await exportJWK(publicKey), kid: 'p0-test', alg: 'ES256' };

let lastSms = null;
let refunds=0;
let rejectRefund=true;
let invalidSmsResponse=false;
const mockServer = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks).toString('utf8');
  if(req.url==='/merchant/v1/oauth/token'){
    assert.equal(req.headers.authorization,'Basic '+Buffer.from('local-id:local-secret').toString('base64'));
    assert.equal(body,'grant_type=client_credentials');
    res.end(JSON.stringify({access_token:'local-token'}));return;
  }
  if(req.url==='/merchant/v1/payment/refund'){
    assert.equal(req.headers.authorization,'Bearer local-token');
    assert.equal(JSON.parse(body).payment_id,'PH-TXN-887766');
    refunds++;
    res.end(JSON.stringify(rejectRefund?{status:-1}:{status:1,data:560034010257}));return;
  }
  if(invalidSmsResponse&&req.url==='/sms/send'){res.end('<html>Service unavailable</html>');return;}
  if (req.url === '/sms/send' && req.method === 'POST') {
    lastSms = { auth: req.headers.authorization, body: JSON.parse(body) };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'success', data: { uid: 'txlk-999' } }));
    return;
  }
  if (req.url === '/auth/v1/admin/users' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: smsUserId }));
    return;
  }
  if (req.url === '/auth/v1/admin/generate_link' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      user: { id: smsUserId },
      properties: { hashed_token: 'mock_magiclink_token_hash_123' },
    }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] }));
});

let api, apiPort, routeId, issuer = '';

const adminId=randomUUID();
const token = async (sub) => new SignJWT({ aal: sub===adminId?'aal2':'aal1', aud: 'authenticated', role: 'authenticated' })
  .setProtectedHeader({ alg: 'ES256', kid: jwk.kid })
  .setIssuer(issuer).setSubject(sub).setIssuedAt().setExpirationTime('10m').sign(privateKey);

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
  return { status: res.status, text, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null };
};

before(async () => {
  await db.connect();
  execFileSync(process.execPath, ['scripts/migrate.mjs'], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: database }, stdio: 'pipe',
  });
  await db.query(`INSERT INTO yamu.accounts (id, role, display_name, enabled) VALUES
    ($1, 'rider', 'PayHere Rider', true) ON CONFLICT (id) DO NOTHING`, [riderId]);
  await db.query("INSERT INTO yamu.accounts(id,role,display_name) VALUES($1,'dispatcher','Finance QA')",[adminId]);
  await db.query("INSERT INTO yamu.staff_access(account_id,scope) VALUES($1,'admin')",[adminId]);
  const r = await db.query(`INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled, auto_offer, map_enabled, pickup_lat, pickup_lon, base_lkr, km_lkr, radius_km)
    VALUES ('Colombo Fort', 'Galle Face', 150000, true, true, true, 6.9344, 79.8428, 300, 120, 15) RETURNING id`);
  routeId = r.rows[0].id;

  await new Promise(resolve => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;
  issuer = `http://127.0.0.1:${mockPort}/auth/v1`;
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  apiPort = probe.address().port;
  await new Promise(resolve => probe.close(resolve));

  api = spawn(process.execPath, ['dist/main.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      APP_ENV: 'local',
      PORT: String(apiPort),
      PUBLIC_API_URL: `http://127.0.0.1:${apiPort}`,
      DATABASE_URL: database,
      SUPABASE_URL: `http://127.0.0.1:${mockPort}`,
      SUPABASE_JWT_ISSUER: issuer,
      SUPABASE_JWKS_URL: `http://127.0.0.1:${mockPort}`,
      SUPABASE_SERVICE_ROLE_KEY: 'mock-service-role-key',
      PICKUP_PIN_SECRET: randomBytes(32).toString('hex'),
      TEXTLK_API_TOKEN: 'test-textlk-token',
      TEXTLK_SENDER_ID: 'YamuTaxi',
      TEXTLK_BASE_URL: `http://127.0.0.1:${mockPort}`,
      PAYHERE_APP_ID:'local-id',PAYHERE_APP_SECRET:'local-secret',
      PAYHERE_LOCAL_MERCHANT_URL:'http://127.0.0.1:'+mockPort,
      PAYHERE_MERCHANT_ID: merchantId,
      PAYHERE_MERCHANT_SECRET: merchantSecret,
      PAYHERE_SANDBOX: 'true',
    },
    stdio: 'pipe',
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${apiPort}/health`)).ok) break; } catch {}
    await new Promise(r2 => setTimeout(r2, 150));
  }
});

after(async () => { api?.kill(); mockServer.close(); await db.end(); });

test('P0-SMS: Text.lk +94 OTP send, rate-limit, wrong-code rejection, verify & replay guard', async () => {
  const cfg = await call('GET', '/v1/auth/sms/config');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.body.enabled, true);
  assert.equal(cfg.body.provider, 'text.lk');

  const sent = await call('POST', '/v1/auth/sms/send', null, { phone: '0771234567', role: 'rider', name: 'Nimal Perera' });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.phone, '+94771234567');
  assert.equal(lastSms.auth, 'Bearer test-textlk-token');
  assert.equal(lastSms.body.recipient, '94771234567');
  assert.equal(lastSms.body.sender_id, 'YamuTaxi');

  const otpMatch = lastSms.body.message.match(/\b(\d{6})\b/);
  assert.ok(otpMatch, 'SMS message must contain 6-digit OTP');
  const otp = otpMatch[1];

  // Rate-limit: immediate resend blocked with 409
  const resend = await call('POST', '/v1/auth/sms/send', null, { phone: '+94771234567', role: 'rider' });
  assert.equal(resend.status, 409);

  // Wrong code rejected
  const bad = await call('POST', '/v1/auth/sms/verify', null, { phone: '+94771234567', code: otp === '000000' ? '999999' : '000000', role: 'rider' });
  assert.equal(bad.status, 409);

  // Valid code succeeds and returns magiclink tokenHash
  const ok = await call('POST', '/v1/auth/sms/verify', null, { phone: '+94771234567', code: otp, role: 'rider' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.verified, true);
  assert.equal(ok.body.tokenHash, 'mock_magiclink_token_hash_123');

  // Replay rejected
  const replay = await call('POST', '/v1/auth/sms/verify', null, { phone: '+94771234567', code: otp, role: 'rider' });
  assert.equal(replay.status, 409);
});

test('P0-PayHere: Local LKR card checkout, auto-submit redirect HTML, MD5 IPN verification & settlement', async () => {
  const cfg = await call('GET', '/v1/payments/config', riderId);
  assert.equal(cfg.status, 200);
  assert.equal(cfg.body.provider, 'payhere');
  assert.equal(cfg.body.cardEnabled, true);
  assert.equal(cfg.body.settlementCurrency, 'LKR');

  const q = await call('POST', '/v1/quotes', riderId, { routeId });
  const trip = await call('POST', '/v1/trips', riderId, { quoteId: q.body.id, paymentMethod: 'card' });
  assert.equal(trip.status, 200);

  const session = await call('POST', `/v1/payments/trips/${trip.body.id}/checkout`, riderId, {});
  assert.equal(session.status, 200);
  assert.equal(session.body.provider, 'payhere');
  assert.equal(session.body.currency, 'LKR');
  assert.ok(session.body.checkoutUrl.includes('/v1/payments/payhere/redirect/'));

  // Redirect bridge returns auto-submitting PayHere sandbox form
  const redir = await fetch(session.body.checkoutUrl);
  assert.equal(redir.status, 200);
  const html = await redir.text();
  assert.ok(html.includes('https://sandbox.payhere.lk/pay/checkout'));
  assert.ok(html.includes(session.body.sessionId));

  // Forged md5sig rejected
  const forged = await fetch(`http://127.0.0.1:${apiPort}/v1/webhooks/payhere`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      merchant_id: merchantId,
      order_id: session.body.sessionId,
      payhere_amount: '1500.00',
      payhere_currency: 'LKR',
      status_code: '2',
      md5sig: 'INVALID_SIG',
    }).toString(),
  });
  assert.equal(forged.status, 400);

  // Official PayHere MD5 signature settles trip to paid
  const md5 = (s) => createHash('md5').update(s, 'utf8').digest('hex').toUpperCase();
  const validSig = md5(`${merchantId}${session.body.sessionId}1500.00LKR2${md5(merchantSecret)}`);
  const ipn = await fetch(`http://127.0.0.1:${apiPort}/v1/webhooks/payhere`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      merchant_id: merchantId,
      order_id: session.body.sessionId,
      payment_id: 'PH-TXN-887766',
      payhere_amount: '1500.00',
      payhere_currency: 'LKR',
      status_code: '2',
      md5sig: validSig,
    }).toString(),
  });
  assert.equal(ipn.status, 200);

  const afterTrip = await call('GET', `/v1/trips/${trip.body.id}`, riderId);
  assert.equal(afterTrip.body.paymentStatus, 'paid');
  const refund=()=>call('POST','/v1/admin/payments/trips/'+trip.body.id+'/refund',adminId,{});
  await db.query("UPDATE yamu.trip_payments SET provider='lankaqr' WHERE trip_id=$1",[trip.body.id]);
  assert.match((await refund()).body.message,/original payment provider/);
  assert.equal(refunds,0);
  await db.query("UPDATE yamu.trip_payments SET provider='payhere' WHERE trip_id=$1",[trip.body.id]);
  assert.equal((await refund()).status,409);
  assert.equal((await call('GET','/v1/trips/'+trip.body.id,riderId)).body.paymentStatus,'paid');
  rejectRefund=false;
  const outcomes=await Promise.all([refund(),refund()]);
  assert.ok(outcomes.some(r=>r.body.refundId==='560034010257'));
  assert.equal((await refund()).body.refundId,'560034010257');
  assert.equal(refunds,2);
  assert.equal((await db.query("SELECT 1 FROM yamu.staff_access_events WHERE target_id=$1 AND action='payhere_refund'",[riderId])).rowCount,1);
  for(const status_code of ['-3','2']){
    const order_id=session.body.sessionId;
    const md5sig=md5(merchantId+order_id+'1500.00LKR'+status_code+md5(merchantSecret));
    const result=await call('POST','/v1/webhooks/payhere',null,{merchant_id:merchantId,order_id,payment_id:'PH-TXN-887766',
      payhere_amount:'1500.00',payhere_currency:'LKR',status_code,md5sig});
    assert.equal(result.status,200);
    assert.equal((await call('GET','/v1/trips/'+trip.body.id,riderId)).body.paymentStatus,'refunded');
  }
});

test('SMS: concurrent resend, five failed attempts, expiry, fresh code and replay',async()=>{
  const phone='+94771234567',role='rider';
  const age=()=>db.query("UPDATE yamu.sms_otp_challenges SET created_at=created_at-interval '1 minute' WHERE phone_e164=$1",[phone]);
  const send=()=>call('POST','/v1/auth/sms/send',null,{phone,role});
  const verify=code=>call('POST','/v1/auth/sms/verify',null,{phone,role,code});
  const current=()=>lastSms.body.message.match(/\b(\d{6})\b/)[1];
  await age();
  assert.deepEqual((await Promise.all([send(),send()])).map(r=>r.status).sort(),[200,409]);
  const correct=current();
  for(const r of await Promise.all(Array.from({length:5},()=>verify('000000'))))assert.equal(r.status,409);
  assert.match((await verify(correct)).body.message,/Too many/);
  await age();
  assert.equal((await send()).status,200);
  await db.query("UPDATE yamu.sms_otp_challenges SET expires_at=now()-interval '1 second' WHERE phone_e164=$1",[phone]);
  assert.match((await verify(current())).body.message,/expired/);
  await age();
  assert.equal((await send()).status,200);
  assert.equal((await verify(current())).status,200);
  assert.equal((await verify(current())).status,409);
});

test('SMS stays disabled without Supabase session configuration',async()=>{
  const {textLkEnabled}=await import('../dist/sms-auth.js');
  const values={TEXTLK_API_TOKEN:'local',TEXTLK_SENDER_ID:'local',PICKUP_PIN_SECRET:'local',SUPABASE_URL:'http://127.0.0.1',SUPABASE_SERVICE_ROLE_KEY:'local'};
  const old={...process.env};
  try{
    Object.assign(process.env,values);
    assert.equal(textLkEnabled(),true);
    process.env.TEXTLK_SENDER_ID='TextLKDemo';
    assert.equal(textLkEnabled(),false);
    process.env.TEXTLK_SENDER_ID=values.TEXTLK_SENDER_ID;
    for(const key of Object.keys(values)){
      delete process.env[key];
      assert.equal(textLkEnabled(),false);
      process.env[key]=values[key];
    }
  } finally {
    for(const key of Object.keys(values)){
      if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key];
    }
  }
});

test('Text.lk invalid success response never reports OTP sent',async()=>{
  invalidSmsResponse=true;
  try{
    const res=await call('POST','/v1/auth/sms/send',null,{phone:'0777654321',role:'driver'});
    assert.equal(res.status,503);
    assert.ok(!res.body.sent);
  }finally{invalidSmsResponse=false;}
});

test('Unverified bank adapters and non-sandbox staging checkout stay disabled',async()=>{
  const {payHereEnabled,payHereRefundEnabled}=await import('../dist/payhere.js');
  const {lankaQrEnabled}=await import('../dist/lankaqr.js');
  const old={...process.env};
  const settings={APP_ENV:'staging',PAYHERE_MERCHANT_ID:'fake',PAYHERE_MERCHANT_SECRET:'test',
    PUBLIC_API_URL:'https://example.test',PAYHERE_SANDBOX:'false',PAYHERE_APP_ID:'',PAYHERE_APP_SECRET:'',
    LANKAQR_MERCHANT_ID:'test',LANKAQR_MERCHANT_NAME:'QA',LANKAQR_BANK_BIN:'test',LANKAQR_MERCHANT_CITY:'Kandy',
    LANKAQR_WEBHOOK_SECRET:'test',LANKAQR_ADAPTER_VERIFIED:'false'};
  try{
    Object.assign(process.env,settings);
    assert.equal(payHereEnabled(),false);
    process.env.PAYHERE_SANDBOX='true';
    assert.equal(payHereEnabled(),true);
    assert.equal(payHereRefundEnabled(),false);
    assert.equal(lankaQrEnabled(),false);
    process.env.LANKAQR_ADAPTER_VERIFIED='true';
    assert.equal(lankaQrEnabled(),true);
    delete process.env.LANKAQR_WEBHOOK_SECRET;
    assert.equal(lankaQrEnabled(),false);
  }finally{
    for(const k of Object.keys(settings)){
      if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];
    }
  }
});
