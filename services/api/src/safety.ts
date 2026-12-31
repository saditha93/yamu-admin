import {BadRequestException,Body,ConflictException,Controller,ForbiddenException,Get,Header,HttpCode,Post,Req,UseGuards} from '@nestjs/common';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';

function parse<T>(schema:z.ZodType<T>,body:unknown):T{
  const value=schema.safeParse(body);if(!value.success)throw new BadRequestException('Check the safety details and try again.');return value.data;
}
function participant({actor}:ActorRequest){if(actor.role==='dispatcher')throw new ForbiddenException();return actor.id;}
function dispatcher({actor}:ActorRequest){if(actor.role!=='dispatcher')throw new ForbiddenException();return actor.id;}
const contact=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('save'),id:z.uuid().optional(),name:z.string().trim().min(1).max(80),phone:z.string().regex(/^\+[1-9]\d{7,14}$/)}),
  z.strictObject({action:z.literal('remove'),id:z.uuid()}),
]);
const point=z.strictObject({latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180),capturedAt:z.number().finite()});
const incident=z.strictObject({requestId:z.string().regex(/^[A-Za-z0-9-]{12,80}$/),category:z.enum(['Unsafe situation','Medical emergency','Accident','Other']),tripId:z.uuid().optional(),location:point.optional()});
const snapshot=`SELECT id,category,trip_id AS "tripId",created_at AS "createdAt",acknowledged_at AS "acknowledgedAt",resolved_at AS "resolvedAt",resolution FROM yamu.safety_incidents`;

@Controller('v1')
@UseGuards(AccountGuard)
export class SafetyController {
  constructor(private readonly db:Database){}

  @Get('safety/preferences')
  @Header('Cache-Control','private, no-store')
  async preferences(@Req() req:ActorRequest){
    const result=await this.db.pool.query(`SELECT coalesce(p.reminders,false) AS reminders,coalesce(p.checks,false) AS checks,
      s.reminders AS "allowReminders",s.checks AS "allowChecks",s.minutes,
      CASE WHEN $2='rider' AND s.ratings THEN (SELECT CASE WHEN count(*)>=5 THEN round(avg(r.stars),1)::float END
        FROM yamu.passenger_reviews r JOIN yamu.trips t ON t.id=r.trip_id WHERE t.rider_id=$1) END AS average
      FROM yamu.safety_policy s LEFT JOIN yamu.safety_preferences p ON p.account_id=$1 AND p.app=$2`,[participant(req),req.actor.role]);
    return result.rows[0];
  }

  @Post('safety/preferences')
  @HttpCode(200)
  async savePreferences(@Req() req:ActorRequest,@Body() body:unknown){
    const input=parse(z.strictObject({reminders:z.boolean(),checks:z.boolean()}),body);
    await this.db.pool.query(`INSERT INTO yamu.safety_preferences(account_id,app,reminders,checks) VALUES($1,$2,$3,$4)
      ON CONFLICT(account_id,app) DO UPDATE SET reminders=excluded.reminders,checks=excluded.checks`,
      [participant(req),req.actor.role,input.reminders,input.checks]);
    return this.preferences(req);
  }

  @Post('passenger-reviews')
  @HttpCode(200)
  async rate(@Req() req:ActorRequest,@Body() body:unknown){
    if(req.actor.role!=='driver')throw new ForbiddenException();
    const {tripId,stars}=parse(z.strictObject({tripId:z.uuid(),stars:z.int().min(1).max(5)}),body);
    const args=[tripId,req.actor.id,stars];
    const result=await this.db.pool.query(`INSERT INTO yamu.passenger_reviews(trip_id,stars)
      SELECT id,$3 FROM yamu.trips WHERE id=$1 AND driver_id=$2 AND passenger_rating_eligible AND status='completed'
      AND (SELECT ratings FROM yamu.safety_policy) ON CONFLICT DO NOTHING`,args);
    if(!result.rowCount && !(await this.db.pool.query(`SELECT 1 FROM yamu.passenger_reviews r JOIN yamu.trips t ON t.id=r.trip_id
        WHERE t.id=$1 AND t.driver_id=$2 AND r.stars=$3`,args)).rowCount)
      throw new ConflictException('This ride cannot be rated.');
    return {stars};
  }

  @Get('admin/safety-policy')
  @Header('Cache-Control','private, no-store')
  async policy(@Req() req:ActorRequest){
    dispatcher(req);
    if(req.actor.scope!=='admin')throw new ForbiddenException();
    return (await this.db.pool.query(`SELECT reminders,checks,ratings,minutes,version,
      (SELECT count(*)::int FROM yamu.passenger_reviews) AS count,
      (SELECT round(avg(stars),1)::float FROM yamu.passenger_reviews) AS average FROM yamu.safety_policy`)).rows[0];
  }

  @Post('admin/safety-policy')
  @HttpCode(200)
  async updatePolicy(@Req() req:ActorRequest,@Body() body:unknown){
    dispatcher(req);
    if(req.actor.scope!=='admin')throw new ForbiddenException();
    const v=parse(z.strictObject({reminders:z.boolean(),checks:z.boolean(),ratings:z.boolean(),minutes:z.int().min(3).max(30),version:z.int().positive()}),body);
    const changed=await this.db.pool.query(`UPDATE yamu.safety_policy SET reminders=$1,checks=$2,ratings=$3,minutes=$4,
      version=version+1 WHERE version=$5`,[v.reminders,v.checks,v.ratings,v.minutes,v.version]);
    if(!changed.rowCount)throw new ConflictException('Settings changed. Reload before saving.');
    return this.policy(req);
  }

  @Get('safety/contacts')
  @Header('Cache-Control','private, no-store')
  async contacts(@Req() req:ActorRequest){return (await this.db.pool.query('SELECT id,name,phone FROM yamu.trusted_contacts WHERE account_id=$1 ORDER BY name,id',[participant(req)])).rows;}

  @Post('safety/contacts')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async changeContact(@Req() req:ActorRequest,@Body() body:unknown){
    const account=participant(req),change=parse(contact,body);
    return this.db.transaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,20))',[account]);
      if(change.action==='remove')await client.query('DELETE FROM yamu.trusted_contacts WHERE id=$1 AND account_id=$2',[change.id,account]);
      else{
        const duplicate=await client.query('SELECT id FROM yamu.trusted_contacts WHERE account_id=$1 AND phone=$2 AND id IS DISTINCT FROM $3::uuid',[account,change.phone,change.id??null]);
        if(duplicate.rowCount)throw new ConflictException('This phone number is already saved.');
        if(change.id){
          const updated=await client.query('UPDATE yamu.trusted_contacts SET name=$3,phone=$4 WHERE id=$1 AND account_id=$2',[change.id,account,change.name,change.phone]);
          if(!updated.rowCount)throw new ConflictException('Contact is unavailable.');
        }else{
          const count=await client.query('SELECT count(*)::int AS n FROM yamu.trusted_contacts WHERE account_id=$1',[account]);
          if(count.rows[0].n>=5)throw new ConflictException('Save up to five trusted contacts.');
          await client.query('INSERT INTO yamu.trusted_contacts(account_id,name,phone) VALUES($1,$2,$3)',[account,change.name,change.phone]);
        }
      }
      return (await client.query('SELECT id,name,phone FROM yamu.trusted_contacts WHERE account_id=$1 ORDER BY name,id',[account])).rows;
    });
  }

  @Get('safety/incident')
  @Header('Cache-Control','private, no-store')
  async myIncident(@Req() req:ActorRequest){return {incident:(await this.db.pool.query(snapshot+' WHERE reporter_id=$1 ORDER BY created_at DESC LIMIT 1',[participant(req)])).rows[0]??null};}

  @Post('safety/incident')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async report(@Req() req:ActorRequest,@Body() body:unknown){
    const account=participant(req),input=parse(incident,body);
    return this.db.transaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,20))',[account]);
      const prior=await client.query(snapshot+' WHERE reporter_id=$1 AND (request_id=$2 OR resolved_at IS NULL) ORDER BY (request_id=$2) DESC LIMIT 1',[account,input.requestId]);
      if(prior.rowCount)return prior.rows[0];
      const trip=await client.query(`SELECT id FROM yamu.trips WHERE ${req.actor.role==='driver'?'driver_id':'rider_id'}=$1 AND ($2::uuid IS NULL OR id=$2) AND status IN ('assigned','arrived','in_progress') LIMIT 2`,[account,input.tripId??null]);
      const now=Date.now();
      const location=input.location&&input.location.capturedAt>=now-30000&&input.location.capturedAt<=now+5000?input.location:null;
      const inserted=await client.query(`INSERT INTO yamu.safety_incidents(reporter_id,trip_id,request_id,category,location,reporter_role) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[account,trip.rowCount===1?trip.rows[0].id:null,input.requestId,input.category,location,req.actor.role]);
      return (await client.query(snapshot+' WHERE id=$1',[inserted.rows[0].id])).rows[0];
    });
  }

  @Get('admin/safety')
  @Header('Cache-Control','private, no-store')
  async queue(@Req() req:ActorRequest){
    const staff=dispatcher(req);
    const result=await this.db.pool.query(`SELECT s.id,s.category,s.trip_id AS "tripId",s.location,s.created_at AS "createdAt",s.acknowledged_at AS "acknowledgedAt",s.resolved_at AS "resolvedAt",s.resolution,a.display_name AS reporter,coalesce(s.reporter_role,a.role::text) AS role,o.display_name AS owner,s.owner_id=$1 AS mine
      FROM yamu.safety_incidents s JOIN yamu.accounts a ON a.id=s.reporter_id LEFT JOIN yamu.accounts o ON o.id=s.owner_id
      ORDER BY (s.resolved_at IS NULL) DESC,s.created_at DESC LIMIT 100`,[staff]);
    return {incidents:result.rows};
  }

  @Post('admin/safety')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async update(@Req() req:ActorRequest,@Body() body:unknown){
    const staff=dispatcher(req),change=parse(z.discriminatedUnion('action',[
      z.strictObject({id:z.uuid(),action:z.literal('acknowledge')}),
      z.strictObject({id:z.uuid(),action:z.literal('resolve'),resolution:z.string().trim().min(3).max(1000)}),
    ]),body);
    const result=change.action==='acknowledge'?await this.db.pool.query(`UPDATE yamu.safety_incidents SET owner_id=$2,acknowledged_at=now() WHERE id=$1 AND resolved_at IS NULL AND owner_id IS NULL`,[change.id,staff]):await this.db.pool.query(`UPDATE yamu.safety_incidents SET resolved_at=now(),resolution=$3 WHERE id=$1 AND owner_id=$2 AND resolved_at IS NULL`,[change.id,staff,change.resolution]);
    if(!result.rowCount)throw new ConflictException('Incident has changed. Refresh the queue.');return {ok:true};
  }
}
