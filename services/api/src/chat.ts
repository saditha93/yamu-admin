import {BadRequestException,Body,ConflictException,Controller,ForbiddenException,Get,Header,HttpCode,NotFoundException,Param,Post,Req,UseGuards} from '@nestjs/common';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {AccountGuard,type Actor} from './auth.js';
import {Database} from './database.js';

const activeStates=['assigned','arrived','in_progress'];

@Controller('v1/trips/:tripId/chat')
@UseGuards(AccountGuard)
export class ChatController {
  constructor(private readonly db:Database){}

  private async authorize(client:PoolClient,actor:Actor,tripId:string,write=false){
    if(actor.role==='dispatcher')throw new ForbiddenException();
    if(!z.uuid().safeParse(tripId).success)throw new NotFoundException('Conversation unavailable.');
    const result=await client.query<{status:string;dispatch_round:number}>(`SELECT status,dispatch_round FROM yamu.trips
      WHERE id=$1 AND ($2=rider_id OR $2=driver_id) AND driver_id IS NOT NULL
      ${write?'FOR UPDATE':'FOR SHARE'}`,[tripId,actor.id]);
    if(!result.rowCount||!activeStates.includes(result.rows[0].status))throw new NotFoundException('Conversation unavailable.');
    return result.rows[0].dispatch_round;
  }

  private async messages(client:PoolClient,actor:Actor,tripId:string,round:number){
    const {rows}=await client.query(`SELECT id,body,sent_at AS "sentAt",sender_id=$2 AS mine
      FROM yamu.trip_messages WHERE trip_id=$1 AND dispatch_round=$3 ORDER BY sent_at DESC,id DESC LIMIT 50`,[tripId,actor.id,round]);
    return rows.reverse();
  }

  @Get()
  @Header('Cache-Control','private, no-store')
  read(@Req() {actor}:{actor:Actor},@Param('tripId') tripId:string){
    return this.db.transaction(async client=>{
      const round=await this.authorize(client,actor,tripId);
      return this.messages(client,actor,tripId,round);
    });
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  send(@Req() {actor}:{actor:Actor},@Param('tripId') tripId:string,@Body() body:unknown){
    const input=z.strictObject({dispatchRound:z.int().nonnegative().default(0),id:z.string().min(12).max(64).regex(/^[a-z0-9-]+$/),message:z.string().trim().min(1).max(300)}).safeParse(body);
    if(!input.success)throw new BadRequestException('Enter a message of up to 300 characters.');
    const {id,message}=input.data;
    return this.db.transaction(async client=>{
      const round=await this.authorize(client,actor,tripId,true);
      if(round!==input.data.dispatchRound)throw new ConflictException('The driver changed. Reopen chat.');
      const existing=await client.query('SELECT sender_id,body,dispatch_round FROM yamu.trip_messages WHERE trip_id=$1 AND id=$2',[tripId,id]);
      if(existing.rowCount){
        if(existing.rows[0].dispatch_round!==round||existing.rows[0].sender_id!==actor.id||existing.rows[0].body!==message)throw new ConflictException('Send the message again.');
        return this.messages(client,actor,tripId,round);
      }
      const count=await client.query('SELECT COUNT(*)::int AS total FROM yamu.trip_messages WHERE trip_id=$1 AND dispatch_round=$2',[tripId,round]);
      if(count.rows[0].total>=100)throw new ConflictException('This trip has reached its message limit.');
      await client.query('INSERT INTO yamu.trip_messages(trip_id,id,sender_id,body,dispatch_round) VALUES($1,$2,$3,$4,$5)',[tripId,id,actor.id,message,round]);
      return this.messages(client,actor,tripId,round);
    });
  }
}
