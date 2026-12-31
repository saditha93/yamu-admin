import {BadRequestException,Body,ConflictException,Controller,ForbiddenException,Header,HttpCode,NotFoundException,Post,Req,UseGuards} from '@nestjs/common';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';

const period=z.string().regex(/^20\d\d-(0[1-9]|1[012])$/);
const source=z.enum(['bank','payhere','lankaqr','paypal','stripe']);
const range={period,source};
const line=z.strictObject({
 reference:z.string().trim().min(1).max(120).regex(/^[^\x00-\x1f]+$/),
 currency:z.enum(['LKR','USD']),amountMinor:z.int().positive().max(9999999999),
 status:z.enum(['paid','pending','failed','refunded','reversed'])
});
const report=z.discriminatedUnion('action',[
 z.strictObject({...range,action:z.literal('list')}),
 z.strictObject({...range,action:z.literal('compare'),items:z.array(line).min(1).max(500)}),
 z.strictObject({action:z.literal('view'),id:z.uuid()}),
 z.strictObject({action:z.literal('review'),id:z.uuid(),revision:z.int().nonnegative(),closed:z.boolean(),note:z.string().trim().min(4).max(300)})
]);
type Line=z.infer<typeof line>;
function compare(local:Line[],external:Line[]){
 const groups=new Map<string,{local:Line[],external:Line[]}>();
 for(const side of ['local','external'] as const){
  for(const item of side==='local'?local:external){
   const group=groups.get(item.reference)??{local:[],external:[]};
   group[side].push(item);
   groups.set(item.reference,group);
  }
 }
 return Array.from(groups,([reference,{local,external}])=>{
  const a=local[0],b=external[0];
  const result=local.length>1||external.length>1?'Duplicate reference':
   !a?'Missing in Yamu':!b?'Missing externally':a.currency!==b.currency?'Currency mismatch':
   a.amountMinor!==b.amountMinor?'Amount mismatch':a.status!==b.status?'Status mismatch':
   a.status==='pending'?'Pending':'Matched';
  return {reference,local,external,result};
 });
}
const month="to_char(at_time AT TIME ZONE 'Asia/Colombo','YYYY-MM')";
const ledger=`WITH rides AS (
 SELECT coalesce((SELECT min(created_at) FROM yamu.trip_events WHERE trip_id=t.id AND status='completed'),t.updated_at) finished,
 t.payment_method,tp.status,tp.paid_at,tp.refunded_at,tp.updated_at,
 greatest(0,coalesce(rev.fare_minor,q.fare_minor)+t.waiting_minor-q.discount_minor)+coalesce(t.tip_minor,0) earned
 FROM yamu.trips t JOIN yamu.quotes q ON q.id=t.quote_id
 LEFT JOIN yamu.route_revisions rev ON rev.id=t.route_revision_id
 LEFT JOIN yamu.trip_payments tp ON tp.trip_id=t.id
 WHERE t.driver_id=$1 AND t.status='completed'
 AND (t.payment_method='wallet' OR tp.status IN ('paid','refunded'))
), ledger AS (
 SELECT recorded_at at_time,'cash' kind,'' reference,commission_minor-discount_minor cash,0 online
 FROM yamu.cash_receipts WHERE driver_id=$1
 UNION ALL SELECT created_at,kind,reference,amount_minor,0 FROM yamu.finance_events WHERE driver_id=$1
 UNION ALL SELECT paid_at,CASE WHEN is_offset THEN 'offset' ELSE 'transfer' END,reference,0,-amount_minor
 FROM yamu.driver_payouts WHERE driver_id=$1
 UNION ALL SELECT greatest(finished,paid_at),'ride','',0,earned FROM rides
 UNION ALL SELECT greatest(finished,paid_at,coalesce(refunded_at,updated_at)),'refund','',0,-earned FROM rides
 WHERE status='refunded' AND payment_method<>'wallet'
), dated AS (SELECT *,${month} period FROM ledger)
 SELECT a.display_name AS name,
 coalesce(sum(cash) FILTER(WHERE period<$2),0)::float8 AS "openingCash",
 coalesce(sum(online) FILTER(WHERE period<$2),0)::float8 AS "openingOnline",
 coalesce(sum(cash),0)::float8 AS "closingCash",coalesce(sum(online),0)::float8 AS "closingOnline",
 coalesce(jsonb_agg(jsonb_build_object('at',at_time,'kind',kind,'reference',reference,'cash',cash,'online',online)
 ORDER BY at_time,kind,reference,cash,online) FILTER(WHERE period=$2),'[]') AS entries
 FROM yamu.accounts a LEFT JOIN dated ON period<=$2 WHERE a.id=$1 AND 'driver'=ANY(a.roles) GROUP BY a.id`;

// A monthly snapshot of orders by creation date, including their current status.
const payments=`WITH records AS (
 SELECT paid_at at_time,'bank' source,reference,'LKR' currency,amount_minor,'paid' status,
 a.display_name driver,staff.display_name operator FROM yamu.driver_payouts p
 JOIN yamu.accounts a ON a.id=p.driver_id LEFT JOIN yamu.accounts staff ON staff.id=p.actor_id WHERE NOT p.is_offset
 UNION ALL SELECT created_at,provider,reference,'LKR',amount_minor,status,null,null FROM yamu.commission_payments
 UNION ALL SELECT created_at,provider,session_id,coalesce(settled_currency,currency),
 coalesce(round(settled_amount*100),amount_minor),status,null,null FROM yamu.trip_payments
) SELECT at_time AS "at",driver,operator,coalesce(reference,'') reference,currency,amount_minor::float8 AS "amountMinor",status
 FROM records WHERE ${month}=$1 AND source=$2 ORDER BY at_time DESC,reference`;

@Controller('v1')
@UseGuards(AccountGuard)
export class ReportsController {
 constructor(private readonly db:Database){}
 private async statement(id:string,value:string){
  const result=(await this.db.pool.query(ledger,[id,value])).rows[0];
  if(!result)throw new NotFoundException();
  return {...result,period:value};
 }
 @Post('finance/statement') @HttpCode(200) @Header('Cache-Control','no-store')
 driver(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='driver')throw new ForbiddenException();
  const input=z.strictObject({period}).safeParse(body);
  if(!input.success)throw new BadRequestException();
  return this.statement(actor.id,input.data.period);
 }
 @Post('admin/finance/statement') @HttpCode(200) @Header('Cache-Control','no-store')
 admin(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  const input=z.strictObject({period,driverId:z.uuid()}).safeParse(body);
  if(!input.success)throw new BadRequestException();
  return this.statement(input.data.driverId,input.data.period);
 }
 @Post('admin/finance/reports') @HttpCode(200) @Header('Cache-Control','no-store')
 async reports(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  const parsed=report.safeParse(body);
  if(!parsed.success)throw new BadRequestException('Check the report month and payment rows.');
  const input=parsed.data;
  return this.db.transaction(async client=>{
   if(input.action==='list'||input.action==='compare'){
    const rows=(await client.query(payments,[input.period,input.source])).rows;
    if(input.action==='list'){
     const runs=(await client.query(`SELECT r.id,r.created_at AS "at",a.display_name AS author,closed
       FROM yamu.reconciliation_runs r JOIN yamu.accounts a ON a.id=r.created_by
       WHERE period=$1 AND source=$2 ORDER BY r.created_at DESC`,[input.period,input.source])).rows;
     return {rows,runs};
    }
    const result=compare(rows,input.items);
    const {id}=(await client.query(`INSERT INTO yamu.reconciliation_runs(period,source,rows_json,created_by)
     VALUES($1,$2,$3,$4) RETURNING id`,[input.period,input.source,JSON.stringify(result),actor.id])).rows[0];
    await client.query(`INSERT INTO yamu.staff_access_events(actor_id,target_id,action,detail)
     VALUES($1,$1,'reconciliation_created',$2)`,[actor.id,[input.period,input.source,id,input.items.length].join(' ')]);
    return {id,rows:result,revision:0,closed:false,note:''};
   }
   if(input.action==='review'){
    const updated=await client.query(`UPDATE yamu.reconciliation_runs SET revision=revision+1,closed=$3,note=$4,reviewed_by=$5
     WHERE id=$1 AND revision=$2 AND closed<>$3`,[input.id,input.revision,input.closed,input.note,actor.id]);
    if(!updated.rowCount)throw new ConflictException('Review changed. Reload the comparison.');
    await client.query(`INSERT INTO yamu.staff_access_events(actor_id,target_id,action,detail)
     VALUES($1,$1,$2,$3)`,[actor.id,input.closed?'reconciliation_closed':'reconciliation_reopened',input.id+' '+input.note]);
   }
   const run=(await client.query(`SELECT r.id,r.rows_json AS rows,r.revision,r.closed,r.note,a.display_name AS reviewer
    FROM yamu.reconciliation_runs r LEFT JOIN yamu.accounts a ON a.id=r.reviewed_by WHERE r.id=$1`,[input.id])).rows[0];
   if(!run)throw new NotFoundException();
   return run;
  });
 }
}
