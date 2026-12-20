import {BadRequestException,Controller,ForbiddenException,Get,Post,Body,Req,UseGuards,Header,HttpCode} from '@nestjs/common';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';
import {Booking} from './booking.js';

@Controller('v1/admin/concurrent-rides')
@UseGuards(AccountGuard)
export class ConcurrentPolicyController {
 constructor(private readonly db:Database,private readonly booking:Booking){}
 @Get()
 @Header('Cache-Control','no-store')
 async read(@Req(){actor}:ActorRequest){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  const policy=(await this.db.pool.query('SELECT max_rides AS "maxRides",updated_by AS "updatedBy",updated_at AS "updatedAt" FROM yamu.concurrent_policy')).rows[0];
  return {...policy,groups:(await this.db.pool.query(`SELECT a.id AS "riderId",a.display_name AS name,
    json_agg(json_build_object('id',t.id,'status',t.status,'slot',t.rider_slot,'guestName',t.guest_name) ORDER BY t.rider_slot) AS rides
    FROM yamu.trips t JOIN yamu.accounts a ON a.id=t.rider_id
    WHERE t.status IN ('requested','assigned','arrived','in_progress') GROUP BY a.id,a.display_name HAVING count(*)>1 ORDER BY a.display_name`)).rows};
 }
 @Post()
 @HttpCode(200)
 async change(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  const parsed=z.discriminatedUnion('action',[
   z.strictObject({action:z.literal('policy'),maxRides:z.int().min(1).max(3)}),
   z.strictObject({action:z.literal('cancel'),tripId:z.uuid()})
  ]).safeParse(body);
  if(!parsed.success)throw new BadRequestException('Check booking controls.');
  const input=parsed.data;
  if(input.action==='policy')await this.db.pool.query('UPDATE yamu.concurrent_policy SET max_rides=$1,updated_by=$2,updated_at=clock_timestamp()',[input.maxRides,actor.id]);
  else await this.booking.act(actor,input.tripId,'cancel',undefined,'Cancelled by dispatch');
  return this.read({actor} as ActorRequest);
 }
}
