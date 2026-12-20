import {BadRequestException,ConflictException,Controller,ForbiddenException,Get,Header,HttpCode,Post,Req,Body,UseGuards} from '@nestjs/common';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';
import {categoryCode} from './categories.js';

const balances = `SELECT a.id AS "driverId",a.display_name AS name,
 coalesce(r.gross,0)::float8 AS "grossMinor",coalesce(r.commission,0)::float8 AS "commissionMinor",coalesce(r.discount,0)::float8 AS "discountMinor",
 (coalesce(r.gross,0)-coalesce(r.commission,0))::float8 AS "netMinor",
 coalesce(e.settled,0)::float8 AS "settledMinor",
 coalesce(e.adjusted,0)::float8 AS "adjustedMinor",coalesce(e.paid,0)::float8 AS "paidMinor",
 (coalesce(r.commission,0)-coalesce(r.discount,0)+coalesce(e.adjusted,0)+coalesce(e.paid,0)-coalesce(e.settled,0))::float8 AS "balanceMinor"
 FROM yamu.accounts a
 LEFT JOIN LATERAL (SELECT sum(fare_minor) gross,sum(commission_minor) commission,sum(discount_minor) discount FROM yamu.cash_receipts WHERE driver_id=a.id) r ON true
 LEFT JOIN LATERAL (SELECT -sum(amount_minor) FILTER (WHERE kind='settlement') settled,
 sum(amount_minor) FILTER (WHERE kind='adjustment') adjusted,sum(amount_minor) FILTER (WHERE kind='payout') paid FROM yamu.finance_events WHERE driver_id=a.id) e ON true
 WHERE a.role='driver'`;
const mutation=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('rate'),code:categoryCode,bps:z.int().min(0).max(10000)}),
 z.strictObject({action:z.literal('entry'),id:z.uuid(),driverId:z.uuid(),kind:z.enum(['settlement','adjustment','payout']),
 amountMinor:z.int().min(-100000000).max(100000000).refine(n=>n!==0),reference:z.string().trim().min(3).max(200)}),
]);

@Controller('v1')
@UseGuards(AccountGuard)
export class FinanceController {
 constructor(private readonly db:Database){}
 @Get('finance')
 @Header('Cache-Control','private, no-store')
 async driver(@Req(){actor}:ActorRequest){
  if(actor.role!=='driver')throw new ForbiddenException();
  return {balance:(await this.db.pool.query(balances+' AND a.id=$1',[actor.id])).rows[0],
   entries:(await this.db.pool.query(`SELECT id,kind,amount_minor AS "amountMinor",reference,created_at AS "createdAt"
    FROM yamu.finance_events WHERE driver_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`,[actor.id])).rows};
 }
 @Get('admin/finance')
 @Header('Cache-Control','private, no-store')
 async admin(@Req(){actor}:ActorRequest){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  return {balances:(await this.db.pool.query(balances+' ORDER BY a.display_name,a.id')).rows,
   rates:(await this.db.pool.query('SELECT code,name,commission_bps AS bps FROM yamu.vehicle_categories ORDER BY code')).rows,
   entries:(await this.db.pool.query(`SELECT id,driver_id AS "driverId",actor_id AS "actorId",kind,amount_minor AS "amountMinor",reference,created_at AS "createdAt"
    FROM yamu.finance_events ORDER BY created_at DESC,id DESC LIMIT 100`)).rows,
   changes:(await this.db.pool.query(`SELECT category_code AS code,actor_id AS "actorId",previous_bps AS "previousBps",new_bps AS "newBps",created_at AS "createdAt"
    FROM yamu.commission_changes ORDER BY created_at DESC,id DESC LIMIT 100`)).rows};
 }
 @Post('admin/finance')
 @HttpCode(200)
 async change(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  const parsed=mutation.safeParse(body);
  if(!parsed.success)throw new BadRequestException('Check financial details.');
  const input=parsed.data;
  await this.db.transaction(async client=>{
   if(input.action==='rate'){
    const previous=(await client.query('SELECT commission_bps FROM yamu.vehicle_categories WHERE code=$1 FOR UPDATE',[input.code])).rows[0];
    if(!previous)throw new BadRequestException('Unknown category.');
    if(previous.commission_bps===input.bps)return;
    await client.query('UPDATE yamu.vehicle_categories SET commission_bps=$2 WHERE code=$1',[input.code,input.bps]);
    await client.query('INSERT INTO yamu.commission_changes(category_code,actor_id,previous_bps,new_bps) VALUES($1,$2,$3,$4)',[input.code,actor.id,previous.commission_bps,input.bps]);
    return;
   }
   await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,23))',[input.driverId]);
   const amount=input.kind==='settlement'?-Math.abs(input.amountMinor):input.kind==='payout'?Math.abs(input.amountMinor):input.amountMinor;
   const prior=(await client.query('SELECT driver_id,kind,amount_minor,reference FROM yamu.finance_events WHERE id=$1',[input.id])).rows[0];
   if(prior){
    if(prior.driver_id!==input.driverId||prior.kind!==input.kind||prior.amount_minor!==amount||prior.reference!==input.reference)throw new ConflictException('Settlement reference already used.');
    return;
   }
   const balance=(await client.query(balances+' AND a.id=$1',[input.driverId])).rows[0];
   if(!balance)throw new BadRequestException('Unknown driver.');
   if(input.kind==='settlement'&&(balance.balanceMinor<=0||balance.balanceMinor+amount<0))throw new ConflictException('Amount exceeds outstanding balance.');
   if(input.kind==='payout'&&(balance.balanceMinor>=0||balance.balanceMinor+amount>0))throw new ConflictException('Payout exceeds driver credit.');
   if(input.kind==='adjustment'&&amount<0&&balance.balanceMinor+amount<0)throw new ConflictException('Amount exceeds outstanding balance.');
   await client.query('INSERT INTO yamu.finance_events(id,driver_id,actor_id,kind,amount_minor,reference) VALUES($1,$2,$3,$4,$5,$6)',[input.id,input.driverId,actor.id,input.kind,amount,input.reference]);
  });
  return this.admin({actor} as ActorRequest);
 }
}
