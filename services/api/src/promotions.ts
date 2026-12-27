import {BadRequestException,ConflictException,Controller,ForbiddenException,Get,Header,HttpCode,Post,Req,Body,UseGuards} from '@nestjs/common';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';
import type {PoolClient} from 'pg';

const code=z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3,24}$/);
const campaign=z.strictObject({code,enabled:z.boolean(),percent:z.int().min(0).max(100),fixedMinor:z.int().min(0).max(10000000),
 expiresAt:z.iso.datetime({offset:true}),maxUses:z.int().min(1).max(100000),perRider:z.int().min(1).max(100),
 budgetMinor:z.int().min(1).max(2000000000),firstRide:z.boolean(),categoryCode:z.string().nullable(),routeId:z.uuid().nullable()});

export async function discount(client:PoolClient,quoteId:string,riderId:string,promo:string){
 const row=(await client.query(`SELECT p.*,q.fare_minor,q.category_code AS vehicle,q.route_id AS route
  FROM yamu.promotions p CROSS JOIN yamu.quotes q WHERE p.code=$3 AND q.id=$1 AND q.rider_id=$2
  AND q.expires_at>clock_timestamp() FOR UPDATE OF p`,[quoteId,riderId,promo])).rows[0];
 if(!row||!row.enabled||(row.owner_id&&row.owner_id!==riderId)||Date.parse(row.expires_at)<=Date.now()||(row.category_code&&row.category_code!==row.vehicle)||(row.route_id&&row.route_id!==row.route))
  throw new ConflictException('Promotion unavailable for this ride.');
 const usage=(await client.query(`SELECT count(*)::int uses,count(*) FILTER(WHERE r.rider_id=$2)::int own,
  coalesce(sum(discount_minor),0)::float8 spent FROM yamu.promotion_redemptions r JOIN yamu.trips t ON t.id=r.trip_id
  WHERE r.code=$1 AND t.status<>'cancelled'`,[promo,riderId])).rows[0];
 if(row.first_ride&&(await client.query("SELECT 1 FROM yamu.trips WHERE rider_id=$1 AND status<>'cancelled' LIMIT 1",[riderId])).rowCount)
  throw new ConflictException('Promotion is for your first ride.');
 const value=Math.min(row.fare_minor,row.fixed_minor||Math.round(row.fare_minor*row.percent/100));
 if(!value||usage.uses>=row.max_uses||usage.own>=row.per_rider||usage.spent+value>Number(row.budget_minor))throw new ConflictException('Promotion limit reached.');
 return value;
}

@Controller('v1')
@UseGuards(AccountGuard)
export class PromotionsController {
 constructor(private readonly db:Database){}
 @Get('promotions/available')
 @Header('Cache-Control','no-store')
 async available(@Req(){actor}:ActorRequest){
  if(actor.role!=='rider')throw new ForbiddenException();
  const rows=(await this.db.pool.query(
   `SELECT p.code,p.percent,p.fixed_minor AS "fixedMinor",p.expires_at AS "expiresAt",
      p.first_ride AS "firstRide",p.category_code AS "categoryCode"
    FROM yamu.promotions p
    WHERE p.enabled AND p.owner_id IS NULL AND p.expires_at>clock_timestamp()
      AND (SELECT count(*) FROM yamu.promotion_redemptions r JOIN yamu.trips t ON t.id=r.trip_id
           WHERE r.code=p.code AND t.status<>'cancelled') < p.max_uses
      AND (SELECT count(*) FROM yamu.promotion_redemptions r JOIN yamu.trips t ON t.id=r.trip_id
           WHERE r.code=p.code AND r.rider_id=$1 AND t.status<>'cancelled') < p.per_rider
    ORDER BY p.percent DESC, p.fixed_minor DESC, p.expires_at ASC LIMIT 8`,
   [actor.id],
  )).rows;
  return rows;
 }
 @Post('promotions/preview')
 @HttpCode(200)
 @Header('Cache-Control','no-store')
 async preview(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='rider')throw new ForbiddenException();
  const parsed=z.strictObject({quoteId:z.uuid(),code:code.nullable()}).safeParse(body);
  if(!parsed.success)throw new BadRequestException('Check promotion code.');
  const input=parsed.data;
  return this.db.transaction(async client=>{
   const quote=(await client.query(`SELECT fare_minor FROM yamu.quotes WHERE id=$1 AND rider_id=$2 AND expires_at>clock_timestamp()
     AND NOT EXISTS(SELECT FROM yamu.trips WHERE quote_id=$1) AND NOT EXISTS(SELECT FROM yamu.scheduled_rides WHERE quote_id=$1) FOR UPDATE`,[input.quoteId,actor.id])).rows[0];
   if(!quote)throw new ConflictException('Request a new quote.');
   const value=input.code?await discount(client,input.quoteId,actor.id,input.code):0;
   await client.query('UPDATE yamu.quotes SET promotion_code=$2,discount_minor=$3 WHERE id=$1',[input.quoteId,input.code,value]);
   return {promotionCode:input.code,discountMinor:value,fareMinor:quote.fare_minor-value,originalFareMinor:quote.fare_minor};
  });
 }
 @Get('referrals')
 @Header('Cache-Control','no-store')
 async referrals(@Req(){actor}:ActorRequest){
  if(actor.role!=='rider')throw new ForbiddenException();
  const policy=(await this.db.pool.query('SELECT enabled,reward_minor AS "rewardMinor" FROM yamu.referral_policy')).rows[0];
  await this.db.pool.query('INSERT INTO yamu.referral_codes(rider_id) VALUES($1) ON CONFLICT DO NOTHING',[actor.id]);
  const code=(await this.db.pool.query('SELECT code FROM yamu.referral_codes WHERE rider_id=$1',[actor.id])).rows[0].code;
  return {...policy,code,referred:!!(await this.db.pool.query('SELECT 1 FROM yamu.referrals WHERE referred_id=$1',[actor.id])).rowCount,
   rewards:(await this.db.pool.query(`SELECT p.code,p.fixed_minor AS "rewardMinor",p.expires_at AS "expiresAt",
     EXISTS(SELECT FROM yamu.promotion_redemptions r JOIN yamu.trips t ON t.id=r.trip_id WHERE r.code=p.code AND t.status<>'cancelled') AS used
     FROM yamu.promotions p WHERE owner_id=$1 AND enabled ORDER BY updated_at DESC LIMIT 100`,[actor.id])).rows};
 }
 @Post('referrals')
 @HttpCode(200)
 async refer(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='rider')throw new ForbiddenException();
  const input=z.strictObject({code:z.string().trim().toUpperCase().regex(/^[A-F0-9]{32}$/)}).safeParse(body);
  if(!input.success)throw new BadRequestException('Check referral code.');
  await this.db.transaction(async client=>{
   await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,25))',[actor.id]);
   const previous=(await client.query('SELECT referrer_id FROM yamu.referrals WHERE referred_id=$1',[actor.id])).rows[0];
   const owner=(await client.query('SELECT c.rider_id FROM yamu.referral_codes c JOIN yamu.accounts a ON a.id=c.rider_id AND a.enabled WHERE code=$1',[input.data.code])).rows[0];
   if(!owner||owner.rider_id===actor.id)throw new ConflictException('Referral code unavailable.');
   if(previous){if(previous.referrer_id===owner.rider_id)return;throw new ConflictException('Referral already registered.');}
   const policy=(await client.query('SELECT * FROM yamu.referral_policy FOR UPDATE')).rows[0];
   if(!policy.enabled)throw new ConflictException('Referrals unavailable.');
   if((await client.query("SELECT 1 FROM yamu.trips WHERE rider_id=$1 AND status<>'cancelled' LIMIT 1",[actor.id])).rowCount)throw new ConflictException('Register a referral before your first ride.');
   const used=Number((await client.query('SELECT coalesce(sum(reward_minor),0) total FROM yamu.referrals')).rows[0].total);
   if(used+policy.reward_minor>Number(policy.budget_minor))throw new ConflictException('Referral budget reached.');
   await client.query('INSERT INTO yamu.referrals(referred_id,referrer_id,reward_minor) VALUES($1,$2,$3)',[actor.id,owner.rider_id,policy.reward_minor]);
  });
  return this.referrals({actor} as ActorRequest);
 }
 @Get('admin/promotions')
 @Header('Cache-Control','no-store')
 async admin(@Req(){actor}:ActorRequest){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  return {campaigns:(await this.db.pool.query(`SELECT p.*,coalesce(u.uses,0)::int uses,coalesce(u.reserved,0)::float8 reserved,
   coalesce(u.completed,0)::float8 completed FROM yamu.promotions p LEFT JOIN LATERAL(
    SELECT count(*) FILTER(WHERE t.status<>'cancelled') uses,sum(r.discount_minor) FILTER(WHERE t.status<>'cancelled') reserved,
    sum(r.discount_minor) FILTER(WHERE t.status='completed') completed FROM yamu.promotion_redemptions r JOIN yamu.trips t ON t.id=r.trip_id WHERE r.code=p.code
   ) u ON true WHERE p.owner_id IS NULL ORDER BY p.code`)).rows,referralPolicy:(await this.db.pool.query('SELECT * FROM yamu.referral_policy')).rows[0],referralStats:(await this.db.pool.query('SELECT count(*)::int total,count(awarded_at)::int awarded,coalesce(sum(reward_minor),0)::float8 reserved FROM yamu.referrals')).rows[0],rewardCodes:(await this.db.pool.query('SELECT code,enabled,expires_at,fixed_minor FROM yamu.promotions WHERE owner_id IS NOT NULL ORDER BY updated_at DESC LIMIT 100')).rows};
 }
 @Post('admin/promotions')
 @HttpCode(200)
 async save(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  const referral=z.strictObject({action:z.literal('referral'),enabled:z.boolean(),rewardMinor:z.int().min(100).max(100000),budgetMinor:z.int().min(100).max(2000000000)}).safeParse(body);
  if(referral.success){
   const p=referral.data;
   await this.db.pool.query('UPDATE yamu.referral_policy SET enabled=$1,reward_minor=$2,budget_minor=$3,updated_by=$4',[p.enabled,p.rewardMinor,p.budgetMinor,actor.id]);
   return this.admin({actor} as ActorRequest);
  }
  const valid=campaign.safeParse(body);
  if(!valid.success)throw new BadRequestException('Check campaign settings.');
  const p=valid.data;
  if(p.code.startsWith('R')&&p.code.length===24)throw new BadRequestException('Reserved reward code.');
  if((p.percent>0)===(p.fixedMinor>0))throw new BadRequestException('Choose one discount type.');
  await this.db.pool.query(`INSERT INTO yamu.promotions(code,enabled,percent,fixed_minor,expires_at,max_uses,per_rider,budget_minor,first_ride,category_code,route_id,updated_by)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
  ON CONFLICT(code) DO UPDATE SET enabled=excluded.enabled,percent=excluded.percent,fixed_minor=excluded.fixed_minor,expires_at=excluded.expires_at,max_uses=excluded.max_uses,
  per_rider=excluded.per_rider,budget_minor=excluded.budget_minor,first_ride=excluded.first_ride,category_code=excluded.category_code,route_id=excluded.route_id,updated_by=excluded.updated_by,updated_at=clock_timestamp()`,
  [p.code,p.enabled,p.percent,p.fixedMinor,p.expiresAt,p.maxUses,p.perRider,p.budgetMinor,p.firstRide,p.categoryCode,p.routeId,actor.id]);
  return this.admin({actor} as ActorRequest);
 }
}
