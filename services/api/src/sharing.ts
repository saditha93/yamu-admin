import {createHash,randomBytes} from 'node:crypto';
import {Body,Controller,ForbiddenException,Get,Header,HttpCode,NotFoundException,Param,Post,Req,UseGuards} from '@nestjs/common';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';

const active="('assigned','arrived','in_progress')";
const hash=(token:string)=>createHash('sha256').update(token).digest('hex');
const missing=()=>new NotFoundException('This trip link is unavailable or expired.');
function uuid(value:string){const parsed=z.uuid().safeParse(value);if(!parsed.success)throw missing();return parsed.data;}

@Controller('v1')
@UseGuards(AccountGuard)
export class SharingController {
  constructor(private readonly db:Database){}

  @Get('trips/:id/sharing')
  @Header('Cache-Control','private, no-store')
  async status(@Req(){actor}:ActorRequest,@Param('id') id:string){
    const result=await this.db.pool.query(`SELECT EXISTS(SELECT 1 FROM yamu.trip_shares s
      WHERE s.trip_id=t.id AND s.actor_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now()
      AND t.status IN ${active}) AS active FROM yamu.trips t WHERE t.id=$1 AND ($2=t.rider_id OR $2=t.driver_id)`,[uuid(id),actor.id]);
    if(!result.rowCount)throw missing();return result.rows[0];
  }

  @Post('trips/:id/sharing')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async change(@Req(){actor}:ActorRequest,@Param('id') id:string,@Body() body:unknown){
    const parsed=z.strictObject({action:z.enum(['create','revoke'])}).safeParse(body);
    if(!parsed.success)throw missing();
    if(actor.role==='dispatcher')throw new ForbiddenException();
    return this.db.transaction(async client=>{
      const trip=await client.query(`SELECT status FROM yamu.trips WHERE id=$1 AND ($2=rider_id OR $2=driver_id) FOR UPDATE`,[uuid(id),actor.id]);
      if(!trip.rowCount)throw missing();
      if(parsed.data.action==='revoke'){
        await client.query('UPDATE yamu.trip_shares SET revoked_at=now(),revoked_by=$2 WHERE trip_id=$1 AND actor_id=$2 AND revoked_at IS NULL',[id,actor.id]);
        return {active:false};
      }
      if(!['assigned','arrived','in_progress'].includes(trip.rows[0].status))throw missing();
      const token=randomBytes(32).toString('base64url');
      const result=await client.query(`INSERT INTO yamu.trip_shares(trip_id,actor_id,token_hash) VALUES($1,$2,$3)
        ON CONFLICT(trip_id,actor_id) DO UPDATE SET token_hash=excluded.token_hash,created_at=now(),expires_at=now()+interval '4 hours',revoked_at=NULL,revoked_by=NULL
        RETURNING expires_at`,[id,actor.id,hash(token)]);
      return {active:true,token,expiresAt:result.rows[0].expires_at};
    });
  }

  @Get('admin/trips/:id/sharing')
  @Header('Cache-Control','private, no-store')
  async adminStatus(@Req(){actor}:ActorRequest,@Param('id') id:string){
    if(actor.role!=='dispatcher')throw new ForbiddenException();
    const result=await this.db.pool.query(`SELECT a.role,s.created_at AS "createdAt",s.expires_at AS "expiresAt"
      FROM yamu.trip_shares s JOIN yamu.accounts a ON a.id=s.actor_id JOIN yamu.trips t ON t.id=s.trip_id
      WHERE s.trip_id=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND t.status IN ${active}`,[uuid(id)]);
    return {shares:result.rows};
  }

  @Post('admin/trips/:id/sharing')
  @HttpCode(200)
  async adminRevoke(@Req(){actor}:ActorRequest,@Param('id') id:string){
    if(actor.role!=='dispatcher')throw new ForbiddenException();
    await this.db.transaction(async client=>{
      const trip=await client.query('SELECT id FROM yamu.trips WHERE id=$1 FOR UPDATE',[uuid(id)]);
      if(!trip.rowCount)throw missing();
      await client.query('UPDATE yamu.trip_shares SET revoked_at=now(),revoked_by=$2 WHERE trip_id=$1 AND revoked_at IS NULL',[id,actor.id]);
    });
    return {active:false};
  }
}

@Controller('v1/public')
export class SharedTripController {
  constructor(private readonly db:Database){}

  @Post('trip-share')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  @Header('Referrer-Policy','no-referrer')
  async view(@Body() body:unknown){
    const parsed=z.strictObject({token:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).safeParse(body);
    if(!parsed.success)throw missing();
    const result=await this.db.pool.query(`SELECT t.status,q.pickup,coalesce(r.dropoff,q.dropoff) AS dropoff,
      t.completed_stops AS "completedStops",json_build_object('vehicle',t.pickup_identity->>'vehicle','colour',t.pickup_identity->>'colour','plate',t.pickup_identity->>'plate') AS vehicle,
      CASE WHEN l.captured_at>now()-interval '30 seconds' AND l.captured_at<=now()+interval '5 seconds'
      THEN json_build_object('latitude',l.latitude,'longitude',l.longitude,'capturedAt',l.captured_at) END AS position,
      s.expires_at AS "expiresAt" FROM yamu.trip_shares s JOIN yamu.trips t ON t.id=s.trip_id
      JOIN yamu.accounts a ON a.id=s.actor_id AND a.enabled JOIN yamu.quotes q ON q.id=t.quote_id
      LEFT JOIN yamu.route_revisions r ON r.id=t.route_revision_id LEFT JOIN yamu.trip_locations l ON l.trip_id=t.id
      WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND t.status IN ${active}
      AND (s.actor_id=t.rider_id OR s.actor_id=t.driver_id)`,[hash(parsed.data.token)]);
    if(!result.rowCount)throw missing();return result.rows[0];
  }
}
