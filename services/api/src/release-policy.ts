import {BadRequestException,Body,ConflictException,Controller,ForbiddenException,Get,Header,HttpCode,Post,Query,Req,UseGuards} from '@nestjs/common';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';

export const suspensionUntil=(id:string)=>`(SELECT max(resume_at) FROM yamu.release_cases
  WHERE driver_id=${id} AND resume_at>now() AND (decision IS NULL OR decision='uphold'))`;

// The trip and driver are locked by the caller. Never apply a retroactive block on login.
export async function evaluateRelease(client:PoolClient,driver:string,trip:string){
  const policy=(await client.query('SELECT * FROM yamu.release_policy WHERE id=1 FOR SHARE')).rows[0];
  if(!policy.enabled)return;
  const rate=(await client.query('SELECT releases,outcomes FROM yamu.release_rates WHERE driver_id=$1',[driver])).rows[0];
  if(!rate||rate.outcomes<policy.minimum||100*rate.releases<policy.threshold*rate.outcomes)return;
  const prior=await client.query(`SELECT 1 FROM yamu.release_cases WHERE driver_id=$1
    AND created_at>=greatest($2::timestamptz,now()-interval '30 days')
    AND (decision IS NULL OR decision='uphold') LIMIT 1`,[driver,policy.enabled_since]);
  await client.query(`INSERT INTO yamu.release_cases(driver_id,trip_id,releases,outcomes,resume_at)
    VALUES($1,$2,$3,$4,CASE WHEN $5::boolean THEN clock_timestamp()+make_interval(mins=>$6) END)`,
    [driver,trip,rate.releases,rate.outcomes,!!prior.rowCount,policy.minutes]);
  if(prior.rowCount)await client.query(`UPDATE yamu.offers SET expires_at=clock_timestamp()
    WHERE driver_id=$1 AND accepted_at IS NULL AND declined_at IS NULL AND expires_at>clock_timestamp()`,[driver]);
}

export const driverNotice=`(SELECT json_build_object('id',c.id,'releases',c.releases,'outcomes',c.outcomes,
  'until',c.resume_at,'appealed',c.appeal IS NOT NULL,'decision',c.decision,'response',c.response)
  FROM yamu.release_cases c WHERE driver_id=$1 AND decision IS DISTINCT FROM 'disabled'
  AND created_at>=(SELECT enabled_since FROM yamu.release_policy WHERE enabled)
  AND (created_at>now()-interval '30 days' OR (appeal IS NOT NULL AND decision IS NULL))
  ORDER BY created_at DESC LIMIT 1)`;

const update=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('policy'),enabled:z.boolean(),minimum:z.int().min(2).max(500),
    threshold:z.int().min(1).max(100),minutes:z.int().min(1).max(1440)}),
  z.strictObject({action:z.literal('review'),id:z.uuid(),decision:z.enum(['excuse','uphold']),response:z.string().trim().min(3).max(400)})
]);

@Controller('v1')
@UseGuards(AccountGuard)
export class ReleasePolicyController{
  constructor(private readonly db:Database){}

  @Post('drivers/me/release-appeals')
  @HttpCode(200)
  async appeal(@Req(){actor}:ActorRequest,@Body() body:unknown){
    if(actor.role!=='driver')throw new ForbiddenException();
    const parsed=z.strictObject({id:z.uuid(),message:z.string().trim().min(3).max(400)}).safeParse(body);
    if(!parsed.success)throw new BadRequestException('Enter an explanation.');
    const {id,message}=parsed.data;
    const result=await this.db.pool.query(`UPDATE yamu.release_cases
      SET appeal=$3,appealed_at=coalesce(appealed_at,clock_timestamp())
      WHERE id=$1 AND driver_id=$2 AND decision IS NULL AND (appeal IS NULL OR appeal=$3)
        AND created_at>now()-interval '30 days'`,[id,actor.id,message]);
    if(!result.rowCount)throw new ConflictException('Refresh your review status.');
    return {received:true};
  }

  @Get('admin/release-policy')
  @Header('Cache-Control','no-store')
  async list(@Req(){actor}:ActorRequest,@Query('page') page='1'){
    if(actor.role!=='dispatcher'||actor.scope!=='admin')throw new ForbiddenException();
    if(!/^[1-9]\d{0,5}$/.test(page))throw new BadRequestException();
    const policy=(await this.db.pool.query('SELECT enabled,minimum,threshold,minutes FROM yamu.release_policy')).rows[0];
    const rows=(await this.db.pool.query(`SELECT c.id,a.display_name AS name,d.plate,c.created_at AS "createdAt",
      r.reason,c.releases,c.outcomes,c.resume_at AS "until",c.appeal,c.decision,c.response
      FROM yamu.release_cases c JOIN yamu.accounts a ON a.id=c.driver_id
      JOIN yamu.driver_releases r USING(trip_id,driver_id)
      LEFT JOIN yamu.driver_checks d ON d.driver_id=c.driver_id
      ORDER BY (c.appeal IS NOT NULL AND c.decision IS NULL) DESC,c.created_at DESC,c.id
      LIMIT 11 OFFSET $1`,[(Number(page)-1)*10])).rows;
    const rates=(await this.db.pool.query(`SELECT a.display_name AS name,d.plate,r.releases,r.outcomes
      FROM yamu.release_rates r JOIN yamu.accounts a ON a.id=r.driver_id
      LEFT JOIN yamu.driver_checks d ON d.driver_id=r.driver_id
      WHERE r.releases>0 ORDER BY r.releases::numeric/r.outcomes DESC,r.outcomes DESC,a.id
      LIMIT 11 OFFSET $1`,[(Number(page)-1)*10])).rows;
    return {policy,cases:rows.slice(0,10),rates:rates.slice(0,10),more:rows.length>10||rates.length>10};
  }

  @Post('admin/release-policy')
  @HttpCode(200)
  async change(@Req(){actor}:ActorRequest,@Body() body:unknown){
    if(actor.role!=='dispatcher'||actor.scope!=='admin')throw new ForbiddenException();
    const parsed=update.safeParse(body);
    if(!parsed.success)throw new BadRequestException('Check the release policy or review details.');
    const input=parsed.data;
    return this.db.transaction(async client=>{
      let target=actor.id;
      if(input.action==='policy'){
        await client.query(`UPDATE yamu.release_policy SET
          enabled_since=CASE WHEN NOT enabled AND $1 THEN clock_timestamp() ELSE enabled_since END,
          enabled=$1,minimum=$2,threshold=$3,minutes=$4 WHERE id=1`,
          [input.enabled,input.minimum,input.threshold,input.minutes]);
        if(!input.enabled)await client.query(`UPDATE yamu.release_cases SET decision='disabled',reviewed_by=$1,reviewed_at=now()
          WHERE decision IS NULL OR (decision='uphold' AND resume_at>now())`,[actor.id]);
      }else{
        const result=await client.query(`UPDATE yamu.release_cases SET decision=$2,response=$3,reviewed_by=$4,reviewed_at=now()
          WHERE id=$1 AND (decision IS NULL OR (decision='uphold' AND $2='excuse'))
          AND ($2='excuse' OR appeal IS NOT NULL) RETURNING driver_id`,[input.id,input.decision,input.response,actor.id]);
        if(!result.rowCount)throw new ConflictException('This case changed. Refresh before reviewing.');
        target=result.rows[0].driver_id;
      }
      await client.query(`INSERT INTO yamu.staff_access_events(actor_id,target_id,action,detail)
        VALUES($1,$2,$3,$4)`,[actor.id,target,'release_'+input.action,
        input.action==='policy'?JSON.stringify(input):input.decision+' · '+input.response]);
      return {saved:true};
    });
  }
}
