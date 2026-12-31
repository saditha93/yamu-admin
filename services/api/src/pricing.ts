import { BadRequestException } from '@nestjs/common';

export type Point = { latitude: number; longitude: number };
export type Tariff = { baseLkr: number; kmLkr: number; radiusKm: number };
export type Pins = { pickup: Point; dropoff: Point; stops?: Point[] };

export function distance(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.latitude - a.latitude) * rad / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) *
    Math.sin((b.longitude - a.longitude) * rad / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function price(center: Point, pins: Pins, tariff: Tariff) {
  for (const pin of [pins.pickup, ...(pins.stops??[]), pins.dropoff]) {
    if (distance(center, pin) > tariff.radiusKm * 1000) {
      throw new BadRequestException('Both pins must be inside the selected service area.');
    }
  }
  const points=[pins.pickup,...(pins.stops??[]),pins.dropoff];
  const legs=points.slice(1).map((point,i)=>distance(points[i],point));
  if(legs.some(m=>m<100))throw new BadRequestException('Keep each stop at least 100 metres apart.');
  const meters=Math.round(legs.reduce((total,m)=>total+m,0));
  if (meters < 100) throw new BadRequestException('Place the pins at least 100 metres apart.');
  const baseMinor = Math.round(tariff.baseLkr * 100);
  const perKmMinor = Math.round(tariff.kmLkr * 100);
  return { meters, baseMinor, perKmMinor, fareMinor: baseMinor + Math.round(meters * perKmMinor / 1000) };
}


export type BookedRates = {
  ridePackage?:{includedKm:number;hours:number};
  baseMinor:number; perKmMinor:number; pricingMode?:string; firstKmIncluded?:number;
  firstKmMinor?:number; extraKmMinor?:number; perMinMinor?:number; minFareMinor?:number; surge?:number;
};

export function roadFare(rates:BookedRates,road:{meters:number;durationSeconds:number}) {
  if(rates.ridePackage){
    const {hours,includedKm}=rates.ridePackage;
    if(road.durationSeconds>hours*3600)throw new BadRequestException('Route exceeds package duration.');
    return rates.baseMinor+Math.round(Math.max(0,road.meters-includedKm*1000)*rates.perKmMinor/1000);
  }
  if(rates.pricingMode!=='tiered')return rates.baseMinor+Math.round(road.meters*rates.perKmMinor/1000);
  const extra=Math.max(0,road.meters/1000-(rates.firstKmIncluded??1));
  // Legacy quotes only stored the multiplied rates.
  const surge=rates.surge??(rates.firstKmMinor ? rates.baseMinor/rates.firstKmMinor :
    rates.extraKmMinor ? rates.perKmMinor/rates.extraKmMinor : 1);
  const gross=(rates.firstKmMinor??0)+extra*(rates.extraKmMinor??0)+road.durationSeconds/60*(rates.perMinMinor??0);
  return Math.max(rates.minFareMinor??0,Math.round(gross*surge));
}
