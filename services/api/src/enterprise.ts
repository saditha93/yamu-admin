import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AccountGuard, type ActorRequest } from './auth.js';
import { Database } from './database.js';

@Controller('v1/admin/enterprise')
@UseGuards(AccountGuard)
export class EnterpriseController {
  constructor(private readonly db: Database) {}

  @Get('performance')
  @Header('Cache-Control', 'private, no-store')
  async performance(@Req() { actor }: ActorRequest) {
    if (actor.role !== 'dispatcher') throw new ForbiddenException();
    const rows = (await this.db.pool.query<{
      driverId: string;
      name: string;
      plate: string | null;
      categoryCode: string | null;
      offersTotal: number;
      offersAccepted: number;
      offersDeclined: number;
      tripsCompleted: number;
      tripsCancelled: number;
      avgRating: number | null;
      ratingCount: number;
    }>(
      `SELECT a.id AS "driverId", a.display_name AS name, dc.plate, dc.category_code AS "categoryCode",
        COALESCE(o.total, 0)::int AS "offersTotal",
        COALESCE(o.accepted, 0)::int AS "offersAccepted",
        COALESCE(o.declined, 0)::int AS "offersDeclined",
        COALESCE(t.completed, 0)::int AS "tripsCompleted",
        COALESCE(rr.releases, 0)::int AS "tripsCancelled",
        r.avg_stars::float8 AS "avgRating",
        COALESCE(r.cnt, 0)::int AS "ratingCount"
       FROM yamu.accounts a
       LEFT JOIN yamu.driver_checks dc ON dc.driver_id = a.id
       LEFT JOIN LATERAL (
         SELECT count(*) AS total,
           count(*) FILTER (WHERE accepted_at IS NOT NULL) AS accepted,
           count(*) FILTER (WHERE declined_at IS NOT NULL) AS declined
         FROM yamu.offers WHERE driver_id = a.id
           AND COALESCE(accepted_at, declined_at, expires_at) >= now() - interval '30 days'
       ) o ON true
       LEFT JOIN LATERAL (
         SELECT count(*) FILTER (WHERE status = 'completed') AS completed
         FROM yamu.trips WHERE driver_id = a.id AND updated_at >= now() - interval '30 days'
       ) t ON true
       LEFT JOIN yamu.release_rates rr ON rr.driver_id=a.id
       LEFT JOIN LATERAL (
         SELECT avg(stars) AS avg_stars, count(*) AS cnt
         FROM yamu.reviews rv JOIN yamu.trips reviewed ON reviewed.id = rv.trip_id
         WHERE reviewed.driver_id = a.id
       ) r ON true
       WHERE 'driver' = ANY(a.roles) AND a.enabled
       ORDER BY COALESCE(t.completed, 0) DESC, a.display_name ASC
       LIMIT 100`,
    )).rows;

    return rows.map(row => {
      const acceptanceRate = row.offersTotal > 0 ? Math.round((row.offersAccepted / row.offersTotal) * 100) : 100;
      const totalTrips = row.tripsCompleted + row.tripsCancelled;
      const completionRate = totalTrips > 0 ? Math.round((row.tripsCompleted / totalTrips) * 100) : 100;
      const rating = row.avgRating != null ? Number(row.avgRating.toFixed(2)) : null;
      const tier =
        acceptanceRate >= 90 && completionRate >= 90 && (rating == null || rating >= 4.7)
          ? 'Platinum'
          : acceptanceRate >= 80 && completionRate >= 80
            ? 'Gold'
            : acceptanceRate >= 65
              ? 'Silver'
              : 'Needs Attention';
      return { ...row, acceptanceRate, completionRate, avgRating: rating, tier };
    });
  }

  @Get('surge-rules')
  @Header('Cache-Control', 'private, no-store')
  async listSurgeRules(@Req() { actor }: ActorRequest) {
    if (actor.role !== 'dispatcher') throw new ForbiddenException();
    return (await this.db.pool.query(
      `SELECT id, name, route_id AS "routeId", days_of_week AS "daysOfWeek",
        start_minute AS "startMinute", end_minute AS "endMinute",
        surge_percent AS "surgePercent", enabled
       FROM yamu.peak_surge_rules ORDER BY start_minute ASC, name ASC`,
    )).rows;
  }

  @Post('surge-rules')
  @HttpCode(200)
  async saveSurgeRule(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    if (actor.role !== 'dispatcher') throw new ForbiddenException();
    const parsed = z.union([
      z.strictObject({ id: z.uuid(), enabled: z.boolean() }),
      z.strictObject({
        name: z.string().trim().min(2).max(80),
        routeId: z.uuid().nullable().optional(),
        daysOfWeek: z.array(z.int().min(0).max(6)).min(1).max(7),
        startMinute: z.int().min(0).max(1439),
        endMinute: z.int().min(0).max(1439),
        surgePercent: z.int().min(100).max(250),
        enabled: z.boolean().optional(),
      }),
    ]).safeParse(body);
    if (!parsed.success) throw new BadRequestException('Check surge rule details.');

    if ('id' in parsed.data) {
      await this.db.pool.query(
        'UPDATE yamu.peak_surge_rules SET enabled = $2, updated_by = $3, updated_at = now() WHERE id = $1',
        [parsed.data.id, parsed.data.enabled, actor.id],
      );
    } else {
      const r = parsed.data;
      await this.db.pool.query(
        `INSERT INTO yamu.peak_surge_rules (name, route_id, days_of_week, start_minute, end_minute, surge_percent, enabled, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [r.name, r.routeId ?? null, r.daysOfWeek, r.startMinute, r.endMinute, r.surgePercent, r.enabled ?? true, actor.id],
      );
    }
    return this.listSurgeRules({ actor } as ActorRequest);
  }

  @Get('corporate')
  @Header('Cache-Control', 'private, no-store')
  async listCorporate(@Req() { actor }: ActorRequest) {
    if (actor.role !== 'dispatcher') throw new ForbiddenException();
    return (await this.db.pool.query(
      `SELECT id, code, name, contact_name AS "contactName", contact_email AS "contactEmail",
        credit_limit_minor AS "creditLimitMinor", used_minor AS "usedMinor", enabled, created_at AS "createdAt"
       FROM yamu.corporate_accounts ORDER BY created_at DESC LIMIT 100`,
    )).rows;
  }

  @Post('corporate')
  @HttpCode(200)
  async saveCorporate(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    if (actor.role !== 'dispatcher') throw new ForbiddenException();
    const parsed = z.union([
      z.strictObject({ id: z.uuid(), enabled: z.boolean() }),
      z.strictObject({
        code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,32}$/),
        name: z.string().trim().min(2).max(100),
        contactName: z.string().trim().min(2).max(80),
        contactEmail: z.email().max(120),
        creditLimitMinor: z.int().min(0).max(500000000),
        enabled: z.boolean().optional(),
      }),
    ]).safeParse(body);
    if (!parsed.success) throw new BadRequestException('Check corporate account details.');

    if ('id' in parsed.data) {
      await this.db.pool.query('UPDATE yamu.corporate_accounts SET enabled = $2 WHERE id = $1', [parsed.data.id, parsed.data.enabled]);
    } else {
      const c = parsed.data;
      await this.db.pool.query(
        `INSERT INTO yamu.corporate_accounts (code, name, contact_name, contact_email, credit_limit_minor, enabled, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (code) DO UPDATE SET
           name = excluded.name,
           contact_name = excluded.contact_name,
           contact_email = excluded.contact_email,
           credit_limit_minor = excluded.credit_limit_minor,
           enabled = excluded.enabled`,
        [c.code, c.name, c.contactName, c.contactEmail, c.creditLimitMinor, c.enabled ?? true, actor.id],
      );
    }
    return this.listCorporate({ actor } as ActorRequest);
  }
}
