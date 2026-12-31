import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header,
  HttpCode, NotFoundException, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AccountGuard, type ActorRequest } from './auth.js';
import { Database } from './database.js';
import {
  CATEGORY_RATING_KEYS,
  computeDriverPriority,
  listAdminDriverPriority,
  REVIEW_CATEGORY_TAGS,
  type CategoryRatings,
} from './priority.js';

const categoryStar = z.number().int().min(1).max(5);
const categoryRatingsSchema = z.strictObject({
  vehicle: categoryStar.optional(),
  driving: categoryStar.optional(),
  punctuality: categoryStar.optional(),
  service: categoryStar.optional(),
});
const review = z.strictObject({
  tripId: z.uuid(),
  stars: z.number().int().min(1).max(5),
  comment: z.string().trim().max(500).default(''),
  categories: z.array(z.enum(REVIEW_CATEGORY_TAGS)).max(6).optional(),
  categoryRatings: categoryRatingsSchema.optional(),
});
const issue = z.strictObject({ tripId:z.uuid(), category:z.enum(['Fare','Lost item','Conduct','Other']),
  details:z.string().trim().min(5).max(1000) });
const change = z.discriminatedUnion('action', [
  z.strictObject({ id:z.uuid(), action:z.literal('claim') }),
  z.strictObject({ id:z.uuid(), action:z.literal('resolve'), reply:z.string().trim().min(3).max(1000) }),
]);
const caseState = "CASE WHEN s.resolved_at IS NOT NULL THEN 'Resolved' WHEN s.owner_id IS NOT NULL THEN 'In review' ELSE 'Open' END";
function parse<T>(schema:z.ZodType<T>, value:unknown) {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException('Check the details and retry.');
  return result.data;
}
function page(rows:Record<string,unknown>[], key:string) {
  const items = rows.slice(0,10);
  return { items, next: rows.length > 10 ? items[9][key] : null };
}
function normalizeCategories(input?: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter((item): item is string => typeof item === 'string'))].slice(0, 6);
}
function normalizeCategoryRatings(input?: unknown): CategoryRatings {
  const out: CategoryRatings = {};
  if (!input || typeof input !== 'object') return out;
  const record = input as Record<string, unknown>;
  for (const key of CATEGORY_RATING_KEYS) {
    const val = record[key];
    if (typeof val === 'number' && Number.isInteger(val) && val >= 1 && val <= 5) {
      out[key] = val;
    }
  }
  return out;
}
function sameTagSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((val, idx) => val === right[idx]);
}
function sameCategoryRatings(a: CategoryRatings, b: CategoryRatings): boolean {
  return CATEGORY_RATING_KEYS.every(key => a[key] === b[key]);
}

@Controller('v1')
@UseGuards(AccountGuard)
export class FeedbackController {
  constructor(private readonly db: Database) {}

  @Get('history')
  @Header('Cache-Control','private, no-store')
  async history(@Req() {actor}:ActorRequest,@Query('before') cursor:unknown) {
    if (actor.role==='dispatcher') throw new ForbiddenException();
    const before = parse(z.uuid().optional(),cursor);
    const owner = actor.role==='driver' ? 'driver_id' : 'rider_id';
    const result = await this.db.pool.query(`
      SELECT t.id,t.status,
        ${actor.role==='driver'?`(t.status='completed' AND t.passenger_rating_eligible AND (SELECT ratings FROM yamu.safety_policy)) AS "canRatePassenger",
        (SELECT stars FROM yamu.passenger_reviews WHERE trip_id=t.id) AS "passengerStars",`:''}
        t.waiting_minor AS "waitingMinor",t.cancellation_minor AS "cancellationMinor",t.updated_at AS "endedAt",q.category_name AS "categoryName",
        CASE WHEN t.rider_id=$1 AND q.map_details IS NOT NULL THEN jsonb_build_object(
          'routeId',q.route_id,'packageId',q.map_details#>>'{ridePackage,id}',
          'pickup',q.map_details->'pickup','dropoff',coalesce(rev.details,q.map_details)->'dropoff',
          'stops',coalesce(rev.details,q.map_details)->'stops') END AS "mapDetails",
        q.pickup,coalesce(rev.dropoff,q.dropoff) AS dropoff,(c.fare_minor-c.discount_minor) AS "fareMinor",c.fare_minor AS "originalFareMinor",c.discount_minor AS "discountMinor",
        t.payment_method AS "paymentMethod",t.tip_minor AS "tipMinor",
        CASE WHEN t.payment_method='wallet' AND t.status='completed' THEN 'paid'
             WHEN t.payment_method IN ('card','lankaqr') THEN payment.status END AS "paymentStatus",
        c.recorded_at AS "cashRecordedAt",CASE WHEN t.rider_id=$1 THEN t.cancellation_reason END AS "cancellationReason",
        CASE WHEN t.rider_id=$1 AND v.stars IS NOT NULL THEN json_build_object(
          'stars',v.stars,
          'comment',v.comment,
          'categories',COALESCE(to_jsonb(v)->'categories','[]'::jsonb),
          'categoryRatings',COALESCE(to_jsonb(v)->'category_ratings','{}'::jsonb)
        ) END AS review,
        CASE WHEN s.id IS NOT NULL THEN json_build_object('category',s.category,'status',${caseState},'reply',s.reply) END AS issue
      FROM yamu.trips t JOIN yamu.quotes q ON t.quote_id=q.id LEFT JOIN yamu.route_revisions rev ON rev.id=t.route_revision_id
      LEFT JOIN yamu.cash_receipts c ON c.trip_id=t.id
      LEFT JOIN yamu.trip_payments payment ON payment.trip_id=t.id
      LEFT JOIN yamu.reviews v ON v.trip_id=t.id AND t.rider_id=$1
      LEFT JOIN yamu.support_cases s ON s.trip_id=t.id AND s.reporter=$1
      WHERE t.${owner}=$1 AND t.status IN ('completed','cancelled')
        AND ($2::uuid IS NULL OR (t.updated_at,t.id)<(SELECT updated_at,id FROM yamu.trips WHERE id=$2 AND ${owner}=$1))
      ORDER BY t.updated_at DESC,t.id DESC LIMIT 11`,[actor.id,before]);
    return page(result.rows,'id');
  }

  @Get('earnings')
  @Header('Cache-Control','private, no-store')
  async earnings(@Req() {actor}:ActorRequest) {
    if (actor.role!=='driver') throw new ForbiddenException();
    const result = await this.db.pool.query(`
      SELECT count(*)::int AS rides, coalesce(sum(c.fare_minor),0)::float8 AS total,
        coalesce(sum(c.fare_minor) FILTER (WHERE c.recorded_at>=date_trunc('day',now(),'Asia/Colombo')),0)::float8 AS today,
        coalesce(sum(c.fare_minor) FILTER (WHERE c.recorded_at>=date_trunc('week',now(),'Asia/Colombo')),0)::float8 AS week,
        round(avg(v.stars),2)::float8 AS average,count(v.stars)::int AS ratings
      FROM yamu.cash_receipts c LEFT JOIN yamu.reviews v ON v.trip_id=c.trip_id WHERE c.driver_id=$1`,[actor.id]);
    return result.rows[0];
  }

  @Get('earnings/weekly')
  @Header('Cache-Control','private, no-store')
  async weeklyEarnings(@Req() {actor}:ActorRequest) {
    if (actor.role!=='driver') throw new ForbiddenException();
    const result=await this.db.pool.query(`
      WITH days AS (
        SELECT generate_series(
          date_trunc('week',now() AT TIME ZONE 'Asia/Colombo')::date,
          (now() AT TIME ZONE 'Asia/Colombo')::date,
          interval '1 day'
        )::date AS day
      )
      SELECT to_char(d.day,'YYYY-MM-DD') AS day,
        coalesce(sum(c.fare_minor),0)::float8 AS total,
        count(c.trip_id)::int AS rides
      FROM days d LEFT JOIN yamu.cash_receipts c
        ON c.driver_id=$1 AND c.recorded_at >= d.day::timestamp AT TIME ZONE 'Asia/Colombo'
        AND c.recorded_at < (d.day+1)::timestamp AT TIME ZONE 'Asia/Colombo'
      GROUP BY d.day ORDER BY d.day`,[actor.id]);
    return result.rows;
  }

  @Get('earnings/monthly')
  @Header('Cache-Control','private, no-store')
  async monthlyEarnings(@Req() {actor}:ActorRequest) {
    if (actor.role!=='driver') throw new ForbiddenException();
    const rows=(await this.db.pool.query<{day:string;total:number;commission:number;net:number;rides:number}>(`
      WITH days AS (
        SELECT generate_series(
          (now() AT TIME ZONE 'Asia/Colombo')::date - interval '29 days',
          (now() AT TIME ZONE 'Asia/Colombo')::date,
          interval '1 day'
        )::date AS day
      )
      SELECT to_char(d.day,'YYYY-MM-DD') AS day,
        coalesce(sum(c.fare_minor),0)::float8 AS total,
        coalesce(sum(c.commission_minor),0)::float8 AS commission,
        coalesce(sum(c.fare_minor - c.commission_minor),0)::float8 AS net,
        count(c.trip_id)::int AS rides
      FROM days d LEFT JOIN yamu.cash_receipts c
        ON c.driver_id=$1 AND c.recorded_at >= d.day::timestamp AT TIME ZONE 'Asia/Colombo'
        AND c.recorded_at < (d.day+1)::timestamp AT TIME ZONE 'Asia/Colombo'
      GROUP BY d.day ORDER BY d.day`,[actor.id])).rows;
    const monthTotal = rows.reduce((s, r) => s + r.total, 0);
    const monthNet = rows.reduce((s, r) => s + r.net, 0);
    const monthRides = rows.reduce((s, r) => s + r.rides, 0);
    const csvLines = [
      'Date,Rides,Gross LKR,Commission LKR,Net LKR',
      ...rows.filter(r => r.rides > 0).map(r => `${r.day},${r.rides},${(r.total / 100).toFixed(2)},${(r.commission / 100).toFixed(2)},${(r.net / 100).toFixed(2)}`),
      `TOTAL (30d),${monthRides},${(monthTotal / 100).toFixed(2)},${((monthTotal - monthNet) / 100).toFixed(2)},${(monthNet / 100).toFixed(2)}`,
    ];
    return { days: rows, monthTotal, monthNet, monthRides, statementCsv: csvLines.join('\n') };
  }

  @Get('drivers/me/priority')
  @Header('Cache-Control', 'private, no-store')
  async driverPriority(@Req() { actor }: ActorRequest) {
    if (actor.role !== 'driver') throw new ForbiddenException();
    const map = await computeDriverPriority(this.db, [actor.id]);
    const priority = map.get(actor.id);
    if (!priority) throw new NotFoundException('Driver profile not found.');
    const { completedRides: _completedRides, ...payload } = priority;
    return payload;
  }

  @Get('admin/driver-priority')
  @Header('Cache-Control', 'private, no-store')
  async adminDriverPriority(@Req() { actor }: ActorRequest) {
    if (actor.role !== 'dispatcher') throw new ForbiddenException();
    return listAdminDriverPriority(this.db);
  }

  @Post('reviews')
  @HttpCode(200)
  async rate(@Req() {actor}:ActorRequest,@Body() body:unknown) {
    if (actor.role!=='rider') throw new ForbiddenException();
    const a = parse(review,body);
    const categories = normalizeCategories(a.categories);
    const categoryRatings = normalizeCategoryRatings(a.categoryRatings);
    try {
      await this.db.pool.query(
        `INSERT INTO yamu.reviews(trip_id,stars,comment,categories,category_ratings)
         SELECT id,$3,$4,$5::text[],$6::jsonb FROM yamu.trips WHERE id=$1 AND rider_id=$2 AND status='completed'
         ON CONFLICT DO NOTHING`,
        [a.tripId, actor.id, a.stars, a.comment, categories, JSON.stringify(categoryRatings)],
      );
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === '42703' && categories.length === 0 && Object.keys(categoryRatings).length === 0) {
        await this.db.pool.query(
          `INSERT INTO yamu.reviews(trip_id,stars,comment)
           SELECT id,$3,$4 FROM yamu.trips WHERE id=$1 AND rider_id=$2 AND status='completed'
           ON CONFLICT DO NOTHING`,
          [a.tripId, actor.id, a.stars, a.comment],
        );
      } else {
        throw error;
      }
    }
    const savedRow = (await this.db.pool.query<{
      stars: number;
      comment: string;
      categories: unknown;
      categoryRatings: unknown;
    }>(
      `SELECT v.stars, v.comment,
         COALESCE(to_jsonb(v)->'categories', '[]'::jsonb) AS categories,
         COALESCE(to_jsonb(v)->'category_ratings', '{}'::jsonb) AS "categoryRatings"
       FROM yamu.reviews v JOIN yamu.trips t ON t.id=v.trip_id
       WHERE t.id=$1 AND t.rider_id=$2`,
      [a.tripId, actor.id],
    )).rows[0];
    if (!savedRow) throw new NotFoundException('Completed ride not found.');
    const saved = {
      stars: savedRow.stars,
      comment: savedRow.comment,
      categories: normalizeCategories(savedRow.categories),
      categoryRatings: normalizeCategoryRatings(savedRow.categoryRatings),
    };
    if (
      saved.stars !== a.stars ||
      saved.comment !== a.comment ||
      !sameTagSet(saved.categories, categories) ||
      !sameCategoryRatings(saved.categoryRatings, categoryRatings)
    ) {
      throw new ConflictException('Already rated. Reopen ride history.');
    }
    return saved;
  }

  @Post('support')
  @HttpCode(200)
  async report(@Req() {actor}:ActorRequest,@Body() body:unknown) {
    if (actor.role==='dispatcher') throw new ForbiddenException();
    const a = parse(issue,body);
    await this.db.pool.query(`INSERT INTO yamu.support_cases(trip_id,reporter,category,details)
      SELECT id,$2,$3,$4 FROM yamu.trips WHERE id=$1 AND (rider_id=$2 OR driver_id=$2)
      AND status IN ('completed','cancelled') ON CONFLICT DO NOTHING`,[a.tripId,actor.id,a.category,a.details]);
    const saved = (await this.db.pool.query(`SELECT category,details,reply,${caseState} AS status
      FROM yamu.support_cases s WHERE trip_id=$1 AND reporter=$2`,[a.tripId,actor.id])).rows[0];
    if (!saved) throw new NotFoundException('Past ride not found.');
    if (saved.category!==a.category || saved.details!==a.details) throw new ConflictException('Already reported. Reopen ride history.');
    return saved;
  }

  @Post('admin/feedback')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async inbox(@Req() {actor}:ActorRequest,@Body() body:unknown) {
    if (actor.role!=='dispatcher') throw new ForbiddenException();
    const a = parse(z.strictObject({list:z.enum(['active','resolved','reviews']),before:z.uuid().nullish()}),body);
    if (a.list==='reviews') {
      const result = await this.db.pool.query(`
        SELECT v.trip_id AS id,v.trip_id AS "tripId",v.created_at AS "createdAt",v.stars,v.comment,
          COALESCE(to_jsonb(v)->'categories','[]'::jsonb) AS categories,
          COALESCE(to_jsonb(v)->'category_ratings','{}'::jsonb) AS "categoryRatings",
          d.display_name AS driver
        FROM yamu.reviews v JOIN yamu.trips t ON t.id=v.trip_id JOIN yamu.accounts d ON d.id=t.driver_id
        WHERE $1::uuid IS NULL OR (v.created_at,v.trip_id)<(SELECT created_at,trip_id FROM yamu.reviews WHERE trip_id=$1)
        ORDER BY v.created_at DESC,v.trip_id DESC LIMIT 11`,[a.before]);
      return page(result.rows,'id');
    }
    const result = await this.db.pool.query(`
      SELECT s.id,s.trip_id AS "tripId",s.created_at AS "createdAt",s.category,s.details,s.reply,
        ${caseState} AS status,r.role AS reporter,r.display_name AS name,o.display_name AS owner,s.owner_id=$2 AS mine,
        s.resolved_at AS "resolvedAt"
      FROM yamu.support_cases s JOIN yamu.accounts r ON r.id=s.reporter LEFT JOIN yamu.accounts o ON o.id=s.owner_id
      WHERE (s.resolved_at IS NOT NULL)=$3 AND ($1::uuid IS NULL OR
        (s.created_at,s.id)<(SELECT created_at,id FROM yamu.support_cases WHERE id=$1))
      ORDER BY s.created_at DESC,s.id DESC LIMIT 11`,[a.before,actor.id,a.list==='resolved']);
    return page(result.rows,'id');
  }

  @Post('admin/support')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async handle(@Req() {actor}:ActorRequest,@Body() body:unknown) {
    if (actor.role!=='dispatcher') throw new ForbiddenException();
    const a = parse(change,body);
    const result = a.action==='claim'
      ? await this.db.pool.query(`UPDATE yamu.support_cases SET owner_id=$2,claimed_at=now()
          WHERE id=$1 AND owner_id IS NULL`,[a.id,actor.id])
      : await this.db.pool.query(`UPDATE yamu.support_cases SET reply=$3,resolved_at=now()
          WHERE id=$1 AND owner_id=$2 AND resolved_at IS NULL`,[a.id,actor.id,a.reply]);
    if (!result.rowCount) throw new ConflictException('Case already changed or assigned to another reviewer. Refresh the list.');
    return { ok:true };
  }
}
