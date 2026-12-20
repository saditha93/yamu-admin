import {BadRequestException,Body,ConflictException,Controller,ForbiddenException,Get,Header,HttpCode,Post,Req,UseGuards} from '@nestjs/common';
import {z} from 'zod';
import {AccountGuard,type ActorRequest} from './auth.js';
import {Database} from './database.js';
export const categoryCode=z.string().regex(/^[a-z][a-z0-9-]{1,23}$/);
const fields='code,name,seats,multiplier,enabled';
@Controller('v1')
@UseGuards(AccountGuard)
export class CategoriesController {
 constructor(private readonly db:Database){}
 @Get('categories')
 @Header('Cache-Control','no-store')
 async list(){return (await this.db.pool.query(`SELECT ${fields} FROM yamu.vehicle_categories WHERE enabled ORDER BY multiplier,code`)).rows;}
 @Get('admin/categories')
 @Header('Cache-Control','no-store')
 async admin(@Req(){actor}:ActorRequest){if(actor.role!=='dispatcher')throw new ForbiddenException();return {categories:(await this.db.pool.query(`SELECT ${fields} FROM yamu.vehicle_categories ORDER BY multiplier,code`)).rows,drivers:(await this.db.pool.query(`SELECT d.driver_id AS "driverId",a.display_name AS name,d.vehicle,d.plate,d.category_code AS "categoryCode",d.status FROM yamu.driver_checks d JOIN yamu.accounts a ON a.id=d.driver_id ORDER BY a.display_name`)).rows};}
 @Post('admin/categories')
 @HttpCode(200)
 async update(@Req(){actor}:ActorRequest,@Body() body:unknown){
  if(actor.role!=='dispatcher')throw new ForbiddenException();
  const parsed=z.discriminatedUnion('action',[
   z.strictObject({action:z.literal('save'),code:categoryCode,name:z.string().trim().min(2).max(50),seats:z.int().min(1).max(12),multiplier:z.int().min(50).max(400),enabled:z.boolean()}),
   z.strictObject({action:z.literal('assign'),driverId:z.uuid(),code:categoryCode}),
  ]).safeParse(body);if(!parsed.success)throw new BadRequestException('Check category details.');const c=parsed.data;
  if(c.action==='save')await this.db.pool.query(`INSERT INTO yamu.vehicle_categories(code,name,seats,multiplier,enabled,updated_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(code) DO UPDATE SET name=excluded.name,seats=excluded.seats,multiplier=excluded.multiplier,enabled=excluded.enabled,updated_by=excluded.updated_by,updated_at=now()`,[c.code,c.name,c.seats,c.multiplier,c.enabled,actor.id]);
  else await this.db.transaction(async client=>{
   await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[c.driverId]);
   const result=await client.query(`UPDATE yamu.driver_checks SET category_code=$2 WHERE driver_id=$1 AND status='approved' AND EXISTS(SELECT FROM yamu.vehicle_categories WHERE code=$2) AND NOT EXISTS(SELECT FROM yamu.trips WHERE driver_id=$1 AND status IN ('assigned','arrived','in_progress')) AND NOT EXISTS(SELECT FROM yamu.offers WHERE driver_id=$1 AND accepted_at IS NULL AND declined_at IS NULL AND expires_at>now())`,[c.driverId,c.code]);
   if(!result.rowCount)throw new ConflictException('Driver must be verified and free of active rides and offers.');
   await client.query(`INSERT INTO yamu.driver_check_events(driver_id,actor_id,revision,action,reason) SELECT driver_id,$2,revision,'category-assigned',$3 FROM yamu.driver_checks WHERE driver_id=$1`,[c.driverId,actor.id,c.code]);
  });return this.admin({actor} as ActorRequest);
 }
}
