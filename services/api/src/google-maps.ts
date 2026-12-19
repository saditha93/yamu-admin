import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Database } from './database.js';
import type { Pins } from './pricing.js';

const dailyLimit = 250;
const key = (service:'routes'|'geocoding'='routes') => process.env.APP_ENV === 'staging' ?
  (service==='routes'?process.env.GOOGLE_ROUTES_KEY:process.env.GOOGLE_GEOCODING_KEY) : undefined;
export async function mapsUsage(db: Database) {
  const result = await db.pool.query(`SELECT coalesce(max(requests) FILTER (WHERE day=(now() AT TIME ZONE 'America/Los_Angeles')::date),0)::int AS today,
    coalesce(sum(requests),0)::int AS month FROM yamu.google_maps_usage
    WHERE service='routes' AND day >= date_trunc('month',now() AT TIME ZONE 'America/Los_Angeles')::date`);
  const geocoding = await db.pool.query(`SELECT coalesce(max(requests) FILTER (WHERE day=(now() AT TIME ZONE 'America/Los_Angeles')::date),0)::int AS today,
    coalesce(sum(requests),0)::int AS month FROM yamu.google_maps_usage
    WHERE service='geocoding' AND day >= date_trunc('month',now() AT TIME ZONE 'America/Los_Angeles')::date`);
  const traffic=await db.pool.query(`SELECT coalesce(max(requests) FILTER(WHERE day=(now() AT TIME ZONE 'America/Los_Angeles')::date),0)::int AS today,
    coalesce(sum(requests),0)::int AS month FROM yamu.google_maps_usage
    WHERE service='traffic' AND day>=date_trunc('month',now() AT TIME ZONE 'America/Los_Angeles')::date`);
  return {...result.rows[0],traffic:{...traffic.rows[0],dailyLimit:100,monthlyLimit:3100},enabled:!!key(),dailyLimit:25,monthlyLimit:775,
    geocoding:{...geocoding.rows[0],enabled:!!key('geocoding'),dailyLimit:250,monthlyLimit:7750}};
}
export async function roadDistance(db: Database, pins: Pins) {
  const apiKey = key();
  if (!apiKey) return undefined;
  await reserve(db,'routes');
  const point = ({latitude,longitude}:Pins['pickup'])=>({location:{latLng:{latitude,longitude}}});
  try {
    const response = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes',{
      method:'POST',headers:{'Content-Type':'application/json','X-Goog-Api-Key':apiKey,
        'X-Goog-FieldMask':'routes.distanceMeters,routes.duration'},
      body:JSON.stringify({origin:point(pins.pickup),destination:point(pins.dropoff),intermediates:(pins.stops??[]).map(point),travelMode:'DRIVE',
        routingPreference:'TRAFFIC_UNAWARE',computeAlternativeRoutes:false}),
      signal:AbortSignal.timeout(3500),redirect:'error'
    });
    if (!response.ok) throw Error();
    const route=(await response.json()).routes?.[0];
    if (!Number.isSafeInteger(route?.distanceMeters) || route.distanceMeters<100 || route.distanceMeters>1000000 ||
        typeof route.duration!=='string' || !/^\d+s$/.test(route.duration)) throw Error();
    return {meters:route.distanceMeters,durationSeconds:Number(route.duration.slice(0,-1))};
  } catch {
    throw new ServiceUnavailableException('Road fare unavailable. Try a preset route.');
  }
}

async function reserve(db:Database,service:'routes'|'geocoding'|'traffic') {
  // Count each attempted request independently of the quote transaction.
  const reserved = await db.pool.query(`INSERT INTO yamu.google_maps_usage(day,service,requests)
    VALUES ((clock_timestamp() AT TIME ZONE 'America/Los_Angeles')::date,$2,1)
    ON CONFLICT(day,service) DO UPDATE SET requests=yamu.google_maps_usage.requests+1
    WHERE yamu.google_maps_usage.requests<$1 RETURNING requests`,[service==='traffic'?100:service==='routes'?25:dailyLimit,service]);
  if (!reserved.rowCount) throw new ConflictException('Daily map allowance reached. Choose a pin or preset fare.');
}
export async function addressSearch(db:Database,address:string,area?:{latitude:number;longitude:number;radiusKm:number}) {
  const apiKey=key('geocoding');
  if(!apiKey) throw new ServiceUnavailableException('Address search is unavailable. Choose a map pin.');
  await reserve(db,'geocoding');
  try {
    const url=new URL('https://maps.googleapis.com/maps/api/geocode/json');
    const params=new URLSearchParams({address,components:'country:LK',key:apiKey});
    if(area){const lat=area.radiusKm/111;const lon=lat/Math.cos(area.latitude*Math.PI/180);params.set('bounds',`${area.latitude-lat},${area.longitude-lon}|${area.latitude+lat},${area.longitude+lon}`);}
    url.search=params.toString();
    const response=await fetch(url,{signal:AbortSignal.timeout(3500),redirect:'error'});
    if(!response.ok)throw Error();
    const data=await response.json();
    if(data.status==='ZERO_RESULTS')return [];
    if(data.status!=='OK')throw Error();
    return data.results.slice(0,5).map((result:any)=>({label:result.formatted_address as string,
      latitude:Number(result.geometry.location.lat),longitude:Number(result.geometry.location.lng)})).filter((point:{label:string;latitude:number;longitude:number})=>typeof point.label==='string'&&Number.isFinite(point.latitude)&&Number.isFinite(point.longitude)) as {label:string;latitude:number;longitude:number}[];
  } catch { throw new ServiceUnavailableException('Address search unavailable. Choose a map pin.'); }
}

export async function trafficDuration(db:Database,pins:Pins) {
  const apiKey=key();
  if(!apiKey)return undefined;
  await reserve(db,'traffic');
  const point=({latitude,longitude}:Pins['pickup'])=>({location:{latLng:{latitude,longitude}}});
  const response=await fetch('https://routes.googleapis.com/directions/v2:computeRoutes',{
    method:'POST',headers:{'Content-Type':'application/json','X-Goog-Api-Key':apiKey,
      'X-Goog-FieldMask':'routes.duration'},
    body:JSON.stringify({origin:point(pins.pickup),destination:point(pins.dropoff),intermediates:(pins.stops??[]).map(point),travelMode:'DRIVE',
      routingPreference:'TRAFFIC_AWARE',computeAlternativeRoutes:false}),
    signal:AbortSignal.timeout(3500),redirect:'error'
  });
  if(!response.ok)throw Error('Traffic ETA unavailable');
  const duration=(await response.json()).routes?.[0]?.duration;
  if(typeof duration!=='string'||!/^\d+s$/.test(duration))throw Error('Traffic ETA unavailable');
  return Number(duration.slice(0,-1));
}
