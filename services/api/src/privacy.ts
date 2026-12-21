import {BadRequestException,Body,ConflictException,Controller,ForbiddenException,Get,Header,HttpCode,Post,Req,UseGuards} from '@nestjs/common';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';

const fields='id,kind,status,created_at AS "createdAt",reviewed_at AS "reviewedAt",note';
const kind=z.enum(['access','deletion']);

@Controller('v1')
@UseGuards(AccountGuard)
export class PrivacyController {
 constructor(private readonly db:Database){}
 @Get('account/privacy')
 @Header('Cache-Control','private, no-store')
 async list(@Req(){actor}:ActorRequest){
  if(actor.role==='dispatcher')throw new ForbiddenException();
  return (await this.db.pool.query(`SELECT ${fields} FROM yamu.privacy_requests WHERE account_id=$1 ORDER BY created_at DESC LIMIT 50`,[actor.id])).rows;
 }
 @Post('account/privacy')
 @Header('Cache-Control','private, no-store')
 @HttpCode(200)
 async submit(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role==='dispatcher')throw new ForbiddenException();
  const parsed=z.strictObject({kind}).safeParse(body);
  if(!parsed.success)throw new BadRequestException('Choose a privacy request.');
  await this.db.pool.query(`INSERT INTO yamu.privacy_requests(account_id,kind) VALUES($1,$2)
   ON CONFLICT(account_id,kind) WHERE status<>'closed' DO NOTHING`,[actor.id,parsed.data.kind]);
  return this.list({actor} as ActorRequest);
 }
 @Get('admin/privacy')
 @Header('Cache-Control','private, no-store')
 async queue(@Req(){actor}:ActorRequest){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  return (await this.db.pool.query(`SELECT p.id,p.kind,p.status,p.created_at AS "createdAt",p.reviewed_at AS "reviewedAt",p.note,a.display_name AS name,a.role
   FROM yamu.privacy_requests p JOIN yamu.accounts a ON a.id=p.account_id
   ORDER BY (p.status='closed'),p.created_at DESC LIMIT 100`)).rows;
 }
 @Post('admin/privacy')
 @Header('Cache-Control','private, no-store')
 @HttpCode(200)
 async review(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  const parsed=z.strictObject({id:z.uuid(),action:z.enum(['reviewing','closed']),note:z.string().trim().min(3).max(1000)}).safeParse(body);
  if(!parsed.success)throw new BadRequestException('Enter a review note.');
  const {id,action,note}=parsed.data;
  const result=await this.db.pool.query(`UPDATE yamu.privacy_requests SET status=$2,note=$3,reviewer_id=$4,reviewed_at=now()
    WHERE id=$1 AND status=$5 RETURNING id`,[id,action,note,actor.id,action==='reviewing'?'pending':'reviewing']);
  if(!result.rowCount)throw new ConflictException('This request has changed. Refresh the list.');
  return this.queue({actor} as ActorRequest);
 }
}
