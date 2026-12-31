// Local-only. Never migrate, truncate or seed the supplied database.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {Agent,createServer,request} from 'node:http';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import pg from 'pg';
import {SignJWT,generateKeyPair,exportJWK} from 'jose';

const url=new URL(process.env.TEST_DATABASE_URL);
assert.ok(['postgres:','postgresql:'].includes(url.protocol)&&url.hostname==='127.0.0.1'&&
 url.pathname==='/yamu_test'&&!url.search&&!url.hash,'Use local yamu_test without connection options');
function limit(key,def,max){
 const n=Number(process.env[key]??def);
 assert.ok(Number.isInteger(n)&&n>=1&&n<=max,key+' outside allowed range');
 return n;
}
const size=limit('RIDES',16,128),rounds=limit('ROUNDS',3,10);
const waves=limit('GPS_WAVES',1,30);
const restart=process.env.RESTART_API==='1';
const mixed=process.env.MIXED_SECONDS ? limit('MIXED_SECONDS',60,180) : 0;
if(mixed)assert.equal(rounds,1,'Mixed traffic uses a single timed round');
const late=process.env.LATE_DRIVERS==='1'?Math.ceil(size/2):0;
// Migration and API children deliberately inherit no credentials or external services.
if (!url.username) url.username = process.env.USER || process.env.USERNAME || '';
const parent=new pg.Client({connectionString:url.href});
const name='yamu_load_'+randomBytes(8).toString('hex');
url.pathname='/'+name;
const db=new pg.Client({connectionString:url.href});
const {privateKey,publicKey}=await generateKeyPair('ES256');
const key={...await exportJWK(publicKey),kid:'load',alg:'ES256'};
const auth=createServer((req,res)=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({keys:[key]})));
const listen=async server=>{
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 return server.address().port;
};
let api,base,issuer,created=false,launch,restartMs;
const gpsWindows=[];
let duringRestart=0, mixedMs, committedBeforeReplay;
const samples=new Map();
function record(label,ms){
 if(!samples.has(label))samples.set(label,[]);
 samples.get(label).push(ms);
}
function summary(){
 const metrics={};
 for(const [label,values] of samples){
  values.sort((a,b)=>a-b);
  const pct=p=>Number(values[Math.ceil(values.length*p/100)-1].toFixed(2));
  metrics[label]={count:values.length,p50:pct(50),p95:pct(95),p99:pct(99),max:pct(100)};
 }
 return metrics;
}
const sign=(id,aal='aal1')=>new SignJWT({aal}).setProtectedHeader({alg:'ES256',kid:'load'})
 .setIssuer(issuer).setSubject(id).setAudience('authenticated').setExpirationTime('10m').sign(privateKey);
// Finish outstanding HTTP operations before tearing down the API on an assertion failure.
async function batch(tasks){
 const results=await Promise.allSettled(tasks);
 const failed=results.find(item=>item.status==='rejected');
 if(failed)throw failed.reason;
 return results.map(item=>item.value);
}
// Reuse a bounded set of connections. Requests queued for a socket still
// count toward latency and the deadline, including synchronized GPS bursts.
const transport=new Agent({keepAlive:true,maxSockets:64,maxFreeSockets:64});
async function call(label,token,path,body){
 const start=performance.now();
 const {status,data}=await new Promise((resolve,reject)=>{
  const payload=body===undefined?undefined:JSON.stringify(body);
  const req=request(base+'/v1/'+path,{
   agent:transport,method:payload===undefined?'GET':'POST',signal:AbortSignal.timeout(10000),
   headers:{authorization:'Bearer '+token,'content-type':'application/json',
    ...(payload===undefined?{}:{'content-length':Buffer.byteLength(payload)})},
  },res=>{
   res.setEncoding('utf8');
   let json='';
   res.on('data',chunk=>{json+=chunk;});
   res.on('error',reject);
   res.on('end',()=>{
    try{resolve({status:res.statusCode,data:JSON.parse(json)});}
    catch(error){reject(error);}
   });
  });
  req.on('error',reject);
  req.end(payload);
 }).catch(error=>{throw new Error(label+' request failed',{cause:error});});
 assert.equal(status,path==='quotes'?201:200,label+' returned '+status);
 record(label,performance.now()-start);
 return data;
}
async function setup(){
 await parent.connect();
 await parent.query('CREATE DATABASE '+name);
 created=true;
 await db.connect();
 await db.query('CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY,phone text,phone_confirmed_at timestamptz,email text,email_confirmed_at timestamptz)');
 const env={PATH:process.env.PATH,APP_ENV:'local',NODE_ENV:'test',DATABASE_URL:url.href};
 execFileSync(process.execPath,['scripts/migrate.mjs'],{env});
 issuer='http://127.0.0.1:'+await listen(auth)+'/auth/v1';
 const probe=createServer(),port=await listen(probe);
 await new Promise(resolve=>probe.close(resolve));
 base='http://127.0.0.1:'+port;
 const secret=randomBytes(32).toString('hex');
 launch=async()=>{
  api=spawn(process.execPath,['dist/main.js'],{env:{...env,PORT:String(port),SUPABASE_URL:issuer.split('/auth')[0],
   SUPABASE_JWKS_URL:issuer+'/jwks',PICKUP_PIN_SECRET:secret},stdio:['ignore','ignore','inherit']});
  for(let i=0;i<80;i++){
   if(api.exitCode!==null)throw Error('Local API stopped');
   if(await fetch(base+'/health/ready').then(r=>r.ok).catch(()=>false))return;
   await sleep(100);
  }
  throw Error('Local API not ready');
 };
 await launch();
}

async function benchmark(){
 const routeId=(await db.query(`INSERT INTO yamu.service_routes(pickup,dropoff,fare_minor,auto_offer,pickup_lat,pickup_lon)
 VALUES ('Load origin','Load destination',65000,true,6.9271,79.8612) RETURNING id`)).rows[0].id;
 const staff=randomUUID(),admin=await sign(staff,'aal2');
 await db.query("INSERT INTO yamu.accounts(id,display_name,role) VALUES($1,'Test dispatch','dispatcher')",[staff]);
 await db.query("INSERT INTO yamu.staff_access(account_id,scope) VALUES($1,'admin')",[staff]);
 const fleet=[];
 for(let i=0;i<size;i++){
  const rider=randomUUID(),driver=randomUUID();
  await db.query("INSERT INTO yamu.accounts(id,display_name,role) VALUES($1,'Test rider','rider'),($2,'Test driver','driver')",[rider,driver]);
  await db.query(`INSERT INTO yamu.driver_checks(driver_id,full_name,plate,vehicle,colour,licence_until,insurance_until,licence,registration,insurance,status,category_code)
   VALUES($1,'Test driver',$2,'Test car','Blue',current_date+90,current_date+90,'ok','ok','ok','approved','standard')`,[driver,'QA'+(1000+i)]);
  fleet.push({r:await sign(rider),d:await sign(driver),driver});
 }
 const tracking='drivers/me/tracking';
 const durations=[];
 const bringOnline=async (person,i)=>{
   const {lease}=await call('online',person.d,tracking,{action:'start'});
   person.lease=lease;
   const fix=await call('gps',person.d,tracking,{action:'fix',lease,point:{latitude:6.9271+i*.0001,longitude:79.8612,capturedAt:Date.now()}});
   assert.equal(fix.online,true);
 };
 let extra;
 if(late){
  const id=randomUUID();
  await db.query("INSERT INTO yamu.accounts(id,display_name,role) VALUES($1,'Cancelled rider','rider')",[id]);
  extra=await sign(id);
 }
 for(let round=0;round<rounds;round++){
  await batch(fleet.slice(0,size-late).map(bringOnline));
  if(waves>1){
   assert.equal(late,0,'Run GPS and delayed drivers separately');
   const begin=performance.now();
   for(let w=0;w<waves;w++){
    await batch(fleet.map(async({d,lease},i)=>{
     const fix=await call('idleGps',d,tracking,{action:'fix',lease,point:{latitude:6.9271+i*.0001,longitude:79.8612,capturedAt:Date.now()}});
     assert.equal(fix.online,true);
    }));
   }
   gpsWindows.push(performance.now()-begin);
  }
  const started=performance.now();
  const quotes=await batch(fleet.map(({r})=>call('quote',r,'quotes',{routeId})));
  const trips=new Map();
  // Terminate only the disposable child under booking load. Replay original
  // quotes after readiness, including requests with an unknown commit outcome.
  if(restart && round===0){
   const pending=Promise.allSettled(fleet.map(({r},i)=>call('beforeRestart',r,'trips',{quoteId:quotes[i].id,paymentMethod:'cash'})));
   // Observe at least one commit before interruption without altering the workload.
   const deadline=performance.now()+5000;
   while(performance.now()<deadline){
    if((await db.query('SELECT 1 FROM yamu.trips LIMIT 1')).rowCount)break;
    await sleep(5);
   }
   const down=performance.now();
   const exited=once(api,'exit');
   api.kill('SIGKILL');
   await exited;
   const results=await pending;
   duringRestart=results.filter(r=>r.status==='rejected').length;
   assert.ok(duringRestart>0,'No interrupted bookings');
   committedBeforeReplay=(await db.query('SELECT count(*)::int n FROM yamu.trips')).rows[0].n;
   assert.ok(committedBeforeReplay>0,'No bookings persisted before restart');
   await launch();
   restartMs=Math.round(performance.now()-down);
  }
  await batch(fleet.map(async ({r},i)=>{
   const request={quoteId:quotes[i].id,paymentMethod:'cash'};
   const begin=performance.now();
   const trip=await call('book',r,'trips',request);
   assert.equal(trip.status,'requested');
   trips.set(trip.id,{r,begin,fare:quotes[i].fareMinor,request});
  }));
  assert.equal(trips.size,size);
  if(late){
   const early=await db.query('SELECT trip_id,driver_id FROM yamu.offers WHERE trip_id=ANY($1::uuid[])',[[...trips.keys()]]);
   assert.equal(early.rowCount,size-late);
   assert.equal(new Set(early.rows.map(o=>o.driver_id)).size,size-late);
   const waiting=new Set(trips.keys());
   for(const row of early.rows)assert.ok(waiting.delete(row.trip_id));
   const quote=await call('extraQuote',extra,'quotes',{routeId});
   const cancelled=await call('extraBook',extra,'trips',{quoteId:quote.id});
   assert.equal((await call('cancel',extra,'trips/'+cancelled.id+'/cancel',{})).status,'cancelled');
   const begin=performance.now();
   await batch(fleet.slice(size-late).map((person,i)=>bringOnline(person,size-late+i)));
   const recovered=await db.query('SELECT trip_id FROM yamu.offers WHERE trip_id=ANY($1::uuid[])',[[...waiting,cancelled.id]]);
   assert.equal(recovered.rowCount,late);
   for(const row of recovered.rows)assert.ok(waiting.delete(row.trip_id),'Cancelled or duplicate ride offered');
   record('waitingBatchRecovery',performance.now()-begin);
   assert.equal((await call('cancelCheck',admin,'trips/'+cancelled.id)).status,'cancelled');
  }
  const offers=await batch(fleet.map(async ({d})=>{
   const list=await call('offers',d,'drivers/me/offers');
   assert.equal(list.length,1,'Every available driver must have one offer');
   const trip=trips.get(list[0].tripId);
   assert.ok(trip,'Unexpected offer');
   record('bookToOfferVisible',performance.now()-trip.begin);
   return list[0];
  }));
  assert.equal(new Set(offers.map(o=>o.tripId)).size,size,'Duplicate dispatch');
  await batch(fleet.map(async ({d,driver,lease},i)=>{
   const {id,tripId}=offers[i],trip=trips.get(tripId);
   const path='trips/'+tripId;
   const accept='offers/'+id+'/accept';
   const assigned=await call('accept',d,accept,{});
   assert.equal(assigned.id,tripId);
   assert.equal(assigned.status,'assigned');
   trip.driver=driver;
   record('bookToAssigned',performance.now()-trip.begin);
   if(i===0){
    assert.equal((await call('retryAccept',d,accept,{})).id,tripId);
    assert.equal((await call('retryBook',trip.r,'trips',trip.request)).id,tripId);
   }
   const fix=await call('tripGps',d,tracking,{action:'fix',lease,point:{latitude:6.9271,longitude:79.8612,capturedAt:Date.now()}});
   assert.equal(fix.sharing,true);
   assert.equal((await call('arrive',d,path+'/arrive',{})).status,'arrived');
   const {pickupPin}=await call('pickup',trip.r,path);
   assert.match(pickupPin,/^\d{4}$/);
   assert.equal((await call('start',d,path+'/start',{pin:pickupPin})).status,'in_progress');
   if(!mixed)await finish(d,tripId);
  }));
  if(mixed){
   const start=performance.now();
   async function stream(interval,work){
    for(let elapsed=0;elapsed<mixed*1000;elapsed+=interval){
     await sleep(Math.max(0,start+elapsed-performance.now()));
     await work();
    }
   }
   await batch([
    stream(5000,()=>batch(fleet.map(async({d,lease},i)=>{
     const result=await call('movingGps',d,tracking,{action:'fix',lease,point:{latitude:6.9271+i*.0001,longitude:79.8612,capturedAt:Date.now()}});
     assert.equal(result.sharing,true);
    }))),
    stream(3000,()=>batch(fleet.flatMap(({d},i)=>{
     const id=offers[i].tripId;
     return [[d,'trips/'+id,'driverStatus'],[trips.get(id).r,'trips/active','riderStatus']].map(async([token,path,label])=>{
      const response=await call(label,token,path);
      const active=label==='riderStatus'?response.trip:response;
      assert.equal(active.id,id);
      assert.equal(active.status,'in_progress');
     });
    }))),
    stream(5000,()=>batch(['trips','drivers'].map(async kind=>{
     const rows=await call('admin-'+kind,admin,'admin/'+kind);
     assert.ok(Array.isArray(rows)&&rows.length>0);
    }))),
    sleep(mixed*1000),
   ]);
   mixedMs=Math.round(performance.now()-start);
  }
  if(mixed)await batch(fleet.map(({d},i)=>finish(d,offers[i].tripId)));
  async function finish(d,id){
   const trip=trips.get(id),path='trips/'+id;
   assert.equal((await call('complete',d,path+'/complete',{})).status,'completed');
   await batch([trip.r,d,admin].map(async token=>{
    const receipt=await call('receipt',token,path);
    assert.equal(receipt.status,'completed');
    assert.equal(receipt.fareMinor,trip.fare);
    assert.equal(receipt.paymentMethod,'cash');
   }));
  }
  durations.push(performance.now()-started);
  const {rows}=await db.query(`SELECT c.*, (SELECT count(*)::int FROM yamu.offers o WHERE o.trip_id=c.trip_id) offers,
   (SELECT array_agg(status ORDER BY version) FROM yamu.trip_events e WHERE e.trip_id=c.trip_id) states
   FROM yamu.cash_receipts c WHERE trip_id=ANY($1::uuid[])`,[[...trips.keys()]]);
  assert.equal(rows.length,size);
  for(const row of rows){
   const trip=trips.get(row.trip_id);
   assert.equal(row.driver_id,trip.driver);
   assert.equal(row.fare_minor,trip.fare);
   assert.equal(row.offers,1);
   assert.deepEqual(row.states,['requested','assigned','arrived','in_progress','completed']);
  }
  await batch(fleet.map(({d,lease})=>call('offline',d,tracking,{action:'stop',lease})));
 }
 const count=size*rounds;
 assert.equal((await db.query('SELECT count(*)::int n FROM yamu.trips')).rows[0].n,count+(late?rounds:0));
 const elapsed=durations.reduce((a,b)=>a+b,0);
 const metrics=summary();
 const idleGpsPerSecond=gpsWindows.length?Number((1000*size*waves*rounds/gpsWindows.reduce((a,b)=>a+b)).toFixed(2)):undefined;
 console.log(JSON.stringify({committedBeforeReplay,mixedMs,idleGpsPerSecond,restartMs,interrupted:duringRestart,concurrency:size,rounds,lateDrivers:late,recovered:late*rounds,cancelled:late?rounds:0,completed:count,receipts:count,
  simulatedTripsPerSecond:Number((count*1000/elapsed).toFixed(2)),roundMs:durations.map(Math.round),milliseconds:metrics},null,2));
 if(process.env.MAX_ASSIGN_P95_MS)assert.ok(metrics.bookToAssigned.p95<=limit('MAX_ASSIGN_P95_MS',0,60000),'Assignment p95 exceeded budget');
}

try{
 await setup();
 await benchmark();
}finally{
 transport.destroy();
 if(api&&api.exitCode===null&&api.signalCode===null){
  const done=once(api,'exit');
  api.kill();
  await done;
 }
 auth.close();
 await db.end();
 if(created)await parent.query('DROP DATABASE '+name+' WITH (FORCE)');
 await parent.end();
}
