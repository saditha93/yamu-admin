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
    const result=await client.query<{status:string}>(`SELECT status FROM yamu.trips
      WHERE id=$1 AND ($2=rider_id OR $2=driver_id) AND driver_id IS NOT NULL
      ${write?'FOR UPDATE':''}`,[tripId,actor.id]);
    if(!result.rowCount||!activeStates.includes(result.rows[0].status))throw new NotFoundException('Conversation unavailable.');
  }

  private async messages(client:PoolClient,actor:Actor,tripId:string){
    const {rows}=await client.query(`SELECT id,body,sent_at AS "sentAt",sender_id=$2 AS mine
      FROM yamu.trip_messages WHERE trip_id=$1 ORDER BY sent_at DESC,id DESC LIMIT 50`,[tripId,actor.id]);
    return rows.reverse();
  }

  @Get()
  @Header('Cache-Control','private, no-store')
  read(@Req() {actor}:{actor:Actor},@Param('tripId') tripId:string){
    return this.db.transaction(async client=>{
      await this.authorize(client,actor,tripId);
      return this.messages(client,actor,tripId);
    });
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  send(@Req() {actor}:{actor:Actor},@Param('tripId') tripId:string,@Body() body:unknown){
    const input=z.strictObject({id:z.string().min(12).max(64).regex(/^[a-z0-9-]+$/),message:z.string().trim().min(1).max(300)}).safeParse(body);
    if(!input.success)throw new BadRequestException('Enter a message of up to 300 characters.');
    const {id,message}=input.data;
    return this.db.transaction(async client=>{
      await this.authorize(client,actor,tripId,true);
      const existing=await client.query('SELECT sender_id,body FROM yamu.trip_messages WHERE trip_id=$1 AND id=$2',[tripId,id]);
      if(existing.rowCount){
        if(existing.rows[0].sender_id!==actor.id||existing.rows[0].body!==message)throw new ConflictException('Send the message again.');
        return this.messages(client,actor,tripId);
      }
      const count=await client.query('SELECT COUNT(*)::int AS total FROM yamu.trip_messages WHERE trip_id=$1',[tripId]);
      if(count.rows[0].total>=100)throw new ConflictException('This trip has reached its message limit.');
      await client.query('INSERT INTO yamu.trip_messages(trip_id,id,sender_id,body) VALUES($1,$2,$3,$4)',[tripId,id,actor.id,message]);
      return this.messages(client,actor,tripId);
    });
  }
}
