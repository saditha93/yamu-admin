import {test} from 'node:test';
import assert from 'node:assert/strict';
import {roadDistance,mapsUsage} from '../dist/google-maps.js';

test('Google Routes is disabled without a staging key; failed requests consume allowance',async()=>{
  const prev={env:process.env.APP_ENV,key:process.env.GOOGLE_ROUTES_KEY};
  const original=globalThis.fetch;
  let reserved=0,calls=0;
  const db={pool:{query:async(sql,values)=>{
    if(sql.includes('INSERT')) {
      assert.equal(values[0],250);
      if(reserved===250)return {rowCount:0};
      reserved++;
      return {rowCount:1};
    }
    return {rows:[{today:reserved,month:reserved}]};
  }}};
  const pins={pickup:{latitude:7,longitude:81},dropoff:{latitude:7.01,longitude:81.01}};
  try {
    process.env.APP_ENV='production';
    process.env.GOOGLE_ROUTES_KEY='unit-test';
    assert.equal(await roadDistance(db,pins),undefined);
    process.env.APP_ENV='staging';
    globalThis.fetch=async(url,options)=>{
      calls++;
      assert.equal(url,'https://routes.googleapis.com/directions/v2:computeRoutes');
      assert.equal(JSON.parse(options.body).routingPreference,'TRAFFIC_UNAWARE');
      assert.equal(options.headers['X-Goog-FieldMask'],'routes.distanceMeters,routes.duration');
      return Response.json({routes:[{distanceMeters:2600,duration:'300s'}]});
    };
    assert.deepEqual(await roadDistance(db,pins),{meters:2600,durationSeconds:300});
    reserved=249;
    globalThis.fetch=async()=>{calls++;return new Response(null,{status:503});};
    const results=await Promise.allSettled([roadDistance(db,pins),roadDistance(db,pins)]);
    assert.equal(results.filter(r=>r.status==='rejected').length,2);
    assert.equal(reserved,250);
    assert.equal(calls,2);
    assert.equal((await mapsUsage(db)).monthlyLimit,7750);
  } finally {
    globalThis.fetch=original;
    for(const [name,value] of [['APP_ENV',prev.env],['GOOGLE_ROUTES_KEY',prev.key]]) {
      if(value===undefined)delete process.env[name];else process.env[name]=value;
    }
  }
});
