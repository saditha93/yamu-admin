import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Database } from './database.js';
import type { Pins } from './pricing.js';

const dailyLimit = 250;
const localLimit=10;
// Synthetic routing servers exist only in the isolated integration suite.
const fixtureUrl=(url?:string)=>url&&/^http:\/\/127\.0\.0\.1:\d+$/.test(url)?url:undefined;
const osrmBase=()=>fixtureUrl(process.env.OSRM_BASE_URL);
const nominatimBase=()=>fixtureUrl(process.env.NOMINATIM_BASE_URL);
const freeFallbackEnabled=()=>process.env.NODE_ENV==='test' && !!osrmBase();
const limitFor=(service:'routes'|'geocoding'|'traffic')=>process.env.APP_ENV==='local'?localLimit:service==='traffic'?100:service==='routes'?25:dailyLimit;
const key = (service:'routes'|'geocoding'='routes') => (process.env.APP_ENV === 'staging' || process.env.APP_ENV === 'local'&&!process.env.VERCEL_ENV) ?
  (service==='routes'?process.env.GOOGLE_ROUTES_KEY:process.env.GOOGLE_GEOCODING_KEY) : undefined;

async function osrmRoad(pins: Pins): Promise<Road> {
  const coords = [pins.pickup, ...(pins.stops ?? []), pins.dropoff]
    .map(p => `${p.longitude},${p.latitude}`).join(';');
  const response = await fetch(
    `${osrmBase()}/route/v1/driving/${coords}?overview=full&geometries=polyline`,
    { headers: { 'User-Agent': 'YamuTaxi/1.0 (https://yamu.taxi)' }, signal: AbortSignal.timeout(4500), redirect: 'error' },
  );
  if (!response.ok) throw Error('OSRM failed');
  const data = await response.json() as { code?: string; routes?: { distance?: number; duration?: number; geometry?: string }[] };
  const route = data.routes?.[0];
  const meters = Math.round(Number(route?.distance));
  const durationSeconds = Math.max(1, Math.round(Number(route?.duration)));
  const encodedPolyline = route?.geometry;
  if (data.code !== 'Ok' || !Number.isSafeInteger(meters) || meters < 100 || meters > 1000000 || !Number.isFinite(durationSeconds)) {
    throw Error('OSRM invalid route');
  }
  return {
    meters,
    durationSeconds,
    ...(typeof encodedPolyline === 'string' && encodedPolyline.length >= 4 && encodedPolyline.length <= 200000 ? { encodedPolyline } : {}),
  };
}

async function nominatimSearch(address: string, area?: { latitude: number; longitude: number; radiusKm: number }) {
  const url = new URL(`${nominatimBase()}/search`);
  const params = new URLSearchParams({ q: address, format: 'json', countrycodes: 'lk', limit: '5', addressdetails: '0' });
  if (area) {
    const lat = area.radiusKm / 111;
    const lon = lat / Math.cos(area.latitude * Math.PI / 180);
    params.set('viewbox', `${area.longitude - lon},${area.latitude + lat},${area.longitude + lon},${area.latitude - lat}`);
  }
  url.search = params.toString();
  const response = await fetch(url, {
    headers: { 'User-Agent': 'YamuTaxi/1.0 (https://yamu.taxi)', 'Accept-Language': 'en' },
    signal: AbortSignal.timeout(4500),
    redirect: 'error',
  });
  if (!response.ok) throw Error('Nominatim search failed');
  const rows = await response.json() as { display_name?: string; lat?: string; lon?: string }[];
  return rows
    .map(r => ({ label: typeof r.display_name === 'string' ? r.display_name.trim().slice(0, 200) : '', latitude: Number(r.lat), longitude: Number(r.lon) }))
    .filter(p => p.label.length > 0 && Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
}

async function nominatimReverse(point: Pins['pickup']) {
  const url = new URL(`${nominatimBase()}/reverse`);
  url.search = new URLSearchParams({ lat: String(point.latitude), lon: String(point.longitude), format: 'json', zoom: '18' }).toString();
  const response = await fetch(url, {
    headers: { 'User-Agent': 'YamuTaxi/1.0 (https://yamu.taxi)', 'Accept-Language': 'en' },
    signal: AbortSignal.timeout(4500),
    redirect: 'error',
  });
  if (!response.ok) throw Error('Nominatim reverse failed');
  const data = await response.json() as { display_name?: string };
  const label = typeof data.display_name === 'string' ? data.display_name.trim().slice(0, 200) : null;
  return { label: label || null };
}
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
  return {...result.rows[0],traffic:{...traffic.rows[0],dailyLimit:limitFor('traffic'),monthlyLimit:limitFor('traffic')*31},enabled:!!key(),dailyLimit:limitFor('routes'),monthlyLimit:limitFor('routes')*31,
    geocoding:{...geocoding.rows[0],enabled:!!key('geocoding'),dailyLimit:limitFor('geocoding'),monthlyLimit:limitFor('geocoding')*31}};
}
type Road={meters:number;durationSeconds:number;encodedPolyline?:string};
const routeCaches=new WeakMap<Database,Map<string,{expires:number;result:Promise<Road>}>>();
export async function roadDistance(db: Database, pins: Pins) {
  if(!key() && !freeFallbackEnabled())throw new ServiceUnavailableException('Road fare unavailable. Please try again later.');
  // Reuse a fresh result for preview and category quote, including concurrent taps.
  const id=JSON.stringify([pins.pickup,...(pins.stops??[]),pins.dropoff].map(p=>[p.latitude,p.longitude]));
  let routesCache=routeCaches.get(db);
  if(!routesCache){routesCache=new Map();routeCaches.set(db,routesCache);}
  const cached=routesCache.get(id);
  if(cached&&cached.expires>Date.now())return cached.result;
  const result=fetchRoad(db,pins);
  if(routesCache.size>=128)routesCache.delete(routesCache.keys().next().value!);
  routesCache.set(id,{expires:Date.now()+60000,result});
  try{return await result;}catch(error){if(routesCache.get(id)?.result===result)routesCache.delete(id);throw error;}
}
async function fetchRoad(db:Database,pins:Pins):Promise<Road>{
  const apiKey = key();
  if (apiKey) {
    try {
      await reserve(db,'routes');
      const point = ({latitude,longitude}:Pins['pickup'])=>({location:{latLng:{latitude,longitude}}});
      const response = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes',{
        method:'POST',headers:{'Content-Type':'application/json','X-Goog-Api-Key':apiKey,
          'X-Goog-FieldMask':'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline'},
        body:JSON.stringify({origin:point(pins.pickup),destination:point(pins.dropoff),intermediates:(pins.stops??[]).map(point),travelMode:'DRIVE',
          routingPreference:'TRAFFIC_UNAWARE',computeAlternativeRoutes:false}),
        signal:AbortSignal.timeout(3500),redirect:'error'
      });
      if (!response.ok) throw Error();
      const route=(await response.json()).routes?.[0];
      if (!Number.isSafeInteger(route?.distanceMeters) || route.distanceMeters<100 || route.distanceMeters>1000000 ||
          typeof route.duration!=='string' || !/^\d+s$/.test(route.duration)) throw Error();
      const encodedPolyline=route.polyline?.encodedPolyline;
      if(typeof encodedPolyline!=='string'||encodedPolyline.length<4||encodedPolyline.length>200000)throw Error();
      return {meters:route.distanceMeters,durationSeconds:Number(route.duration.slice(0,-1)),
        ...(typeof encodedPolyline==='string'&&encodedPolyline.length<=200000?{encodedPolyline}: {})};
    } catch (error) {
      if (!freeFallbackEnabled()) {
        if (error instanceof ConflictException) throw error;
        throw new ServiceUnavailableException('Road fare unavailable. Check the stops and try again.');
      }
    }
  }
  if (freeFallbackEnabled()) {
    try { return await osrmRoad(pins); } catch {}
  }
  throw new ServiceUnavailableException('Road fare unavailable. Check the stops and try again.');
}

async function reserve(db:Database,service:'routes'|'geocoding'|'traffic') {
  // Count each attempted request independently of the quote transaction.
  const reserved = await db.pool.query(`INSERT INTO yamu.google_maps_usage(day,service,requests)
    VALUES ((clock_timestamp() AT TIME ZONE 'America/Los_Angeles')::date,$2,1)
    ON CONFLICT(day,service) DO UPDATE SET requests=yamu.google_maps_usage.requests+1
    WHERE yamu.google_maps_usage.requests<$1 RETURNING requests`,[limitFor(service),service]);
  if (!reserved.rowCount) {
    if(service==='routes')throw new ConflictException({code:'ROAD_LIMIT',message:'Daily road fare limit reached. Try again later.'});
    if(service==='geocoding')throw new ConflictException({code:'ADDRESS_LIMIT',message:'Address search limit reached. Select a pin or saved place.'});
    throw new ConflictException('Daily traffic limit reached.');
  }
}
export async function addressSearch(db:Database,address:string,area?:{latitude:number;longitude:number;radiusKm:number}) {
  const apiKey=key('geocoding');
  if (apiKey) {
    try {
      await reserve(db,'geocoding');
      const url=new URL('https://maps.googleapis.com/maps/api/geocode/json');
      const params=new URLSearchParams({address,components:'country:LK',key:apiKey});
      if(area){const lat=area.radiusKm/111;const lon=lat/Math.cos(area.latitude*Math.PI/180);params.set('bounds',`${area.latitude-lat},${area.longitude-lon}|${area.latitude+lat},${area.longitude+lon}`);}
      url.search=params.toString();
      const response=await fetch(url,{signal:AbortSignal.timeout(3500),redirect:'error'});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(data.status==='ZERO_RESULTS')return [];
      if(data.status!=='OK')throw Error();
      return data.results.slice(0,5).map((result:any)=>({label:typeof result.formatted_address==='string'?result.formatted_address.trim().replace(/^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}(?:,\s*|\s+)/i,'').slice(0,200):null,
        latitude:Number(result.geometry.location.lat),longitude:Number(result.geometry.location.lng)})).filter((point:{label:string;latitude:number;longitude:number})=>typeof point.label==='string'&&Number.isFinite(point.latitude)&&Number.isFinite(point.longitude)) as {label:string;latitude:number;longitude:number}[];
    } catch (error) {
      if (!freeFallbackEnabled()) {
        if (error instanceof ConflictException) throw error;
        throw new ServiceUnavailableException('Address search unavailable. Choose a map pin.');
      }
    }
  }
  if (freeFallbackEnabled()) {
    try { return await nominatimSearch(address, area); } catch {}
  }
  throw new ServiceUnavailableException('Address search unavailable. Choose a map pin.');
}

export async function reverseGeocode(db:Database,point:Pins['pickup']){
  const apiKey=key('geocoding');
  if (apiKey) {
    try{
      await reserve(db,'geocoding');
      const url=new URL('https://maps.googleapis.com/maps/api/geocode/json');
      url.search=new URLSearchParams({latlng:`${point.latitude},${point.longitude}`,key:apiKey,language:'en'}).toString();
      const response=await fetch(url,{signal:AbortSignal.timeout(3500),redirect:'error'});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(data.status==='ZERO_RESULTS')return {label:null};
      if(data.status!=='OK')throw Error();
      const result=data.results.find((item:{formatted_address?:string;types?:string[]})=>
        typeof item.formatted_address==='string'&&item.types?.some(type=>['street_address','premise','establishment','point_of_interest','route','plus_code','locality'].includes(type)))??data.results[0];
      const label=typeof result?.formatted_address==='string'?result.formatted_address.trim().replace(/^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}(?:,\s*|\s+)/i,'').slice(0,200):null;
      return {label:label||null};
    }catch(error){
      if (!freeFallbackEnabled()) {
        if (error instanceof ConflictException) throw error;
        throw new ServiceUnavailableException('Place name unavailable.');
      }
    }
  }
  if (freeFallbackEnabled()) {
    try { return await nominatimReverse(point); } catch {}
  }
  throw new ServiceUnavailableException('Place name unavailable.');
}

export async function trafficDuration(db:Database,pins:Pins) {
  const apiKey=key();
  if (apiKey) {
    try {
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
    } catch {
      if (!freeFallbackEnabled()) throw Error('Traffic ETA unavailable');
    }
  }
  if (freeFallbackEnabled()) {
    try { return (await osrmRoad(pins)).durationSeconds; } catch {}
  }
  return undefined;
}
