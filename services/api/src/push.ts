import { BadRequestException, Body, Controller, ForbiddenException, Header, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AccountGuard, type ActorRequest } from './auth.js';
import { Database } from './database.js';

const token=z.string().min(32).max(512).regex(/^[A-Za-z0-9_:-]+$/);
const register=z.strictObject({token,previous:token.optional(),role:z.enum(['driver','rider']),language:z.enum(['en','si','ta']).default('en')});
@Controller('v1/push')
@UseGuards(AccountGuard)
export class PushController {
  constructor(private readonly db:Database) {}

  @Post('register')
  @HttpCode(200)
  @Header('Cache-Control','no-store')
  async register(@Req() {actor}:ActorRequest,@Body() body:unknown) {
    const input=register.safeParse(body);
    if (!input.success) throw new BadRequestException('Invalid device registration.');
    if (actor.role!==input.data.role) throw new ForbiddenException();
    await this.db.pool.query('SELECT yamu.bind_app_push($1,$2,$3,$4,$5)',[actor.id,actor.role,input.data.token,input.data.previous??null,input.data.language]);
    return {enabled:true};
  }

  @Post('remove')
  @HttpCode(200)
  @Header('Cache-Control','no-store')
  async remove(@Req() {actor}:ActorRequest,@Body() body:unknown) {
    const input=z.strictObject({token}).safeParse(body);
    if (!input.success) throw new BadRequestException('Invalid device registration.');
    if (actor.role==='dispatcher') throw new ForbiddenException();
    await this.db.pool.query('SELECT yamu.remove_app_push($1,$2,$3)',[actor.id,actor.role,input.data.token]);
    return {enabled:false};
  }
}
