import {BadRequestException,Body,ConflictException,Controller,ForbiddenException,Get,Header,HttpCode,Post,Req,UseGuards} from '@nestjs/common';
import {createHash,randomBytes} from 'node:crypto';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';
const scope=z.enum(['admin','dispatch','finance','support','verification']);
const hash=(token:string)=>createHash('sha256').update(token).digest('hex');

@Controller('v1')
export class StaffController {
 constructor(private readonly db:Database,private readonly guard:AccountGuard){}
 @Get('admin/staff')
 @UseGuards(AccountGuard)
 @Header('Cache-Control','private, no-store')
 async list(@Req(){actor}:ActorRequest){
  if(actor.role!=='dispatcher'||actor.scope!=='admin')throw new ForbiddenException();
  const staff=(await this.db.pool.query(`SELECT a.id,a.id=$1 AS self,a.display_name AS name,(a.enabled AND s.enabled) AS enabled,s.scope FROM yamu.staff_access s JOIN yamu.accounts a ON a.id=s.account_id ORDER BY a.display_name`,[actor.id])).rows;
  const invites=(await this.db.pool.query(`SELECT id,name,email,scope,expires_at AS "expiresAt",used_at AS "usedAt",revoked_at AS "revokedAt" FROM yamu.staff_invites ORDER BY expires_at DESC LIMIT 100`)).rows;
  return {staff,invites};
 }
 @Post('admin/staff')
 @UseGuards(AccountGuard)
 @HttpCode(200)
 @Header('Cache-Control','private, no-store')
 async manage(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='dispatcher'||actor.scope!=='admin')throw new ForbiddenException();
  const parsed=z.discriminatedUnion('action',[
   z.strictObject({action:z.literal('invite'),name:z.string().trim().min(2).max(100),email:z.email().max(254),scope}),
   z.strictObject({action:z.literal('revoke'),id:z.uuid()}),
   z.strictObject({action:z.literal('scope'),id:z.uuid(),scope}),
   z.strictObject({action:z.literal('access'),id:z.uuid(),enabled:z.boolean()}),
  ]).safeParse(body);
  if(!parsed.success)throw new BadRequestException('Check staff details.');
  const input=parsed.data;
  if(input.action==='invite'){
   const token=randomBytes(32).toString('base64url');
   await this.db.transaction(async client=>{
    const email=input.email.toLowerCase();
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,65))',[email]);
    await client.query(`UPDATE yamu.staff_invites SET revoked_at=now()
      WHERE email=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now()`,[email]);
    await client.query('INSERT INTO yamu.staff_invites(email,name,scope,token_hash,created_by) VALUES($1,$2,$3,$4,$5)',
     [email,input.name,input.scope,hash(token),actor.id]);
    await client.query(`INSERT INTO yamu.staff_access_events(actor_id,target_id,action,detail)
     VALUES($1,$1,'invitation created',$2)`,[actor.id,input.name+' · '+input.scope]);
   });
   return {token};
  }
  if(input.action==='revoke'){
   await this.db.transaction(async client=>{
    const row=(await client.query(`UPDATE yamu.staff_invites SET revoked_at=now()
     WHERE id=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now() RETURNING name,scope`,[input.id])).rows[0];
    if(!row)throw new ConflictException('Invitation is no longer active.');
    await client.query(`INSERT INTO yamu.staff_access_events(actor_id,target_id,action,detail)
     VALUES($1,$1,'invitation revoked',$2)`,[actor.id,row.name+' · '+row.scope]);
   });
  }else{
   await this.db.transaction(async client=>{
    // Serialize team changes so two admins cannot simultaneously remove one another.
    await client.query('SELECT pg_advisory_xact_lock(65001)');
    const allowed=await client.query("SELECT 1 FROM yamu.staff_access WHERE account_id=$1 AND enabled AND scope='admin'",[actor.id]);
    if(!allowed.rowCount)throw new ForbiddenException();
    const updated=input.action==='scope'
      ? await client.query("UPDATE yamu.staff_access SET scope=$2 WHERE account_id=$1 AND account_id<>$3 RETURNING account_id",[input.id,input.scope,actor.id])
      : await client.query("UPDATE yamu.staff_access SET enabled=$2 WHERE account_id=$1 AND account_id<>$3 RETURNING account_id",[input.id,input.enabled,actor.id]);
    if(!updated.rowCount)throw new ConflictException('You cannot modify your own administrator access here.');
    await client.query("INSERT INTO yamu.staff_access_events(actor_id,target_id,action,detail) VALUES($1,$2,$3,$4)",[actor.id,input.id,input.action==='scope'?'scope changed':'access changed',input.action==='scope'?input.scope:String(input.enabled)]);
   });
  }
  return this.list({actor} as ActorRequest);
 }
 @Post('staff/redeem')
 @HttpCode(200)
 @Header('Cache-Control','private, no-store')
 async redeem(@Req() request:ActorRequest,@Body() body:unknown){
  const {subject,assurance}=await this.guard.authenticate(request);
  if(assurance!=='aal2')throw new ForbiddenException('Complete authenticator verification first.');
  const parsed=z.strictObject({token:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).safeParse(body);
  if(!parsed.success)throw new BadRequestException('Enter the invitation code.');
  const result=await this.db.pool.query<{accepted:boolean}>('SELECT yamu.redeem_staff_invite($1,$2) AS accepted',[subject,hash(parsed.data.token)]);
  if(!result.rows[0]?.accepted)throw new ForbiddenException('Invitation expired or does not match your verified email.');
  return {accepted:true};
 }
}
