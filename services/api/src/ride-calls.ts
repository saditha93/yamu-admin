import {Body,ConflictException,Controller,ForbiddenException,Header,Headers,HttpCode,NotFoundException,Post} from '@nestjs/common';
import {createHmac,randomInt} from 'node:crypto';
import twilio from 'twilio';
import type {Actor} from './auth.js';
import {Database} from './database.js';
import {countRequest} from './request-limit.js';

export function voiceConfig(){
 const {TWILIO_ACCOUNT_SID:sid,TWILIO_AUTH_TOKEN:token,TWILIO_VOICE_NUMBER:number,YAMU_VOICE_ORIGIN:origin}=process.env;
 if(!sid||!/^AC[0-9a-f]{32}$/i.test(sid)||!token||token.length<32||!number||!/^\+[1-9]\d{7,14}$/.test(number)||
   !origin||!/^https:\/\/[a-z0-9.-]+$/i.test(origin))return;
 return {sid,token,number,url:origin+'/v1/voice'};
}
function digest(from:string,pin:string){
 return createHmac('sha256',process.env.TWILIO_AUTH_TOKEN!).update('ride-call:'+from+':'+pin).digest('hex');
}
export async function rideCall(db:Database,actor:Actor,id:string){
 const trip=(await db.pool.query(`SELECT status FROM yamu.trips WHERE id=$1 AND
   (($3='rider' AND rider_id=$2) OR ($3='driver' AND driver_id=$2))`,[id,actor.id,actor.role])).rows[0];
 if(!trip)throw new NotFoundException('Active ride not found.');
 if(!['assigned','arrived','in_progress'].includes(trip.status))throw new ConflictException('Ride is no longer active.');
 await countRequest(db,actor.id,'ride_call');
 const cfg=voiceConfig();
 if(cfg){
  const phones=(await db.pool.query('SELECT * FROM yamu.ride_phones($1,$2)',[id,actor.id])).rows[0];
  if(phones&&![phones.origin,phones.destination].includes(cfg.number.slice(1))){
   const pin=String(randomInt(100000,1000000));
   const proof=digest('+'+phones.origin,pin);
   const result=await db.pool.query(`INSERT INTO yamu.ride_calls(trip_id,caller,round,proof,expires_at)
    VALUES ($1,$2,$3,$4,clock_timestamp()+interval '2 minutes')
    ON CONFLICT(trip_id,caller) DO UPDATE SET round=excluded.round,proof=excluded.proof,
     expires_at=excluded.expires_at,consumed_at=null RETURNING expires_at AS "expiresAt"`,
    [id,actor.id,phones.round_no,proof]);
   return {mode:'masked_proxy',privacyMasked:true,dialNumber:cfg.number,pin,expiresAt:result.rows[0].expiresAt,
    note:'Call from your registered number and enter '+pin+' within 2 minutes.'};
  }
 }
 const support=String((await db.pool.query("SELECT config->>'supportPhone' phone FROM yamu.platform_settings WHERE id=1")).rows[0]?.phone??'').replace(/[ ()-]/g,'');
 if(!/^\+94[1-9]\d{8}$/.test(support)||support===cfg?.number)
  return {mode:'unavailable',privacyMasked:false,dialNumber:'',note:'Please use trip chat.'};
 return {mode:'support',privacyMasked:false,dialNumber:support,note:'This calls support. Staff may see your caller ID.'};
}

const reject='<Response><Reject/></Response>';
@Controller('v1/voice')
export class VoiceController {
 constructor(private readonly db:Database){}
 private verified(body:Record<string,string>,signature:string,path:string){
  const cfg=voiceConfig();
  if(!cfg||!signature||!body||Object.values(body).some(value=>typeof value!=='string')||
    body.AccountSid!==cfg.sid||body.To!==cfg.number||!/^\+947\d{8}$/.test(body.From)||
    body.Direction!=='inbound'||!twilio.validateRequest(cfg.token,signature,cfg.url+path,body))
    throw new ForbiddenException();
  return cfg;
 }
 @Post('incoming') @HttpCode(200) @Header('Content-Type','text/xml') @Header('Cache-Control','no-store')
 async incoming(@Body() body:Record<string,string>,@Headers('x-twilio-signature') signature:string){
  const cfg=this.verified(body,signature,'/incoming');
  const active=await this.db.pool.query(`SELECT 1 FROM yamu.ride_calls c
    JOIN LATERAL yamu.ride_phones(c.trip_id,c.caller) p ON p.round_no=c.round
    WHERE c.expires_at>now() AND c.consumed_at IS NULL AND p.origin=$1 LIMIT 1`,[body.From.slice(1)]);
  if(!active.rowCount)return reject;
  const response=new twilio.twiml.VoiceResponse();
  response.gather({action:cfg.url+'/connect',method:'POST',numDigits:6,timeout:12})
   .say('Enter the six digit call code from your Yamu app.');
  response.hangup();
  return response.toString();
 }
 @Post('connect') @HttpCode(200) @Header('Content-Type','text/xml') @Header('Cache-Control','no-store')
 async connect(@Body() body:Record<string,string>,@Headers('x-twilio-signature') signature:string){
  const cfg=this.verified(body,signature,'/connect');
  if(!/^\d{6}$/.test(body.Digits))return reject;
  const result=await this.db.pool.query(`UPDATE yamu.ride_calls c SET consumed_at=clock_timestamp()
   WHERE proof=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp()
   RETURNING (SELECT destination FROM yamu.ride_phones(c.trip_id,c.caller)
    WHERE origin=$2 AND round_no=c.round) destination`,[digest(body.From,body.Digits),body.From.slice(1)]);
  const target=result.rows[0]?.destination;
  if(!target||'+'+target===cfg.number)return reject;
  const response=new twilio.twiml.VoiceResponse();
  response.dial({callerId:cfg.number,answerOnBridge:true,timeout:20,timeLimit:180}).number('+'+target);
  response.hangup();
  return response.toString();
 }
}
