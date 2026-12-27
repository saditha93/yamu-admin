import {BadRequestException,ConflictException,Controller,ForbiddenException,Get,Header,HttpCode,Post,Req,Body,UseGuards} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';
import {categoryCode} from './categories.js';
import {buildLankaQrPayload,lankaQrEnabled,renderLankaQrPngBase64} from './lankaqr.js';

const balances = `SELECT a.id AS "driverId",a.display_name AS name,
 coalesce(r.gross,0)::float8 AS "grossMinor",coalesce(r.commission,0)::float8 AS "commissionMinor",coalesce(r.discount,0)::float8 AS "discountMinor",
 (coalesce(r.gross,0)-coalesce(r.commission,0))::float8 AS "netMinor",
 coalesce(e.settled,0)::float8 AS "settledMinor",
 coalesce(e.adjusted,0)::float8 AS "adjustedMinor",coalesce(e.paid,0)::float8 AS "paidMinor",
 (coalesce(r.commission,0)-coalesce(r.discount,0)+coalesce(e.adjusted,0)+coalesce(e.paid,0)-coalesce(e.settled,0))::float8 AS "balanceMinor",
 coalesce(og.online_gross,0)::float8 AS "onlineGrossMinor",
 coalesce(op.online_paid,0)::float8 AS "onlinePaidMinor",
 GREATEST(0, coalesce(og.online_gross,0)-coalesce(op.online_paid,0))::float8 AS "onlinePayableMinor"
 FROM yamu.accounts a
 LEFT JOIN LATERAL (SELECT sum(fare_minor) gross,sum(commission_minor) commission,sum(discount_minor) discount FROM yamu.cash_receipts WHERE driver_id=a.id) r ON true
 LEFT JOIN LATERAL (SELECT -sum(amount_minor) FILTER (WHERE kind='settlement') settled,
 sum(amount_minor) FILTER (WHERE kind='adjustment') adjusted,sum(amount_minor) FILTER (WHERE kind='payout') paid FROM yamu.finance_events WHERE driver_id=a.id) e ON true
 LEFT JOIN LATERAL (
   SELECT COALESCE(SUM(GREATEST(0, COALESCE(rev.fare_minor, q.fare_minor) + t.waiting_minor - q.discount_minor) + COALESCE(t.tip_minor, 0)), 0) AS online_gross
   FROM yamu.trips t
   JOIN yamu.quotes q ON q.id = t.quote_id
   LEFT JOIN yamu.route_revisions rev ON rev.id = t.route_revision_id
   LEFT JOIN yamu.trip_payments tp ON tp.trip_id = t.id
   WHERE t.driver_id = a.id AND t.status = 'completed' AND (t.payment_method = 'wallet' OR tp.status = 'paid')
 ) og ON true
 LEFT JOIN LATERAL (SELECT COALESCE(SUM(amount_minor), 0) AS online_paid FROM yamu.driver_payouts WHERE driver_id = a.id) op ON true
 WHERE 'driver' = ANY(a.roles)`;

const mutation=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('rate'),code:categoryCode,bps:z.int().min(0).max(10000)}),
 z.strictObject({action:z.literal('entry'),id:z.uuid(),driverId:z.uuid(),kind:z.enum(['settlement','adjustment','payout']),
 amountMinor:z.int().min(-100000000).max(100000000).refine(n=>n!==0),reference:z.string().trim().min(3).max(200)}),
]);

@Controller('v1')
@UseGuards(AccountGuard)
export class FinanceController {
 constructor(private readonly db:Database){}
 private async commissionLimitMinor() {
  const row = (await this.db.pool.query<{ lkr: number | null }>(
   `SELECT (config->>'driverCommissionLimitLkr')::int AS lkr FROM yamu.platform_settings WHERE id = 1`,
  )).rows[0];
  const lkr = row?.lkr ?? 1500;
  return Math.max(0, lkr) * 100;
 }

 @Get('finance')
 @Header('Cache-Control','private, no-store')
 async driver(@Req(){actor}:ActorRequest){
  if(actor.role!=='driver')throw new ForbiddenException();
  const [balRes, entriesRes, limitMinor, cardRes] = await Promise.all([
   this.db.pool.query(balances+' AND a.id=$1',[actor.id]),
   this.db.pool.query(`SELECT id,kind,amount_minor AS "amountMinor",reference,created_at AS "createdAt"
    FROM yamu.finance_events WHERE driver_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`,[actor.id]),
   this.commissionLimitMinor(),
   this.db.pool.query<{ id: string; brand: string; last4: string }>(
    `SELECT id, brand, last4 FROM yamu.saved_cards WHERE account_id=$1 ORDER BY is_default DESC, created_at DESC LIMIT 1`,
    [actor.id],
   ),
  ]);
  const balance = balRes.rows[0];
  const ridesHidden = limitMinor > 0 && Number(balance?.balanceMinor ?? 0) >= limitMinor;
  return {
   balance,
   entries: entriesRes.rows,
   commissionLimitMinor: limitMinor,
   ridesHidden,
   commissionCard: cardRes.rows[0] ?? null,
   lankaQrEnabled: lankaQrEnabled(),
  };
 }

 @Post('finance/settle-card')
 @HttpCode(200)
 async settleWithCard(@Req(){actor}:ActorRequest){
  if(actor.role!=='driver')throw new ForbiddenException();
  await this.db.transaction(async client=>{
   await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,23))',[actor.id]);
   const card=(await client.query<{id:string;brand:string;last4:string}>(
    `SELECT id, brand, last4 FROM yamu.saved_cards WHERE account_id=$1 ORDER BY is_default DESC, created_at DESC LIMIT 1`,
    [actor.id],
   )).rows[0];
   if(!card)throw new ConflictException('Register a Commission & Payout card in Profile first.');
   const balance=(await client.query(balances+' AND a.id=$1',[actor.id])).rows[0];
   const due=Math.round(Number(balance?.balanceMinor??0));
   if(due<=0)throw new ConflictException('No unpaid commission due.');
   const ref=`Card settlement (${card.brand} •••• ${card.last4})`;
   await client.query(
    'INSERT INTO yamu.finance_events(id,driver_id,actor_id,kind,amount_minor,reference) VALUES($1,$2,$3,$4,$5,$6)',
    [randomUUID(),actor.id,actor.id,'settlement',-due,ref],
   );
  });
  return this.driver({actor} as ActorRequest);
 }

 @Post('finance/settle-lankaqr')
 @HttpCode(200)
 @Header('Cache-Control','private, no-store')
 async settleWithLankaQr(@Req(){actor}:ActorRequest){
  if(actor.role!=='driver')throw new ForbiddenException();
  if(!lankaQrEnabled())throw new ConflictException('LankaQR commission payments are activating soon. Use Card or bank transfer for now.');
  const balance=(await this.db.pool.query(balances+' AND a.id=$1',[actor.id])).rows[0];
  const due=Math.round(Number(balance?.balanceMinor??0));
  if(due<=0)throw new ConflictException('No unpaid commission due.');
  const reference=`COMM-${actor.id.slice(0,8).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  const qrPayload=buildLankaQrPayload({amountMinor:due,reference});
  const qrPngBase64=await renderLankaQrPngBase64(qrPayload);
  return {reference,amountMinor:due,currency:'LKR',qrPayload,qrPngBase64};
 }

 @Get('admin/finance')
 @Header('Cache-Control','private, no-store')
 async admin(@Req(){actor}:ActorRequest){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  const limitMinor = await this.commissionLimitMinor();
  return {
   commissionLimitMinor: limitMinor,
   balances:(await this.db.pool.query(balances+' ORDER BY a.display_name,a.id')).rows,
   rates:(await this.db.pool.query('SELECT code,name,commission_bps AS bps FROM yamu.vehicle_categories ORDER BY code')).rows,
   entries:(await this.db.pool.query(`SELECT id,driver_id AS "driverId",actor_id AS "actorId",kind,amount_minor AS "amountMinor",reference,created_at AS "createdAt"
    FROM yamu.finance_events ORDER BY created_at DESC,id DESC LIMIT 100`)).rows,
   changes:(await this.db.pool.query(`SELECT category_code AS code,actor_id AS "actorId",previous_bps AS "previousBps",new_bps AS "newBps",created_at AS "createdAt"
    FROM yamu.commission_changes ORDER BY created_at DESC,id DESC LIMIT 100`)).rows};
 }

 @Post('admin/finance/offset')
 @HttpCode(200)
 async autoOffset(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  const parsed=z.strictObject({driverId:z.uuid()}).safeParse(body);
  if(!parsed.success)throw new BadRequestException('Select a valid driver.');
  const {driverId}=parsed.data;
  await this.db.transaction(async client=>{
   await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,23))',[driverId]);
   const row=(await client.query(balances+' AND a.id=$1',[driverId])).rows[0];
   if(!row)throw new BadRequestException('Unknown driver.');
   const cashDue=Math.max(0,Math.round(Number(row.balanceMinor??0)));
   const onlinePayable=Math.max(0,Math.round(Number(row.onlinePayableMinor??0)));
   const offset=Math.min(cashDue,onlinePayable);
   if(offset<=0)throw new ConflictException('Driver must have both online payable earnings and unpaid cash commission to auto-offset.');
   const ref=`AUTO-OFFSET-${new Date().toISOString().slice(0,10).replaceAll('-','')}`;
   await client.query(
    `INSERT INTO yamu.driver_payouts(driver_id,amount_minor,reference,actor_id) VALUES($1,$2,$3,$4)`,
    [driverId,offset,`${ref} (offset against cash commission)`,actor.id],
   );
   await client.query(
    `INSERT INTO yamu.finance_events(id,driver_id,actor_id,kind,amount_minor,reference) VALUES($1,$2,$3,'settlement',$4,$5)`,
    [randomUUID(),driverId,actor.id,-offset,`${ref} (deducted from online earnings)`],
   );
   await client.query(
    `INSERT INTO yamu.staff_access_events(actor_id,target_id,action,detail) VALUES($1,$2,'commission_auto_offset',$3)`,
    [actor.id,driverId,`Auto-offset LKR ${(offset/100).toFixed(2)} online earnings against cash commission`],
   );
  });
  return this.admin({actor} as ActorRequest);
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
