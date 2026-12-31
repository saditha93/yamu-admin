import {remember} from './places.js';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header,
  HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AccountGuard, type ActorRequest } from './auth.js';
import { Database } from './database.js';

const reserve = z.strictObject({quoteId:z.uuid(),pickupAt:z.iso.datetime({offset:true})});
const control = z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('policy'),routeId:z.uuid(),enabled:z.boolean(),
    leadMinutes:z.int().min(10).max(720),horizonDays:z.int().min(1).max(30)}),
  z.strictObject({action:z.literal('cancel'),id:z.uuid(),reason:z.string().trim().min(3).max(120)}),
  z.strictObject({action:z.literal('dispatch'),id:z.uuid()}),
]);
const details = `SELECT s.id,q.category_name AS "categoryName",s.pickup_at AS "pickupAt",q.pickup,coalesce(rev.dropoff,q.dropoff) AS dropoff,coalesce(rev.fare_minor,q.fare_minor) AS "fareMinor",
  coalesce(t.status,s.status) AS status,coalesce(t.cancellation_reason,s.reason) AS reason,
  s.pickup_at BETWEEN now() AND now()+interval '5 minutes' AS due,s.trip_id AS "tripId"
  FROM yamu.scheduled_rides s JOIN yamu.quotes q ON q.id=s.quote_id
  LEFT JOIN yamu.trips t ON t.id=s.trip_id LEFT JOIN yamu.route_revisions rev ON rev.id=t.route_revision_id`;

@Controller('v1')
@UseGuards(AccountGuard)
export class ScheduleController {
  constructor(private readonly db:Database) {}

  @Get('schedules')
  @Header('Cache-Control','private, no-store')
  async read(@Req() {actor}:ActorRequest) {
    if (actor.role!=='rider') throw new ForbiddenException();
    return (await this.db.pool.query(details+`
      WHERE s.rider_id=$1 AND (s.status='scheduled' OR
        (coalesce(t.status,s.status) IN ('failed','cancelled') AND s.acted_by IS DISTINCT FROM $1
          AND coalesce(t.updated_at,s.acted_at)>now()-interval '24 hours'))
      ORDER BY (s.status='scheduled') DESC,s.pickup_at LIMIT 10`,[actor.id])).rows;
  }

  @Post('schedules')
  @Header('Cache-Control','private, no-store')
  async create(@Req() req:ActorRequest,@Body() body:unknown) {
    const {actor}=req;
    if (actor.role!=='rider') throw new ForbiddenException();
    const parsed=reserve.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Check the pickup time.');
    const {quoteId,pickupAt}=parsed.data;
    await this.db.transaction(async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,12))',[actor.id]);
      const quote=await c.query('SELECT id,route_id,map_details,dropoff FROM yamu.quotes WHERE id=$1 AND rider_id=$2 AND promotion_code IS NULL FOR UPDATE',[quoteId,actor.id]);
      if (!quote.rowCount) throw new ConflictException('Request a new fare.');
      const prior=await c.query('SELECT pickup_at=$2 AS same FROM yamu.scheduled_rides WHERE quote_id=$1',[quoteId,pickupAt]);
      if (prior.rows[0]?.same) return;
      if (prior.rowCount || (await c.query('SELECT 1 FROM yamu.trips WHERE quote_id=$1',[quoteId])).rowCount)
        throw new ConflictException('This fare was already used.');
      const pkg=quote.rows[0].map_details?.ridePackage;
      if(pkg && !(await c.query('SELECT 1 FROM yamu.ride_packages WHERE id=$1 AND category_code=$2 AND enabled FOR SHARE',[pkg.id,pkg.categoryCode])).rowCount)
        throw new ConflictException('Package unavailable. Choose another package.');
      const occupied=await c.query(`SELECT count(*)>=5 OR bool_or(abs(extract(epoch FROM pickup_at-$2::timestamptz))<3600) AS busy
        FROM yamu.scheduled_rides WHERE rider_id=$1 AND status='scheduled'`,[actor.id,pickupAt]);
      if (occupied.rows[0].busy) throw new ConflictException('Keep reservations an hour apart, with up to five upcoming rides.');
      const result=await c.query(`INSERT INTO yamu.scheduled_rides(quote_id,rider_id,pickup_at)
        SELECT q.id,q.rider_id,$2::timestamptz FROM yamu.quotes q JOIN yamu.service_routes r ON r.id=q.route_id
        JOIN yamu.vehicle_categories vc ON vc.code=q.category_code AND vc.enabled
        WHERE q.id=$1 AND q.expires_at>clock_timestamp() AND r.enabled AND r.auto_offer AND r.schedule_enabled
        AND (q.map_details IS NULL OR r.map_enabled) AND $2::timestamptz BETWEEN
          clock_timestamp()+make_interval(mins=>r.lead_minutes) AND clock_timestamp()+r.horizon_days*interval '24 hours'
        FOR SHARE OF r`,[quoteId,pickupAt]);
      if (!result.rowCount) throw new ConflictException('Time or fare unavailable. Check the booking window and request a new fare.');
      const source=quote.rows[0];
      if(source.map_details) await remember(c,actor.id,source.route_id,source.map_details.dropoff,source.dropoff);
    });
    return this.read(req);
  }

  private async cancel(id:string,by:string,reason:string,admin=false) {
    const result=await this.db.pool.query(`UPDATE yamu.scheduled_rides SET status='cancelled',acted_at=clock_timestamp(),
      acted_by=$2,reason=$3 WHERE id=$1 AND status='scheduled' AND ($4 OR rider_id=$2)`,[id,by,reason,admin]);
    if (!result.rowCount) throw new ConflictException('Reservation unavailable. Check active rides.');
  }

  @Post('schedules/:id/cancel')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async remove(@Req() req:ActorRequest,@Param('id') id:string) {
    if (req.actor.role!=='rider') throw new ForbiddenException();
    if (!z.uuid().safeParse(id).success) throw new BadRequestException();
    await this.cancel(id,req.actor.id,'Plans changed');
    return this.read(req);
  }

  @Get('admin/schedules')
  @Header('Cache-Control','private, no-store')
  async dashboard(@Req() {actor}:ActorRequest) {
    if (actor.role!=='dispatcher') throw new ForbiddenException();
    const routes=await this.db.pool.query(`SELECT id,pickup,dropoff,auto_offer AS "automatic",
      schedule_enabled AS enabled,lead_minutes AS "leadMinutes",horizon_days AS "horizonDays"
      FROM yamu.service_routes WHERE enabled AND pickup_lat IS NOT NULL ORDER BY pickup,id`);
    const items=await this.db.pool.query(details+` WHERE s.status='scheduled' OR
      coalesce(t.updated_at,s.acted_at)>now()-interval '24 hours'
      ORDER BY (s.status='scheduled') DESC,CASE WHEN s.status='scheduled' THEN s.pickup_at END,
        coalesce(t.updated_at,s.acted_at) DESC LIMIT 100`);
    return {routes:routes.rows,items:items.rows};
  }

  @Post('admin/schedules')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async change(@Req() req:ActorRequest,@Body() body:unknown) {
    if (req.actor.role!=='dispatcher') throw new ForbiddenException();
    const parsed=control.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Check schedule settings.');
    const input=parsed.data;
    const by=req.actor.id;
    if (input.action==='policy') {
      const result=await this.db.pool.query(`UPDATE yamu.service_routes SET schedule_enabled=$2,
        lead_minutes=$3,horizon_days=$4,schedule_editor=$5,schedule_edited_at=clock_timestamp()
        WHERE id=$1 AND enabled AND pickup_lat IS NOT NULL`,
        [input.routeId,input.enabled,input.leadMinutes,input.horizonDays,by]);
      if (!result.rowCount) throw new ConflictException('Route unavailable.');
    } else if (input.action==='cancel') await this.cancel(input.id,by,input.reason,true);
    else {
      const result=await this.db.pool.query('SELECT yamu.dispatch_due($1,$2) AS processed',[input.id,by]);
      if (!result.rows[0].processed) throw new ConflictException('Refresh the list. Only due reservations can be dispatched.');
    }
    return this.dashboard(req);
  }
}
