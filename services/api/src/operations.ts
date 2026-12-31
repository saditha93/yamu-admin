import {BadRequestException,Body,ConflictException,Controller,ForbiddenException,Get,Header,Post,Req,UseGuards} from '@nestjs/common';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';
import {countRequest} from './request-limit.js';

const samples:{at:number;ms:number;failed:boolean}[]=[];
export function monitor(db:Database){
  return (req:IncomingMessage,res:ServerResponse,next:()=>void)=>{
    const path=req.url?.split('?')[0]??'';
    if(!path.startsWith('/v1/') || path.startsWith('/v1/admin/operations') || req.method==='OPTIONS')return next();
    const start=performance.now();
    res.once('finish',()=>{
      const failed=res.statusCode>=500;
      samples.push({at:Date.now(),ms:Math.round(performance.now()-start),failed});
      if(samples.length>2000)samples.shift();
      if(!failed)return;
      const kind=req.method==='POST' && path==='/v1/trips'?'request':
        path.startsWith('/v1/payments/')?'checkout':'api';
      void db.pool.query('SELECT yamu.report_incident($1)',[kind]).catch(()=>console.warn('Operational alert unavailable'));
    });
    next();
  };
}
const change=z.strictObject({kind:z.enum(['booking','payment','api','rider','driver','request','checkout']),
  version:z.number().int().positive(),state:z.enum(['reviewing','resolved'])});
function admin({actor}:ActorRequest){
  if(actor.role!=='dispatcher'||actor.scope!=='admin')throw new ForbiddenException();
}

@Controller('v1')
@UseGuards(AccountGuard)
export class OperationsController {
  constructor(private readonly db:Database){}
  @Post('screen-error')
  async report(@Req() req:ActorRequest,@Body() body:unknown){
    if(req.actor.role==='dispatcher')throw new ForbiddenException();
    if(!z.strictObject({}).safeParse(body).success)throw new BadRequestException();
    await countRequest(this.db,req.actor.id,'screen_error');
    await this.db.pool.query('SELECT yamu.report_incident($1)',[req.actor.role]);
    return {received:true};
  }

  @Get('admin/operations')
  @Header('Cache-Control','private, no-store')
  async status(@Req() req:ActorRequest){
    admin(req);
    const start=performance.now();
    const {rows}=await this.db.pool.query(`SELECT kind,state,occurrences::int,version::int,started,latest
      FROM yamu.incidents ORDER BY state='resolved',latest DESC`);
    const databaseMs=Math.round(performance.now()-start);
    const history=await this.db.pool.query(`SELECT h.kind,h.state,h.acted_at AS "at",a.display_name AS staff
      FROM yamu.incident_actions h JOIN yamu.accounts a ON a.id=h.actor ORDER BY acted_at DESC LIMIT 10`);
    const recent=samples.filter(s=>s.at>Date.now()-900000).sort((a,b)=>a.ms-b.ms);
    return {databaseMs,requests:recent.length,errors:recent.filter(s=>s.failed).length,
      p95:recent[Math.ceil(recent.length*.95)-1]?.ms??null,incidents:rows,history:history.rows};
  }

  @Post('admin/operations')
  async update(@Req() req:ActorRequest,@Body() body:unknown){
    admin(req);
    const parsed=change.safeParse(body);
    if(!parsed.success)throw new BadRequestException();
    const {kind,state,version}=parsed.data;
    const result=await this.db.pool.query(`WITH updated AS (
      UPDATE yamu.incidents SET state=$2,version=version+1 WHERE kind=$1 AND version=$3
        AND state=CASE WHEN $2='reviewing' THEN 'open' ELSE 'reviewing' END RETURNING kind,version,state
      ) INSERT INTO yamu.incident_actions(kind,version,actor,state) SELECT kind,version,$4,state FROM updated`,
      [kind,state,version,req.actor.id]);
    if(!result.rowCount)throw new ConflictException('The incident changed. Review the latest update.');
    return {updated:true};
  }
}
