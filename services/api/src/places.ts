import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header,
  HttpCode, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AccountGuard, type Actor, type ActorRequest } from './auth.js';
import { Database } from './database.js';
import { distance, type Point } from './pricing.js';

const label = z.string().trim().min(1).max(40).regex(/^[^\p{Cc}]+$/u);
const edit = z.discriminatedUnion('action', [
  z.strictObject({action:z.literal('save'),label,latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180)}),
  z.strictObject({action:z.literal('rename'),id:z.uuid(),label}),
  z.strictObject({action:z.literal('remove'),id:z.uuid()}),
  z.strictObject({action:z.literal('clear')}),
]);
const policy = z.strictObject({enabled:z.boolean(),days:z.number().int().min(0).max(90)});
const cleanup = 'DELETE FROM yamu.rider_places WHERE expires_at<=now()';

async function settings(c:PoolClient,rider:string) {
  const result = await c.query('SELECT enabled,days FROM yamu.place_policy WHERE singleton FOR SHARE');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,11))',[rider]);
  return result.rows[0] as {enabled:boolean;days:number};
}

// Called only on first booking, never on a quote, GPS update or request replay.
export async function remember(c:PoolClient,rider:string,route:string,point:Point,address?:string) {
  const name=address?.trim();
  const readable=name && !/^(?:[-+]?\d+(?:\.\d+)?,\s*[-+]?\d+(?:\.\d+)?|Recent destination|Current location|Selected on map)$/i.test(name) ? name : null;
  const {enabled,days} = await settings(c,rider);
  if (!enabled || !days) return;
  await c.query(`INSERT INTO yamu.rider_places(rider_id,route_id,latitude,longitude,expires_at,address_label)
    VALUES ($1,$2,$3,$4,now()+make_interval(days=>$5),$6)
    ON CONFLICT (rider_id,route_id,latitude,longitude) WHERE label IS NULL
    DO UPDATE SET used_at=excluded.used_at,expires_at=excluded.expires_at,
      address_label=coalesce(excluded.address_label,CASE WHEN rider_places.expires_at>now() THEN rider_places.address_label END)`,
    [rider,route,+point.latitude.toFixed(5),+point.longitude.toFixed(5),days,readable]);
  await c.query(`DELETE FROM yamu.rider_places WHERE id IN (
    SELECT id FROM yamu.rider_places WHERE rider_id=$1 AND route_id=$2 AND label IS NULL
    ORDER BY used_at DESC,id DESC OFFSET 10)`,[rider,route]);
}

@Controller('v1')
@UseGuards(AccountGuard)
export class PlacesController {
  constructor(private readonly db:Database) {}

  @Get('places/:route')
  @Header('Cache-Control','private, no-store')
  read(@Req() {actor}:ActorRequest,@Param('route') route:string) {
    return this.places(actor,route);
  }

  @Post('places/:route')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  write(@Req() {actor}:ActorRequest,@Param('route') route:string,@Body() body:unknown) {
    if (actor.role!=='rider') throw new ForbiddenException();
    const parsed=edit.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Check the place name and pin.');
    return this.places(actor,route,parsed.data);
  }

  private async places(actor:Actor,route:string,action?:z.infer<typeof edit>) {
    if (actor.role!=='rider') throw new ForbiddenException();
    if (!z.uuid().safeParse(route).success) throw new NotFoundException();
    try {
      return await this.db.transaction(async c=>{
        const config=await settings(c,actor.id);
        const keys=[actor.id,route];
        await c.query('DELETE FROM yamu.rider_places WHERE rider_id=$1 AND expires_at<=now()',[actor.id]);
        if (action?.action==='clear') {
          await c.query('DELETE FROM yamu.rider_places WHERE rider_id=$1 AND route_id=$2 AND label IS NULL',keys);
        } else if (action?.action==='remove') {
          await c.query('DELETE FROM yamu.rider_places WHERE rider_id=$1 AND route_id=$2 AND id=$3',[...keys,action.id]);
        } else if (action) {
          if (!config.enabled) throw new ConflictException('Places are paused. Reopen places to refresh.');
          if (action.action==='save') {
            const area=(await c.query(`SELECT pickup_lat AS latitude,pickup_lon AS longitude,radius_km
              FROM yamu.service_routes WHERE id=$1 AND enabled AND map_enabled`,[route])).rows[0];
            if (!area || distance(area,action)>area.radius_km*1000) throw new BadRequestException('Choose a pin inside this map area.');
            const count=await c.query('SELECT count(*)::int AS n FROM yamu.rider_places WHERE rider_id=$1 AND route_id=$2 AND label IS NOT NULL',keys);
            if (count.rows[0].n>=20) throw new ConflictException('Remove a saved place first. This area allows 20.');
            await c.query('INSERT INTO yamu.rider_places(rider_id,route_id,label,latitude,longitude) VALUES ($1,$2,$3,$4,$5)',
              [...keys,action.label,action.latitude,action.longitude]);
          } else {
            const result=await c.query('UPDATE yamu.rider_places SET label=$4 WHERE rider_id=$1 AND route_id=$2 AND id=$3 AND label IS NOT NULL',
              [...keys,action.id,action.label]);
            if (!result.rowCount) throw new NotFoundException('Saved place not found.');
          }
        }
        const {rows}=await c.query(`SELECT id,label,used_at AS "usedAt",address_label AS "addressLabel",latitude,longitude FROM yamu.rider_places
          WHERE rider_id=$1 AND route_id=$2 AND (label IS NOT NULL OR expires_at>clock_timestamp())
          ORDER BY CASE lower(label) WHEN 'home' THEN 1 WHEN 'work' THEN 2 ELSE 3 END,used_at DESC,id DESC`,keys);
        return {...config,saved:rows.filter(p=>p.label),recent:rows.filter(p=>!p.label)};
      });
    } catch (error) {
      if ((error as {code?:string}).code==='23505') throw new ConflictException('Name already used. Choose a different name.');
      throw error;
    }
  }

  @Get('admin/places')
  @Header('Cache-Control','private, no-store')
  admin(@Req() {actor}:ActorRequest) {
    return this.stats(actor);
  }

  @Post('admin/places')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  configure(@Req() {actor}:ActorRequest,@Body() body:unknown) {
    if (actor.role!=='dispatcher') throw new ForbiddenException();
    const parsed=policy.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Use 0 to 90 whole days.');
    return this.stats(actor,parsed.data);
  }

  private stats(actor:Actor,change?:z.infer<typeof policy>) {
    if (actor.role!=='dispatcher') throw new ForbiddenException();
    return this.db.transaction(async c=>{
      if (change) {
        await c.query('UPDATE yamu.place_policy SET enabled=$1,days=$2,changed_by=$3,changed_at=now() WHERE singleton',
          [change.enabled,change.days,actor.id]);
        await c.query(`UPDATE yamu.rider_places SET expires_at=used_at+make_interval(days=>$1)
          WHERE label IS NULL AND expires_at>used_at+make_interval(days=>$1)`,[change.days]);
      }
      await c.query(cleanup);
      return (await c.query(`SELECT enabled,days,
        (SELECT count(*)::int FROM yamu.rider_places WHERE label IS NOT NULL) AS saved,
        (SELECT count(*)::int FROM yamu.rider_places WHERE expires_at>now()) AS recent
        FROM yamu.place_policy WHERE singleton`)).rows[0];
    });
  }
}
