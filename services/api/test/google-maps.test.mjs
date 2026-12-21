import {test} from 'node:test';
import assert from 'node:assert/strict';
import {roadDistance,mapsUsage} from '../dist/google-maps.js';

test('Google Routes is disabled without a staging key; failed requests consume allowance',async()=>{
  const prev={env:process.env.APP_ENV,key:process.env.GOOGLE_ROUTES_KEY};
  const original=globalThis.fetch;
  let reserved=0,calls=0;
  const db={pool:{query:async(sql,values)=>{
    if(sql.includes('INSERT')) {
      assert.equal(values[0],25);
      if(reserved===25)return {rowCount:0};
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
      assert.equal(options.headers['X-Goog-FieldMask'],'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline');
      return Response.json({routes:[{distanceMeters:2600,duration:'300s',polyline:{encodedPolyline:'_p~iF~ps|U_ulLnnqC'}}]});
    };
    assert.deepEqual(await roadDistance(db,pins),{meters:2600,durationSeconds:300,encodedPolyline:'_p~iF~ps|U_ulLnnqC'});
    assert.deepEqual(await roadDistance(db,pins),{meters:2600,durationSeconds:300,encodedPolyline:'_p~iF~ps|U_ulLnnqC'});
    assert.equal(calls,1);
    reserved=24;
    globalThis.fetch=async()=>{calls++;return new Response(null,{status:503});};
    const next={...pins,dropoff:{latitude:7.02,longitude:81.02}};
    const results=await Promise.allSettled([roadDistance(db,next),roadDistance(db,next)]);
    assert.equal(results.filter(r=>r.status==='rejected').length,2);
    assert.equal(reserved,25);
    assert.equal(calls,2);
    assert.equal((await mapsUsage(db)).monthlyLimit,775);
  } finally {
    globalThis.fetch=original;
    for(const [name,value] of [['APP_ENV',prev.env],['GOOGLE_ROUTES_KEY',prev.key]]) {
      if(value===undefined)delete process.env[name];else process.env[name]=value;
    }
  }
});

test('address suggestions bias nearby area and reserve the existing geocoding quota',async()=>{
  const original=globalThis.fetch,env=process.env.APP_ENV,old=process.env.GOOGLE_GEOCODING_KEY;
  const {addressSearch}=await import('../dist/google-maps.js');
  let calls=0,reserved=249;
  const db={pool:{query:async(_sql,values)=>{assert.deepEqual(values,[250,'geocoding']);if(reserved===250)return {rowCount:0};reserved++;return {rowCount:1};}}};
  try{
    process.env.APP_ENV='staging';process.env.GOOGLE_GEOCODING_KEY='unit-test';
    globalThis.fetch=async url=>{calls++;const p=new URL(url).searchParams;assert.equal(p.get('components'),'country:LK');assert.equal(p.get('address'),'Station');assert.ok(p.get('bounds'));return Response.json({status:'OK',results:[{formatted_address:'Station, Sri Lanka',geometry:{location:{lat:7,lng:81}}}]});};
    assert.deepEqual(await addressSearch(db,'Station',{latitude:7,longitude:81,radiusKm:15}),[{label:'Station, Sri Lanka',latitude:7,longitude:81}]);
    await assert.rejects(()=>addressSearch(db,'Station',{latitude:7,longitude:81,radiusKm:15}));assert.equal(calls,1);
  }finally{globalThis.fetch=original;for(const [key,value] of [['APP_ENV',env],['GOOGLE_GEOCODING_KEY',old]]){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
