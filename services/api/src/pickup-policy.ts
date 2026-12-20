import {BadRequestException,ConflictException,Controller,ForbiddenException,Get,Post,Body,Req,UseGuards,HttpCode,Header} from '@nestjs/common';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';

@Controller('v1/admin/pickup-policy')
@UseGuards(AccountGuard)
export class PickupPolicyController {
 constructor(private readonly db:Database){}
 @Get()
 @Header('Cache-Control','no-store')
 async read(@Req(){actor}:ActorRequest){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  return {policy:(await this.db.pool.query('SELECT free_minutes,no_show_minutes,wait_minor,cancel_minor FROM yamu.pickup_policy')).rows[0],
   audit:(await this.db.pool.query('SELECT * FROM yamu.pickup_audit ORDER BY created_at DESC LIMIT 50')).rows};
 }
 @Post()
 @HttpCode(200)
 async write(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  const parsed=z.discriminatedUnion('action',[
   z.strictObject({action:z.literal('policy'),freeMinutes:z.int().min(0).max(60),noShowMinutes:z.int().min(1).max(120),waitMinor:z.int().min(0).max(100000),cancelMinor:z.int().min(0).max(100000)}),
   z.strictObject({action:z.literal('waive'),tripId:z.uuid(),reason:z.string().trim().min(3).max(200)})
  ]).safeParse(body);
  if(!parsed.success)throw new BadRequestException('Check pickup policy.');
  const input=parsed.data;
  await this.db.transaction(async client=>{
   if(input.action==='policy'){
    if(input.noShowMinutes<input.freeMinutes)throw new BadRequestException('No-show period must cover free waiting.');
    const before=(await client.query('SELECT * FROM yamu.pickup_policy FOR UPDATE')).rows[0];
    await client.query('UPDATE yamu.pickup_policy SET free_minutes=$1,no_show_minutes=$2,wait_minor=$3,cancel_minor=$4',[input.freeMinutes,input.noShowMinutes,input.waitMinor,input.cancelMinor]);
    await client.query('INSERT INTO yamu.pickup_audit(actor_id,details) VALUES($1,$2)',[actor.id,JSON.stringify({before,...input})]);
   }else{
    const trip=(await client.query('SELECT cancellation_minor FROM yamu.trips WHERE id=$1 AND status=\'cancelled\' FOR UPDATE',[input.tripId])).rows[0];
    if(!trip)throw new ConflictException('Cancelled ride required.');
    if(!trip.cancellation_minor)return;
    await client.query('UPDATE yamu.trips SET cancellation_minor=0,version=version+1,updated_at=clock_timestamp() WHERE id=$1',[input.tripId]);
    await client.query('INSERT INTO yamu.pickup_audit(actor_id,trip_id,details) VALUES($1,$2,$3)',[actor.id,input.tripId,JSON.stringify({...input,previousMinor:trip.cancellation_minor})]);
   }
  });
  return this.read({actor} as ActorRequest);
 }
}
