import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, HttpCode, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import sharp from 'sharp';
import { z } from 'zod';
import { AccountGuard, ActorRequest } from './auth.js';
import { Database } from './database.js';
import { categoryCode } from './categories.js';

export const today = "(clock_timestamp() AT TIME ZONE 'Asia/Colombo')::date";
export const eligible = (id: string) => `EXISTS (SELECT 1 FROM yamu.driver_checks dc WHERE dc.driver_id=${id}
  AND dc.status='approved' AND least(dc.licence_until,dc.insurance_until)>=${today})`;
const fields = `driver_id AS "driverId",category_code AS "categoryCode",revision,full_name AS "fullName",plate,vehicle,colour,
  licence_until::text AS "licenceUntil",insurance_until::text AS "insuranceUntil",reason,updated_at AS "updatedAt",
  CASE WHEN status IN ('approved','pending') AND least(licence_until,insurance_until)<${today} THEN 'expired' ELSE status END AS status`;
const text = z.string().trim().min(2).max(80).regex(/^[^\p{Cc}]+$/u);
const image = z.string().max(900000).regex(/^\/9j\/[A-Za-z0-9+/]*={0,2}$/);
const names = ['licence','registration','insurance'] as const;
const application = z.strictObject({
  fullName:text, vehicle:text, colour:text,
  plate:z.string().trim().max(18).transform(v=>v.toUpperCase().replace(/[ -]/g,'')).pipe(z.string().regex(/^[A-Z0-9]{4,12}$/)),
  licenceUntil:z.iso.date(), insuranceUntil:z.iso.date(),
  categoryCode:categoryCode.optional(),
  licence:image,registration:image,insurance:image,
});
const decision = z.strictObject({
  revision:z.uuid(), action:z.enum(['approved','rejected','suspended','pending']),
  reason:z.string().trim().max(300), checked:z.array(z.enum(names)).max(3),
});
async function clean(value:string) {
  try {
    const input=sharp(Buffer.from(value,'base64'),{limitInputPixels:6000000,failOn:'warning'});
    const meta=await input.metadata();
    if(meta.format!=='jpeg'||Math.min(meta.height,meta.width)<240) throw Error();
    return await input.rotate().resize({width:1500,height:1500,fit:'inside',withoutEnlargement:true}).jpeg({quality:84}).toBuffer();
  } catch { throw new BadRequestException('Choose a clear JPEG photo for each document.'); }
}

async function cleanPhoto(value: string, maxWidth: number, maxHeight: number) {
  try {
    const input = sharp(Buffer.from(value, 'base64'), { limitInputPixels: 6000000, failOn: 'warning' });
    const meta = await input.metadata();
    if (!meta.format || !['jpeg', 'png', 'webp'].includes(meta.format) || Math.min(meta.height ?? 0, meta.width ?? 0) < 120) {
      throw Error();
    }
    return await input.rotate().resize({ width: maxWidth, height: maxHeight, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  } catch {
    throw new BadRequestException('Choose a clear JPEG/PNG photo (at least 120×120 pixels).');
  }
}

const photoUpload = z.strictObject({
  profilePhoto: z.string().max(1200000).optional(),
  vehiclePhoto: z.string().max(1200000).optional(),
}).refine(v => Boolean(v.profilePhoto || v.vehiclePhoto), 'Provide a profile photo or vehicle photo.');

@Controller('v1')
@UseGuards(AccountGuard)
export class VerificationController {
  constructor(private readonly db: Database) {}

  @Get('drivers/me/photos')
  @Header('Cache-Control', 'private, no-store')
  async myPhotos(@Req() { actor }: ActorRequest) {
    if (actor.role !== 'driver') throw new ForbiddenException();
    const row = (await this.db.pool.query<{ profile_photo: Buffer | null; vehicle_photo: Buffer | null; updated_at: Date }>(
      `SELECT profile_photo, vehicle_photo, updated_at FROM yamu.driver_photos WHERE driver_id = $1`,
      [actor.id],
    )).rows[0];
    return {
      profilePhoto: row?.profile_photo ? row.profile_photo.toString('base64') : null,
      vehiclePhoto: row?.vehicle_photo ? row.vehicle_photo.toString('base64') : null,
      updatedAt: row?.updated_at ?? null,
    };
  }

  @Post('drivers/me/photos')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async uploadPhotos(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    if (actor.role !== 'driver') throw new ForbiddenException();
    const parsed = photoUpload.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Choose a valid profile or vehicle photo.');
    const profileBuf = parsed.data.profilePhoto ? await cleanPhoto(parsed.data.profilePhoto, 480, 480) : null;
    const vehicleBuf = parsed.data.vehiclePhoto ? await cleanPhoto(parsed.data.vehiclePhoto, 900, 600) : null;
    const saved = (await this.db.pool.query<{ profile_photo: Buffer | null; vehicle_photo: Buffer | null; updated_at: Date }>(
      `INSERT INTO yamu.driver_photos (driver_id, profile_photo, vehicle_photo, updated_at)
       VALUES ($1, $2, $3, clock_timestamp())
       ON CONFLICT (driver_id) DO UPDATE SET
         profile_photo = COALESCE(EXCLUDED.profile_photo, yamu.driver_photos.profile_photo),
         vehicle_photo = COALESCE(EXCLUDED.vehicle_photo, yamu.driver_photos.vehicle_photo),
         updated_at = clock_timestamp()
       RETURNING profile_photo, vehicle_photo, updated_at`,
      [actor.id, profileBuf, vehicleBuf],
    )).rows[0];
    return {
      profilePhoto: saved?.profile_photo ? saved.profile_photo.toString('base64') : null,
      vehiclePhoto: saved?.vehicle_photo ? saved.vehicle_photo.toString('base64') : null,
      updatedAt: saved?.updated_at ?? null,
    };
  }

  @Get('trips/:id/driver-photos')
  @Header('Cache-Control', 'private, no-store')
  async tripDriverPhotos(@Req() { actor }: ActorRequest, @Param('id') id: string) {
    const tripId = z.uuid().safeParse(id);
    if (!tripId.success) throw new NotFoundException();
    const row = (await this.db.pool.query<{ driver_id: string | null; rider_id: string; profile_photo: Buffer | null; vehicle_photo: Buffer | null }>(
      `SELECT t.driver_id, t.rider_id, dp.profile_photo, dp.vehicle_photo
       FROM yamu.trips t
       LEFT JOIN yamu.driver_photos dp ON dp.driver_id = t.driver_id
       WHERE t.id = $1`,
      [tripId.data],
    )).rows[0];
    if (!row || (actor.role !== 'dispatcher' && actor.id !== row.rider_id && actor.id !== row.driver_id)) {
      throw new NotFoundException('Ride not found.');
    }
    return {
      profilePhoto: row.profile_photo ? row.profile_photo.toString('base64') : null,
      vehiclePhoto: row.vehicle_photo ? row.vehicle_photo.toString('base64') : null,
    };
  }

  @Get('admin/drivers/:id/photos')
  @Header('Cache-Control', 'private, no-store')
  async adminDriverPhotos(@Req() { actor }: ActorRequest, @Param('id') id: string) {
    if (actor.role !== 'dispatcher') throw new ForbiddenException();
    const driverId = z.uuid().safeParse(id);
    if (!driverId.success) throw new NotFoundException();
    const row = (await this.db.pool.query<{ profile_photo: Buffer | null; vehicle_photo: Buffer | null; updated_at: Date }>(
      `SELECT profile_photo, vehicle_photo, updated_at FROM yamu.driver_photos WHERE driver_id = $1`,
      [driverId.data],
    )).rows[0];
    return {
      profilePhoto: row?.profile_photo ? row.profile_photo.toString('base64') : null,
      vehiclePhoto: row?.vehicle_photo ? row.vehicle_photo.toString('base64') : null,
      updatedAt: row?.updated_at ?? null,
    };
  }

  @Get('drivers/me/verification')
  @Header('Cache-Control','private, no-store')
  async mine(@Req() {actor}:ActorRequest) {
    if(actor.role!=='driver') throw new ForbiddenException();
    return (await this.db.pool.query(`SELECT ${fields} FROM yamu.driver_checks WHERE driver_id=$1`,[actor.id])).rows[0] ?? {status:'missing'};
  }

  @Post('drivers/me/verification')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async submit(@Req() {actor}:ActorRequest,@Body() body:unknown) {
    if(actor.role!=='driver') throw new ForbiddenException();
    const parsed=application.safeParse(body);
    if(!parsed.success) throw new BadRequestException('Check all details, dates and three document photos.');
    const a=parsed.data;
    const docs: Buffer[]=[];
    for(const key of names) docs.push(await clean(a[key]));
    return this.db.transaction(async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor.id]);
      const prereq = (await c.query<{ has_profile: boolean; has_vehicle: boolean; has_card: boolean }>(
        `SELECT
          EXISTS(SELECT 1 FROM yamu.driver_photos WHERE driver_id=$1 AND profile_photo IS NOT NULL) AS has_profile,
          EXISTS(SELECT 1 FROM yamu.driver_photos WHERE driver_id=$1 AND vehicle_photo IS NOT NULL) AS has_vehicle,
          EXISTS(SELECT 1 FROM yamu.saved_cards WHERE account_id=$1) AS has_card`,
        [actor.id],
      )).rows[0];
      if (!prereq?.has_profile || !prereq?.has_vehicle || !prereq?.has_card) {
        throw new BadRequestException('Upload your driver portrait photo, vehicle photo, and save a card before submitting for approval.');
      }
      const result=await c.query(`INSERT INTO yamu.driver_checks AS old
        (driver_id,full_name,plate,vehicle,colour,licence_until,insurance_until,licence,registration,insurance,category_code)
        SELECT $1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,$10,coalesce($11,'standard')
        WHERE least($6::date,$7::date)>=${today}
          AND ($11::text IS NULL OR EXISTS(SELECT 1 FROM yamu.vehicle_categories WHERE code=$11 AND enabled))
        ON CONFLICT(driver_id) DO UPDATE SET full_name=$2,plate=$3,vehicle=$4,colour=$5,
          licence_until=$6,insurance_until=$7,licence=$8,registration=$9,insurance=$10,
          status='pending',category_code=excluded.category_code,reason=NULL,revision=gen_random_uuid(),updated_at=clock_timestamp()
        WHERE old.status='rejected' OR (old.status IN ('approved','pending') AND least(old.licence_until,old.insurance_until)<${today})
        RETURNING ${fields}`,[actor.id,a.fullName,a.plate,a.vehicle,a.colour,a.licenceUntil,a.insuranceUntil,...docs,a.categoryCode??null]);
      if(!result.rowCount) throw new ConflictException('Check your expiry dates and vehicle category, or refresh your application status.');
      await c.query("INSERT INTO yamu.driver_check_events(driver_id,actor_id,revision,action) VALUES ($1,$1,$2,'submitted')",[actor.id,result.rows[0].revision]);
      return result.rows[0];
    });
  }

  @Get('admin/verifications')
  @Header('Cache-Control','private, no-store')
  async queue(@Req() {actor}:ActorRequest) {
    if(actor.role!=='dispatcher') throw new ForbiddenException();
    return (await this.db.pool.query(`SELECT ${fields},a.display_name AS "account",
      (SELECT name FROM yamu.vehicle_categories WHERE code=v.category_code) AS "categoryName",
      EXISTS(SELECT 1 FROM yamu.driver_photos dp WHERE dp.driver_id=v.driver_id AND dp.profile_photo IS NOT NULL) AS "hasProfilePhoto",
      EXISTS(SELECT 1 FROM yamu.driver_photos dp WHERE dp.driver_id=v.driver_id AND dp.vehicle_photo IS NOT NULL) AS "hasVehiclePhoto",
      EXISTS(SELECT 1 FROM yamu.saved_cards sc WHERE sc.account_id=v.driver_id) AS "hasCard"
      FROM yamu.driver_checks v JOIN yamu.accounts a ON a.id=v.driver_id
      ORDER BY (v.status='pending') DESC,v.updated_at DESC`)).rows;
  }

  @Get('admin/verifications/:revision/:kind')
  @Header('Cache-Control','private, no-store')
  async document(@Req() {actor}:ActorRequest,@Param() params:unknown) {
    if(actor.role!=='dispatcher') throw new ForbiddenException();
    const parsed=z.object({revision:z.uuid(),kind:z.enum(names)}).safeParse(params);
    if(!parsed.success) throw new NotFoundException();
    const {revision,kind}=parsed.data;
    const result=await this.db.pool.query(`SELECT ${kind} AS photo FROM yamu.driver_checks WHERE revision=$1`,[revision]);
    if(!result.rowCount) throw new NotFoundException();
    return {photo:result.rows[0].photo.toString('base64')};
  }

  @Post('admin/verifications')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async decide(@Req() {actor}:ActorRequest,@Body() body:unknown) {
    if(actor.role!=='dispatcher') throw new ForbiddenException();
    const parsed=decision.safeParse(body);
    if(!parsed.success) throw new BadRequestException('Invalid review.');
    const {revision,action,reason,checked}=parsed.data;
    if(action==='approved' ? new Set(checked).size!==3 : reason.length<3)
      throw new BadRequestException('Check every document for approval or provide a reason.');
    const from=action==='suspended'?'approved':action==='pending'?'suspended':'pending';
    try {
      return await this.db.transaction(async c=>{
        const found=await c.query('SELECT driver_id FROM yamu.driver_checks WHERE revision=$1',[revision]);
        const id=found.rows[0]?.driver_id;
        if(!id) throw new ConflictException('This review changed. Refresh the list.');
        await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
        if (action === 'approved') {
          const prereq = (await c.query<{ has_profile: boolean; has_vehicle: boolean; has_card: boolean }>(
            `SELECT
              EXISTS(SELECT 1 FROM yamu.driver_photos WHERE driver_id=$1 AND profile_photo IS NOT NULL) AS has_profile,
              EXISTS(SELECT 1 FROM yamu.driver_photos WHERE driver_id=$1 AND vehicle_photo IS NOT NULL) AS has_vehicle,
              EXISTS(SELECT 1 FROM yamu.saved_cards WHERE account_id=$1) AS has_card`,
            [id],
          )).rows[0];
          if (!prereq?.has_profile || !prereq?.has_vehicle || !prereq?.has_card) {
            throw new BadRequestException('Cannot approve driver until driver portrait photo, vehicle photo, and a saved card are on file.');
          }
        }
        const changed=await c.query(`UPDATE yamu.driver_checks SET status=$2,reason=nullif($3,''),revision=gen_random_uuid(),updated_at=clock_timestamp()
          WHERE revision=$1 AND status=$4 AND ($2<>'approved' OR least(licence_until,insurance_until)>=${today})
          RETURNING revision`,[revision,action,reason,from]);
        if(!changed.rowCount) throw new ConflictException('Review changed or documents expired. Refresh the list.');
        await c.query('INSERT INTO yamu.driver_check_events(driver_id,actor_id,revision,action,reason) VALUES ($1,$2,$3,$4,$5)',[id,actor.id,revision,action,reason]);
        if(action==='suspended') {
          await c.query('DELETE FROM yamu.driver_presence WHERE driver_id=$1',[id]);
          await c.query('UPDATE yamu.offers SET expires_at=clock_timestamp() WHERE driver_id=$1 AND expires_at>clock_timestamp() AND accepted_at IS NULL',[id]);
        }
        return {status:action};
      });
    } catch(error) {
      if((error as {code?:string}).code==='23505') throw new ConflictException('This plate is already approved for another driver.');
      throw error;
    }
  }
}
