import {rideCall,voiceConfig} from './ride-calls.js';
import {evaluateRelease,driverNotice,suspensionUntil} from './release-policy.js';
import {payHereRefundEnabled} from './payhere.js';
import { balances } from './finance.js';
import {
  computeDriverPriority,
  dispatchCompositeScore,
  isBestTrip,
  toActiveRideDriverPriority,
  type ActiveRideDriverPriority,
} from './priority.js';
import {countRequest} from './request-limit.js';
import { stripeCardEnabled } from './payments.js';
import { lankaQrEnabled } from './lankaqr.js';
import {discount} from './promotions.js';
import { roadDistance, mapsUsage, addressSearch,reverseGeocode, trafficDuration } from './google-maps.js';
import { analyzeSemanticQuery, rankSemanticResults, type SearchCandidate } from './semantic-search.js';
import { remember } from './places.js';
import { eligible } from './verification.js';
import { distance, price, roadFare, type Pins, type Point, type Tariff } from './pricing.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Actor, Role } from './auth.js';
import { Database } from './database.js';

type Status = 'requested' | 'assigned' | 'arrived' | 'in_progress' | 'completed' | 'cancelled';
type Action = 'arrive' | 'start' | 'complete' | 'cancel' | 'no-show';
type Trip = {
  passenger_rating_eligible?:boolean; passenger_stars?:number|null; ratings_enabled?:boolean;
  quote_id:string;
  discount_minor:number;promotion_code:string|null;
  dispatch_round:number;
  rider_slot:number;
  arrived_at: Date|null; pickup_policy: {free_minutes:number;no_show_minutes:number;wait_minor:number;cancel_minor:number}|null; waiting_minor:number; cancellation_minor:number;
  guest_name: string | null;
  category_code:string; category_name:string; pickup_at: Date | null; id: string; rider_id: string; driver_id: string | null; status: Status; version: number;
  cancellation_reason: string | null;
  failed_pin_attempts: number; pickup: string; dropoff: string; fare_minor: number;
  map_details: (Pins & {baseMinor:number;perKmMinor:number;meters:number;distanceSource?:string}) | null; route_revision_id:string|null; completed_stops:number;
  pickup_identity: { name: string; vehicle: string; plate: string; colour: string } | null;
  position: { latitude: number; longitude: number; capturedAt: string } | null;
  updated_at: Date; cash_recorded_at: Date | null; tip_minor?: number; payment_method?: 'cash' | 'lankaqr' | 'card' | 'wallet'; payment_provider?:string; payment_status?: 'pending' | 'paid' | 'failed' | 'refunded' | null;
};
type Offer = { declined_at: Date | null; id: string; trip_id: string; driver_id: string; expires_at: Date; accepted_at: Date | null };
// Haversine distance key for both booking-time and presence-triggered matching.
const distanceKey = `power(sin(radians(p.latitude - pos.lat)/2),2)
  + cos(radians(p.latitude))*cos(radians(pos.lat))
  * power(sin(radians(p.longitude - pos.lon)/2),2)`;
const nearbyLimit = 'power(sin(5.0/(2*6371)),2)';
const matchingTables = `FROM yamu.trips t JOIN yamu.quotes q ON q.id = t.quote_id
  JOIN yamu.service_routes r ON r.id = q.route_id
  CROSS JOIN LATERAL (SELECT
    COALESCE((q.map_details #>> '{pickup,latitude}')::float8,r.pickup_lat) AS lat,
    COALESCE((q.map_details #>> '{pickup,longitude}')::float8,r.pickup_lon) AS lon) pos
  CROSS JOIN yamu.driver_presence p JOIN yamu.accounts a ON a.id = p.driver_id`;
const breakUntil = (id:string) => `(SELECT resume_at FROM yamu.offer_breaks
  WHERE driver_id=${id} AND resume_at>now())`;
const offersAllowed = (id:string) => `(${breakUntil(id)} IS NULL AND ${suspensionUntil(id)} IS NULL)`;
const commissionClear = (driverId: string) => `(
  COALESCE((SELECT (config->>'driverCommissionLimitLkr')::int FROM yamu.platform_settings WHERE id = 1), 1500) <= 0
  OR (
    COALESCE((SELECT SUM(commission_minor - discount_minor) FROM yamu.cash_receipts WHERE driver_id = ${driverId}), 0)
    + COALESCE((SELECT SUM(amount_minor) FROM yamu.finance_events WHERE driver_id = ${driverId}), 0)
  ) < COALESCE((SELECT (config->>'driverCommissionLimitLkr')::int FROM yamu.platform_settings WHERE id = 1), 1500) * 100
)`;
const eligiblePair = `t.status='requested' AND t.updated_at > clock_timestamp() - interval '5 minutes' AND r.auto_offer AND r.enabled
  AND (q.map_details IS NULL OR r.map_enabled) AND a.enabled AND 'driver'=ANY(a.roles) AND ${eligible('a.id')} AND ${commissionClear('a.id')} AND ${offersAllowed('a.id')} AND EXISTS(SELECT FROM yamu.driver_checks dc WHERE dc.driver_id=a.id AND dc.category_code=q.category_code)
  AND NOT EXISTS (SELECT 1 FROM yamu.offers prior
    WHERE prior.trip_id=t.id AND prior.driver_id=p.driver_id
      AND (prior.accepted_at IS NOT NULL OR prior.declined_at IS NOT NULL OR prior.dispatch_round=t.dispatch_round))`;

const scheduleWindow = `(SELECT json_build_object('leadMinutes',lead_minutes,'horizonDays',horizon_days,
  'serverTime',clock_timestamp()) FROM yamu.service_routes r WHERE r.id=quotes.route_id AND r.enabled
  AND r.auto_offer AND r.schedule_enabled) AS schedule`;
const tripSelect = `SELECT t.*,
 (SELECT ratings FROM yamu.safety_policy) AS ratings_enabled,
 (SELECT stars FROM yamu.passenger_reviews WHERE trip_id=t.id) AS passenger_stars,q.discount_minor,q.promotion_code,q.category_code,q.category_name, sr.pickup_at, coalesce(rev.details,q.map_details) AS map_details, q.pickup, coalesce(rev.dropoff,q.dropoff) AS dropoff, (coalesce(rev.fare_minor,q.fare_minor)+t.waiting_minor) AS fare_minor, c.recorded_at AS cash_recorded_at, tp.provider AS payment_provider,tp.status AS payment_status,
  CASE WHEN l.trip_id IS NOT NULL THEN json_build_object('latitude', l.latitude,
    'longitude', l.longitude, 'capturedAt', l.captured_at) END AS position
  FROM yamu.trips t JOIN yamu.quotes q ON t.quote_id = q.id
  LEFT JOIN yamu.route_revisions rev ON rev.id=t.route_revision_id
  LEFT JOIN yamu.scheduled_rides sr ON sr.trip_id=t.id
  LEFT JOIN yamu.cash_receipts c ON c.trip_id = t.id
  LEFT JOIN yamu.trip_payments tp ON tp.trip_id = t.id
  LEFT JOIN yamu.trip_locations l ON l.trip_id = t.id
    AND t.status IN ('assigned','arrived','in_progress')
    AND l.captured_at > now() - interval '30 seconds'`;

@Injectable()
export class Booking {
  private readonly pinSecret: string;

  constructor(private readonly db: Database) {
    this.pinSecret = process.env.PICKUP_PIN_SECRET ?? '';
    if (!/^[a-f0-9]{64}$/i.test(this.pinSecret)) {
      throw new Error('PICKUP_PIN_SECRET must contain 32 random bytes encoded as hex.');
    }
  }

  private requireRole(actor: Actor, role: Role) {
    if (actor.role !== role) throw new ForbiddenException('This action is unavailable for your role.');
  }

  private pickupPin(trip: Trip) {
    const digest = createHmac('sha256', Buffer.from(this.pinSecret, 'hex'))
      .update(`${trip.id}:${trip.driver_id}`).digest();
    return String(digest.readUInt32BE() % 10000).padStart(4, '0');
  }

  private snapshot(trip: Trip, actor: Actor, driverPriority?: ActiveRideDriverPriority) {
    return {
      ...(actor.role==='driver' && actor.id===trip.driver_id && trip.status==='completed' && trip.passenger_rating_eligible && trip.ratings_enabled
        ? {canRatePassenger:true,passengerStars:trip.passenger_stars} : {}),
      id: trip.id,dispatchRound:trip.dispatch_round,riderSlot:trip.rider_slot,categoryCode:trip.category_code,categoryName:trip.category_name,
      ...(trip.guest_name && ['requested', 'assigned', 'arrived', 'in_progress'].includes(trip.status)
        ? { guestName: trip.guest_name } : {}),
      ...(trip.pickup_at ? {pickupAt:trip.pickup_at} : {}),
      ...(trip.status === 'requested' ? { searchUntil: new Date(trip.updated_at.getTime() + 300000), serverTime: new Date() } : {}),
      ...(trip.cancellation_reason && (actor.role !== 'driver'||trip.cancellation_reason==='Passenger no-show') ? { cancellationReason: trip.cancellation_reason } : {}),
      ...(trip.map_details ? { mapDetails: trip.map_details } : {}),
      pickup: trip.pickup,
      dropoff: trip.dropoff,
      fareMinor: trip.fare_minor-trip.discount_minor, originalFareMinor:trip.fare_minor,discountMinor:trip.discount_minor,promotionCode:trip.promotion_code, waitingMinor:trip.waiting_minor,cancellationMinor:trip.cancellation_minor,
      ...(trip.arrived_at && trip.pickup_policy ? {arrivedAt:trip.arrived_at,pickupPolicy:trip.pickup_policy,...(trip.status==='arrived'?{serverTime:new Date()}:{})} : {}),
      currency: 'LKR',
      status: trip.status,
      version: trip.version,
      completedStops:trip.completed_stops,
      ...(trip.position && (actor.id === trip.rider_id || actor.id === trip.driver_id) ? { driverLocation: trip.position } : {}),
      ...(trip.pickup_identity && (actor.id === trip.rider_id || actor.role === 'dispatcher')
        ? { pickupIdentity: trip.pickup_identity } : {}),
      ...(driverPriority && ['assigned', 'arrived', 'in_progress'].includes(trip.status) && (actor.id === trip.rider_id || actor.role === 'dispatcher')
        ? { driverPriority } : {}),
      driverAssigned: trip.driver_id !== null,
      updatedAt: trip.updated_at,
      cashRecordedAt: trip.cash_recorded_at,
      tipMinor: trip.tip_minor ?? 0,
      ...(actor.role==='dispatcher'?{refundSupported:['paypal','stripe'].includes(trip.payment_provider??'')||(trip.payment_provider==='payhere'&&payHereRefundEnabled())}:{}),
      paymentMethod: trip.payment_method ?? 'cash',
      ...(trip.payment_status ? { paymentStatus: trip.payment_status } : trip.payment_method === 'wallet' ? { paymentStatus: 'paid' as const } : {}),
      ...(actor.id === trip.rider_id && trip.status === 'arrived' && trip.failed_pin_attempts < 5
        ? { pickupPin: this.pickupPin(trip) } : {}),
    };
  }

  private async get(id: string, client: PoolClient, lock = false) {
    const result = await client.query<Trip>(
      tripSelect + ' WHERE t.id = $1' + (lock ? ' FOR UPDATE OF t' : ''), [id],
    );
    if (!result.rows[0]) throw new NotFoundException('Ride not found.');
    return result.rows[0];
  }

  // Call with the trip locked. Reconcile the net ledger, never the first debit alone.
  private async reconcileWallet(client:PoolClient,trip:Trip,target:number,actor:Actor){
    if(trip.payment_method!=='wallet')return;
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,29))',[trip.rider_id]);
    const ledger=(await client.query(
      `SELECT coalesce(sum(amount_minor),0)::bigint AS balance,
        -coalesce(sum(amount_minor) FILTER(WHERE trip_id=$2 AND kind IN ('ride_debit','refund')),0)::bigint AS charged
       FROM yamu.rider_wallet_entries WHERE rider_id=$1`,[trip.rider_id,trip.id])).rows[0];
    const delta=Number(ledger.charged)-Math.max(0,target);
    if(!delta)return;
    if(Number(ledger.balance)+delta<0)throw new ConflictException('Insufficient Yamu Wallet balance. Add funds before continuing.');
    await client.query(
      `INSERT INTO yamu.rider_wallet_entries(rider_id,trip_id,kind,amount_minor,note,actor_id)
       VALUES($1,$2,$3,$4,'Ride balance update',$5)`,
      [trip.rider_id,trip.id,delta>0?'refund':'ride_debit',delta,actor.id]);
  }

  private async setStatus(client: PoolClient, trip: Trip, actor: Actor, status: Status, driver = trip.driver_id) {
    const result = await client.query<{ version: number }>(
      `UPDATE yamu.trips SET status = $2, driver_id = $3, version = version + 1,
       pickup_identity = CASE
         WHEN $2 = 'assigned' THEN (
           SELECT jsonb_build_object('name',split_part(full_name,' ',1),'plate',plate,'colour',colour,'vehicle',vehicle)
           FROM yamu.driver_checks WHERE driver_id=$3)
         WHEN $2 IN ('completed','cancelled') THEN NULL
         ELSE pickup_identity END,
       updated_at = clock_timestamp() WHERE id = $1 RETURNING version`, [trip.id, status, driver],
    );
    if (status === 'completed' || status === 'cancelled') {
      await client.query('DELETE FROM yamu.trip_locations WHERE trip_id = $1', [trip.id]);
    }
    await this.recordEvent(client, trip.id, result.rows[0].version, actor.id, status);
  }

  private async recordEvent(client: PoolClient, id: string, version: number, actorId: string, status: Status) {
    await client.query(
      'INSERT INTO yamu.trip_events (trip_id,version,actor_id,status) VALUES ($1,$2,$3,$4)',
      [id, version, actorId, status],
    );
  }

  private rethrowConflict(error: unknown) {
    const failure = error as { code?: string; constraint?: string };
    if (failure?.code === '23505' && failure.constraint === 'one_active_ride_per_rider') {
      throw new ConflictException('You already have an active ride.');
    }
    if (failure?.code === '23505' && failure.constraint === 'one_active_ride_per_driver') {
      throw new ConflictException('This driver already has an active ride.');
    }
    throw error;
  }

  async driverCenter(actor:Actor){
    this.requireRole(actor,'driver');
    const result=await this.db.pool.query(`SELECT pickup_lat AS latitude,pickup_lon AS longitude
      FROM yamu.service_routes WHERE enabled AND map_enabled AND pickup_lat IS NOT NULL
      AND pickup_lon IS NOT NULL ORDER BY pickup,id LIMIT 1`);
    return {center:result.rows[0]??null};
  }

  async driverZones(actor: Actor) {
    this.requireRole(actor, 'driver');
    return (await this.db.pool.query(
      `SELECT id, pickup, pickup_lat AS latitude, pickup_lon AS longitude,
              radius_km AS "radiusKm", surge_percent AS "surgePercent"
       FROM yamu.service_routes
       WHERE enabled AND map_enabled AND pickup_lat IS NOT NULL AND pickup_lon IS NOT NULL
       ORDER BY surge_percent DESC, pickup LIMIT 50`,
    )).rows;
  }

  async nearbyDrivers(actor: Actor, point: Point) {
    this.requireRole(actor, 'rider');
    const cfg = await this.platformSettings();
    const maxMeters = Math.max(1000, Math.min(50000, Number(cfg.nearbyRadiusKm ?? 8) * 1000));
    const rows = (await this.db.pool.query<{ latitude: number; longitude: number; categoryCode: string }>(
      `SELECT p.latitude, p.longitude, COALESCE(dc.category_code, 'standard') AS "categoryCode"
       FROM yamu.driver_presence p
       JOIN yamu.accounts a ON a.id = p.driver_id
       LEFT JOIN yamu.driver_checks dc ON dc.driver_id = a.id
       WHERE p.captured_at > clock_timestamp() - interval '60 seconds'
         AND a.enabled AND 'driver' = ANY(a.roles) AND ${eligible('a.id')} AND ${commissionClear('a.id')} AND ${offersAllowed('a.id')}
         AND NOT EXISTS (SELECT 1 FROM yamu.trips t WHERE t.driver_id = a.id AND t.status IN ('assigned','arrived','in_progress'))
       LIMIT 40`,
    )).rows;
    const drivers = rows
      .map(row => {
        const meters = Math.round(distance(point, { latitude: row.latitude, longitude: row.longitude }));
        return {
          latitude: Number(row.latitude.toFixed(4)),
          longitude: Number(row.longitude.toFixed(4)),
          categoryCode: row.categoryCode,
          distanceMeters: meters,
          etaMinutes: Math.max(2, Math.ceil(meters / 400)),
        };
      })
      .filter(d => d.distanceMeters <= maxMeters)
      .sort((a, b) => a.distanceMeters - b.distanceMeters)
      .slice(0, 15);
    return {
      drivers,
      nearestEtaMinutes: drivers[0]?.etaMinutes ?? null,
    };
  }

  async routes(actor: Actor) {
    this.requireRole(actor, 'rider');
    return (await this.db.pool.query(
      `SELECT id,pickup,dropoff,CASE WHEN map_enabled THEN json_build_object(
         'latitude',pickup_lat,'longitude',pickup_lon) END AS center,radius_km AS "radiusKm"
       FROM yamu.service_routes WHERE enabled ORDER BY pickup,dropoff LIMIT 100`,
    )).rows;
  }

  async createPricingPlan(actor: Actor, plan: {
    pickup: string; dropoff: string; latitude: number; longitude: number;
    baseLkr: number; kmLkr: number; radiusKm: number; surgePercent?: number;
    geofencePolygon?: [number, number][] | null;
  }) {
    this.requireRole(actor, 'dispatcher');
    const surge = plan.surgePercent ?? 100;
    const fareMinor = Math.max(10000, Math.round((plan.baseLkr + plan.kmLkr * 5) * 100));
    const created = await this.db.pool.query(
      `INSERT INTO yamu.service_routes (pickup, dropoff, fare_minor, enabled, auto_offer, map_enabled, route_changes_enabled, pickup_lat, pickup_lon, base_lkr, km_lkr, radius_km, surge_percent, geofence_polygon)
       VALUES ($1, $2, $3, true, true, true, true, $4, $5, $6, $7, $8, $9, $10::jsonb)
       RETURNING id, pickup, dropoff, map_enabled AS enabled, route_changes_enabled AS "routeChangesEnabled",
                 base_lkr AS "baseLkr", km_lkr AS "kmLkr", radius_km AS "radiusKm", surge_percent AS "surgePercent",
                 geofence_polygon AS "geofencePolygon"`,
      [plan.pickup, plan.dropoff, fareMinor, plan.latitude, plan.longitude, plan.baseLkr, plan.kmLkr, plan.radiusKm, surge, plan.geofencePolygon ? JSON.stringify(plan.geofencePolygon) : null],
    );
    await this.db.pool.query(
      `INSERT INTO yamu.staff_access_events (actor_id, target_id, action, detail) VALUES ($1, $1, 'pricing_plan_created', $2)`,
      [actor.id, `Created pricing plan ${plan.pickup} -> ${plan.dropoff} (Base LKR ${plan.baseLkr}, ${plan.kmLkr}/km, ${plan.radiusKm}km)`],
    );
    return created.rows[0];
  }

  async customRoles(actor: Actor, input?: { code: string; name: string; description?: string; permissions: string[] }) {
    this.requireRole(actor, 'dispatcher');
    if (input) {
      await this.db.pool.query(
        `INSERT INTO yamu.custom_roles (code, name, description, permissions, created_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (code) DO UPDATE
           SET name = EXCLUDED.name, description = EXCLUDED.description, permissions = EXCLUDED.permissions`,
        [input.code, input.name, input.description ?? '', input.permissions, actor.id],
      );
      await this.db.pool.query(
        `INSERT INTO yamu.staff_access_events (actor_id, target_id, action, detail) VALUES ($1, $1, 'role_created', $2)`,
        [actor.id, `Saved role ${input.code} (${input.name}) with ${input.permissions.length} permissions`],
      );
    }
    return (await this.db.pool.query(
      `SELECT code, name, description, permissions, created_at AS "createdAt"
       FROM yamu.custom_roles ORDER BY code`,
    )).rows;
  }

  async platformSettings(actor?: Actor, update?: Record<string, unknown>):Promise<Record<string,unknown>> {
    if (actor && update) {
      this.requireRole(actor, 'dispatcher');
      const existing = (await this.db.pool.query<{ config: Record<string, unknown> }>(
        'SELECT config FROM yamu.platform_settings WHERE id = 1',
      )).rows[0]?.config ?? {};
      const merged = { ...existing, ...update, freeMapsFallbackEnabled:false };
      await this.db.pool.query(
        `INSERT INTO yamu.platform_settings (id, config, updated_by, updated_at)
         VALUES (1, $1::jsonb, $2, clock_timestamp())
         ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()`,
        [JSON.stringify(merged), actor.id],
      );
      await this.db.pool.query(
        `INSERT INTO yamu.staff_access_events (actor_id, target_id, action, detail) VALUES ($1, $1, 'platform_settings_updated', $2)`,
        [actor.id, `Updated platform settings (${Object.keys(update).join(', ')})`],
      );
      return {...merged,voiceConfigured:!!voiceConfig()};
    }
    if (actor) this.requireRole(actor, 'dispatcher');
    const row = (await this.db.pool.query<{ config: Record<string, unknown> }>(
      'SELECT config FROM yamu.platform_settings WHERE id = 1',
    )).rows[0];
    return row?.config ? {...row.config,freeMapsFallbackEnabled:false,...(actor?{voiceConfigured:!!voiceConfig()}:{})} : {
      dailyQuestTargetRides: 5,
      dailyQuestBonusLkr: 500,
      docExpiryWarningDays: 30,
      tipPresetsLkr: [100, 200, 500],
      nearbyRadiusKm: 8,
      freeMapsFallbackEnabled: false,
      paypalLkrPerUsdOverride: 0,
      supportPhone: '+94 11 200 9268',
      supportEmail: 'support@yamu.taxi',
      emergencyPoliceNumber: '119',
      emergencyAmbulanceNumber: '1990',
      offerExpirySeconds: 45,
      searchTimeoutMinutes: 5,
      driverCommissionLimitLkr: 1500,
      announcementBanner: '',
    };
  }

  async mapSettings(actor: Actor, settings?: Tariff & { routeId: string; enabled: boolean; routeChangesEnabled?:boolean; surgePercent?:number; geofencePolygon?: [number, number][] | null }) {
    this.requireRole(actor, 'dispatcher');
    if (settings) {
      const surge = settings.surgePercent ?? 100;
      const hasPoly = settings.geofencePolygon !== undefined;
      const polyJson = hasPoly ? (settings.geofencePolygon ? JSON.stringify(settings.geofencePolygon) : null) : null;
      const result = await this.db.pool.query(
        `UPDATE yamu.service_routes SET map_enabled=$2,base_lkr=$3,km_lkr=$4,radius_km=$5,route_changes_enabled=coalesce($6,route_changes_enabled),surge_percent=$7,
          geofence_polygon = CASE WHEN $8 THEN $9::jsonb ELSE geofence_polygon END
         WHERE id=$1 AND enabled AND pickup_lat IS NOT NULL AND pickup_lon IS NOT NULL`,
        [settings.routeId,settings.enabled,settings.baseLkr,settings.kmLkr,settings.radiusKm,settings.routeChangesEnabled??null,surge,hasPoly,polyJson]);
      if (!result.rowCount) throw new ConflictException('Configure the service area center first.');
      if (settings.surgePercent !== undefined) {
        await this.db.pool.query(
          `INSERT INTO yamu.staff_access_events(actor_id, target_id, action, detail) VALUES($1, $1, 'zone_surge_updated', $2)`,
          [actor.id, `Route ${settings.routeId.slice(0,8)} surge set to ${(surge / 100).toFixed(2)}x (${surge}%)`],
        );
      }
    }
    return (await this.db.pool.query(
      `SELECT id,pickup,dropoff,map_enabled AS enabled,route_changes_enabled AS "routeChangesEnabled",base_lkr AS "baseLkr",km_lkr AS "kmLkr",radius_km AS "radiusKm",surge_percent AS "surgePercent",geofence_polygon AS "geofencePolygon"
       FROM yamu.service_routes WHERE enabled AND pickup_lat IS NOT NULL AND pickup_lon IS NOT NULL
       ORDER BY pickup,dropoff LIMIT 100`)).rows;
  }

  async riderWallet(actor: Actor) {
    this.requireRole(actor, 'rider');
    const bal = await this.db.pool.query<{ balanceMinor: number }>(
      `SELECT COALESCE(SUM(amount_minor), 0)::int AS "balanceMinor" FROM yamu.rider_wallet_entries WHERE rider_id = $1`,
      [actor.id],
    );
    const entries = await this.db.pool.query(
      `SELECT id, trip_id AS "tripId", kind, amount_minor AS "amountMinor", note, created_at AS "createdAt"
       FROM yamu.rider_wallet_entries WHERE rider_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [actor.id],
    );
    return { balanceMinor: bal.rows[0]?.balanceMinor ?? 0, currency: 'LKR', entries: entries.rows };
  }

  async creditRiderWallet(actor: Actor, riderId: string, input: { kind: 'topup' | 'refund' | 'adjustment'; amountMinor: number; note: string }) {
    this.requireRole(actor, 'dispatcher');
    const rider = await this.db.pool.query<{ id: string; displayName: string }>(
      `SELECT id, display_name AS "displayName" FROM yamu.accounts WHERE id = $1 AND 'rider' = ANY(roles)`,
      [riderId],
    );
    if (!rider.rows[0]) throw new NotFoundException('Rider account not found.');
    return this.db.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 29))', [riderId]);
      if (input.amountMinor < 0) {
        const cur = (await client.query<{ b: number }>('SELECT COALESCE(SUM(amount_minor), 0)::int AS b FROM yamu.rider_wallet_entries WHERE rider_id = $1', [riderId])).rows[0]?.b ?? 0;
        if (cur + input.amountMinor < 0) throw new ConflictException('Wallet balance cannot go below zero.');
      }
      await client.query(
        `INSERT INTO yamu.rider_wallet_entries (rider_id, kind, amount_minor, note, actor_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [riderId, input.kind, input.amountMinor, input.note, actor.id],
      );
      await client.query(
        `INSERT INTO yamu.staff_access_events (actor_id, target_id, action, detail) VALUES ($1, $2, 'rider_wallet_credit', $3)`,
        [actor.id, riderId, `${input.kind} LKR ${(input.amountMinor / 100).toFixed(2)}: ${input.note}`],
      );
      const bal = (await client.query<{ b: number }>('SELECT COALESCE(SUM(amount_minor), 0)::int AS b FROM yamu.rider_wallet_entries WHERE rider_id = $1', [riderId])).rows[0]?.b ?? 0;
      return { riderId, balanceMinor: bal, currency: 'LKR' };
    });
  }

  async routeLandmarks(actor: Actor, routeId: string) {
    this.requireRole(actor, 'rider');
    return (await this.db.pool.query(
      `SELECT id, route_id AS "routeId", name, category, latitude, longitude
       FROM yamu.pickup_landmarks WHERE route_id = $1 AND enabled ORDER BY name LIMIT 40`,
      [routeId],
    )).rows;
  }

  async adminLandmarks(actor: Actor, input?: {
    id?: string; enabled?: boolean;
    routeId?: string; name?: string; category?: string; latitude?: number; longitude?: number;
  }) {
    this.requireRole(actor, 'dispatcher');
    if (input?.id && input.enabled !== undefined) {
      await this.db.pool.query('UPDATE yamu.pickup_landmarks SET enabled = $2 WHERE id = $1', [input.id, input.enabled]);
    } else if (input?.routeId && input.name && input.latitude !== undefined && input.longitude !== undefined) {
      await this.db.pool.query(
        `INSERT INTO yamu.pickup_landmarks (route_id, name, category, latitude, longitude)
         VALUES ($1, $2, $3, $4, $5)`,
        [input.routeId, input.name, input.category ?? 'landmark', input.latitude, input.longitude],
      );
      await this.db.pool.query(
        `INSERT INTO yamu.staff_access_events (actor_id, target_id, action, detail) VALUES ($1, $1, 'landmark_created', $2)`,
        [actor.id, `Added pickup landmark "${input.name}" (${input.category ?? 'landmark'})`],
      );
    }
    return (await this.db.pool.query(
      `SELECT l.id, l.route_id AS "routeId", r.pickup AS "routeName", l.name, l.category, l.latitude, l.longitude, l.enabled
       FROM yamu.pickup_landmarks l JOIN yamu.service_routes r ON r.id = l.route_id
       ORDER BY r.pickup, l.name LIMIT 200`,
    )).rows;
  }

  async driverPayouts(actor: Actor) {
    this.requireRole(actor, 'dispatcher');
    const drivers = (await this.db.pool.query(
      `SELECT a.id AS "driverId", a.display_name AS "driverName",
          COALESCE(dc.plate, '') AS plate,
          (SELECT c.brand || ' •••• ' || c.last4 || CASE WHEN c.bank_name <> '' THEN ' · ' || c.bank_name ELSE '' END
           FROM yamu.saved_cards c WHERE c.account_id = a.id ORDER BY c.is_default DESC, c.created_at DESC LIMIT 1) AS "payoutCard",
          COALESCE(e.online_trips, 0)::int AS "onlineTrips",
          COALESCE(e.gross_minor, 0)::bigint::text AS "grossMinor",
          COALESCE(p.paid_minor, 0)::bigint::text AS "paidMinor",
          GREATEST(0, COALESCE(e.gross_minor, 0) - COALESCE(p.paid_minor, 0))::bigint::text AS "payableMinor"
       FROM yamu.accounts a
       LEFT JOIN yamu.driver_checks dc ON dc.driver_id = a.id
       LEFT JOIN LATERAL (
         SELECT count(*) AS online_trips,
           COALESCE(SUM(GREATEST(0, COALESCE(rev.fare_minor, q.fare_minor) + t.waiting_minor - q.discount_minor) + COALESCE(t.tip_minor, 0)), 0) AS gross_minor
         FROM yamu.trips t
         JOIN yamu.quotes q ON q.id = t.quote_id
         LEFT JOIN yamu.route_revisions rev ON rev.id = t.route_revision_id
         LEFT JOIN yamu.trip_payments tp ON tp.trip_id = t.id
         WHERE t.driver_id = a.id AND t.status = 'completed'
           AND (t.payment_method = 'wallet' OR tp.status = 'paid')
       ) e ON true
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(amount_minor), 0) AS paid_minor FROM yamu.driver_payouts WHERE driver_id = a.id
       ) p ON true
       WHERE 'driver' = ANY(a.roles) AND (COALESCE(e.gross_minor, 0) > 0 OR COALESCE(p.paid_minor, 0) > 0)
       ORDER BY GREATEST(0, COALESCE(e.gross_minor, 0) - COALESCE(p.paid_minor, 0)) DESC, a.display_name,a.id`,
    )).rows;
    const history = (await this.db.pool.query(
      `SELECT dp.id, dp.driver_id AS "driverId", a.display_name AS "driverName",
          dp.is_offset AS "offset",dp.amount_minor AS "amountMinor", dp.reference, dp.paid_at AS "paidAt",
          COALESCE(act.display_name, 'Staff') AS "actorName"
       FROM yamu.driver_payouts dp
       JOIN yamu.accounts a ON a.id = dp.driver_id
       LEFT JOIN yamu.accounts act ON act.id = dp.actor_id
       ORDER BY dp.paid_at DESC LIMIT 50`,
    )).rows;
    return { drivers, history };
  }

  async recordDriverPayout(actor: Actor, input: { driverId: string; amountMinor: number; reference: string; operationId?:string }) {
    this.requireRole(actor,'dispatcher');
    return this.db.transaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,23))',[input.driverId]);
      const prior=(await client.query(
        `SELECT id,driver_id AS "driverId",amount_minor AS "amountMinor",reference,paid_at AS "paidAt"
         FROM yamu.driver_payouts WHERE operation_id=$1 OR (driver_id=$2 AND lower(reference)=lower($3))`,
        [input.operationId??null,input.driverId,input.reference])).rows;
      if(prior.length){
        const item=prior[0];
        if(prior.length!==1||item.driverId!==input.driverId||item.amountMinor!==input.amountMinor||item.reference!==input.reference)
          throw new ConflictException('Payout reference already used.');
        return item;
      }
      const driver=(await client.query(balances+' AND a.id=$1',[input.driverId])).rows[0];
      if(!driver)throw new NotFoundException('Driver account not found.');
      if(input.amountMinor>driver.onlinePayableMinor)throw new ConflictException('Payout exceeds current payable earnings. Refresh balances.');
      const inserted=await client.query(
        `INSERT INTO yamu.driver_payouts(driver_id,amount_minor,reference,actor_id,operation_id)
         VALUES($1,$2,$3,$4,coalesce($5::uuid,gen_random_uuid()))
         RETURNING id,driver_id AS "driverId",amount_minor AS "amountMinor",reference,paid_at AS "paidAt"`,
        [input.driverId,input.amountMinor,input.reference,actor.id,input.operationId??null]);
      await client.query(
        `INSERT INTO yamu.staff_access_events(actor_id,target_id,action,detail) VALUES($1,$2,'driver_payout_recorded',$3)`,
        [actor.id,input.driverId,`Recorded payout LKR ${(input.amountMinor/100).toFixed(2)} (${input.reference})`]);
      return inserted.rows[0];
    });
  }

  async searchAddress(actor:Actor,address:string,routeId?:string) {
    this.requireRole(actor,'rider');
    await countRequest(this.db,actor.id,'maps');
    const semantic = analyzeSemanticQuery(address);
    const area = routeId
      ? (await this.db.pool.query<{latitude:number;longitude:number;radiusKm:number}>(`SELECT pickup_lat AS latitude,pickup_lon AS longitude,radius_km AS "radiusKm" FROM yamu.service_routes WHERE id=$1 AND enabled AND map_enabled`,[routeId])).rows[0]
      : undefined;
    if (routeId && !area) throw new ConflictException('This service area is unavailable.');

    const candidates: SearchCandidate[] = [];
    // 1. Local semantic candidates: curated landmarks + recent named places in this area
    if (routeId) {
      const [lmRows, recentRows] = await Promise.all([
        this.db.pool.query<{ name: string; category: string; latitude: number; longitude: number }>(
          `SELECT name, category, latitude, longitude FROM yamu.pickup_landmarks WHERE route_id = $1 AND enabled = true LIMIT 50`,
          [routeId],
        ),
        this.db.pool.query<{ label: string; latitude: number; longitude: number }>(
          `SELECT COALESCE(label,address_label) AS label,latitude,longitude
           FROM yamu.rider_places WHERE route_id=$1 AND rider_id=$2
             AND (expires_at IS NULL OR expires_at>now()) AND COALESCE(label,address_label) IS NOT NULL
             AND EXISTS(SELECT 1 FROM yamu.place_policy WHERE singleton AND enabled)
           ORDER BY used_at DESC LIMIT 30`,
          [routeId,actor.id],
        ),
      ]);
      for (const lm of lmRows.rows) {
        candidates.push({ label: lm.name, category: lm.category, latitude: lm.latitude, longitude: lm.longitude });
      }
      for (const rp of recentRows.rows) {
        candidates.push({ label: rp.label, category: 'recent', latitude: rp.latitude, longitude: rp.longitude });
      }
    }

    // A precise personal or landmark match needs no geocoding quota.
    const exact=candidates.filter(c=>c.label.trim().toLowerCase()===address.trim().toLowerCase());
    if(exact.length)return rankSemanticResults(address,exact,area,area?.radiusKm);
    let unavailable=false;
    const remote = await addressSearch(this.db, semantic.expandedQuery, area).catch(error=>{
      if(!candidates.length)throw error;
      unavailable=true;
      return [];
    });
    for (const r of remote) {
      candidates.push({ ...r, ...(semantic.intentCategory ? { category: semantic.intentCategory } : {}) });
    }
    if (!unavailable && semantic.expandedQuery !== semantic.cleanQuery && remote.length < 3) {
      const rawRemote = await addressSearch(this.db, semantic.cleanQuery, area).catch(() => []);
      for (const r of rawRemote) candidates.push(r);
    }

    return rankSemanticResults(address, candidates, area, area?.radiusKm);
  }

  async googleUsage(actor:Actor) {
    this.requireRole(actor,'dispatcher');
    return mapsUsage(this.db);
  }

  async lookupPin(actor:Actor,routeId:string,point:Point){
    this.requireRole(actor,'rider');
    await countRequest(this.db,actor.id,'maps');
    const area=(await this.db.pool.query<{latitude:number;longitude:number;radiusKm:number}>(`SELECT pickup_lat AS latitude,pickup_lon AS longitude,radius_km AS "radiusKm" FROM yamu.service_routes WHERE id=$1 AND enabled AND map_enabled`,[routeId])).rows[0];
    if(!area||distance(area,point)>area.radiusKm*1000)throw new ConflictException('Choose a pin inside the service area.');
    return reverseGeocode(this.db,point);
  }

  async mapPreview(actor:Actor,input:Pins&{routeId:string}){
    this.requireRole(actor,'rider');
    await countRequest(this.db,actor.id,'maps');
    const area=(await this.db.pool.query(`SELECT pickup_lat AS latitude,pickup_lon AS longitude,
      base_lkr AS "baseLkr",km_lkr AS "kmLkr",radius_km AS "radiusKm" FROM yamu.service_routes
      WHERE id=$1 AND enabled AND map_enabled`,[input.routeId])).rows[0];
    if(!area)throw new ConflictException('Map bookings are unavailable for this area.');
    price(area,input,area);
    const road=await roadDistance(this.db,input);
    if(!road?.encodedPolyline)throw new ConflictException('Road route unavailable.');
    return road;
  }

  async mapQuote(actor: Actor, input: Pins & { routeId: string; packageId?:string; pickupLabel?:string; dropoffLabel?:string;categoryCode?:string;compare?:boolean }) {
    const code=input.compare||input.packageId ? null : input.categoryCode??'standard';
    this.requireRole(actor, 'rider');
    await countRequest(this.db,actor.id,'fares');
    const initial = (await this.db.pool.query(
      `SELECT pickup_lat AS latitude,pickup_lon AS longitude,base_lkr AS "baseLkr",
          km_lkr AS "kmLkr",radius_km AS "radiusKm" FROM yamu.service_routes
          WHERE id=$1 AND enabled AND map_enabled`,[input.routeId])).rows[0];
    if (!initial) throw new ConflictException('Map bookings are unavailable for this area.');
    price(initial,input,initial);
    if(!(await this.db.pool.query('SELECT 1 FROM yamu.vehicle_categories WHERE ($1::text IS NULL OR code=$1) AND enabled',[code])).rowCount)throw new ConflictException('Select an available vehicle category.');
    const road = await roadDistance(this.db,input);
    return this.db.transaction(async client => {
      const routes = await client.query(
        `SELECT pickup_lat AS latitude,pickup_lon AS longitude,base_lkr AS "baseLkr",
          km_lkr AS "kmLkr",radius_km AS "radiusKm",surge_percent AS "surgePercent" FROM yamu.service_routes
          WHERE id=$1 AND enabled AND map_enabled FOR SHARE`, [input.routeId]);
      const area = routes.rows[0];
      if (!area) throw new ConflictException('Map bookings are unavailable for this area.');
      const pkg=input.packageId && (await client.query(
        `SELECT id,name,kind,hours,included_km AS "includedKm",extra_km_minor AS "extraKmMinor",
                base_fare_minor AS "baseFareMinor",category_code AS "categoryCode"
         FROM yamu.ride_packages WHERE id=$1 AND enabled FOR SHARE`,[input.packageId])).rows[0];
      if(input.packageId && (!pkg || (input.categoryCode && pkg.categoryCode!==input.categoryCode)))
        throw new ConflictException('Package unavailable. Choose another package.');
      const categories=(await client.query(
        `SELECT code,name,multiplier,
          first_km_included::float8 AS "firstKmIncluded",
          first_km_minor AS "firstKmMinor",
          extra_km_minor AS "extraKmMinor",
          per_min_minor AS "perMinMinor",
          min_fare_minor AS "minFareMinor"
         FROM yamu.vehicle_categories
         WHERE ($1::text IS NULL OR code=$1) AND enabled
         ORDER BY sort_order,multiplier,code FOR SHARE`,
        [pkg?.categoryCode??code],
      )).rows;
      if(!categories.length)throw new ConflictException('Select an available vehicle category.');
      const peakRow = (await client.query<{ peak: number | null }>(
        `SELECT MAX(surge_percent) AS peak FROM yamu.peak_surge_rules
         WHERE enabled AND (route_id IS NULL OR route_id = $1)
           AND EXTRACT(DOW FROM (clock_timestamp() AT TIME ZONE 'Asia/Colombo'))::smallint = ANY(days_of_week)
           AND (
             (start_minute <= end_minute AND (EXTRACT(HOUR FROM (clock_timestamp() AT TIME ZONE 'Asia/Colombo')) * 60 + EXTRACT(MINUTE FROM (clock_timestamp() AT TIME ZONE 'Asia/Colombo'))) BETWEEN start_minute AND end_minute)
             OR (start_minute > end_minute AND ((EXTRACT(HOUR FROM (clock_timestamp() AT TIME ZONE 'Asia/Colombo')) * 60 + EXTRACT(MINUTE FROM (clock_timestamp() AT TIME ZONE 'Asia/Colombo'))) >= start_minute OR (EXTRACT(HOUR FROM (clock_timestamp() AT TIME ZONE 'Asia/Colombo')) * 60 + EXTRACT(MINUTE FROM (clock_timestamp() AT TIME ZONE 'Asia/Colombo'))) <= end_minute))
           )`,
        [input.routeId],
      ).catch(() => ({ rows: [{ peak: null }] }))).rows[0];
      const surge = Math.max(area.surgePercent ?? 100, peakRow?.peak ?? 100) / 100;
      const quotes=[];
      for(const category of categories){
        const hasCustomTier = Number(category.firstKmMinor ?? 0) > 0 || Number(category.extraKmMinor ?? 0) > 0;
        const tariff={...area,baseLkr:area.baseLkr*category.multiplier/100*surge,kmLkr:area.kmLkr*category.multiplier/100*surge};
        const baseline=price(area,input,tariff);

        let baseMinor = baseline.baseMinor;
        let perKmMinor = baseline.perKmMinor;
        let tierMeta: Record<string, unknown> = {};
        if (hasCustomTier) {

          const firstKmIncluded = Number(category.firstKmIncluded ?? 1);
          const firstKmMinor = Number(category.firstKmMinor ?? 0);
          const extraKmMinor = Number(category.extraKmMinor ?? 0);
          const perMinMinor = Number(category.perMinMinor ?? 0);
          const minFareMinor = Number(category.minFareMinor ?? 0);
          baseMinor = Math.round(firstKmMinor * surge);
          perKmMinor = Math.round(extraKmMinor * surge);
          tierMeta = { firstKmIncluded, firstKmMinor, extraKmMinor, perMinMinor, minFareMinor, pricingMode: 'tiered', surge };
        }
        const rates=pkg
          ? {baseMinor:pkg.baseFareMinor,perKmMinor:pkg.extraKmMinor,ridePackage:pkg,pricingMode:'package'}
          : {baseMinor,perKmMinor,...tierMeta};
        const breakdown = {...baseline,...road,...rates,distanceSource:'road',fareMinor:roadFare(rates,road)};
        const label = (point: Point) => point.latitude.toFixed(5) + ', ' + point.longitude.toFixed(5);
        const details = { pickup:input.pickup, dropoff:input.dropoff, stops:input.stops??[], ...breakdown };
        const result = await client.query(
          `INSERT INTO yamu.quotes (rider_id,route_id,pickup,dropoff,fare_minor,map_details,category_code,category_name)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,pickup,dropoff,category_code AS "categoryCode",category_name AS "categoryName",${scheduleWindow},expires_at AS "expiresAt"`,
          [actor.id,input.routeId,input.pickupLabel??label(input.pickup),input.dropoffLabel??label(input.dropoff),breakdown.fareMinor,details,category.code,pkg?category.name+' · '+pkg.name:category.name]);
        quotes.push({ ...result.rows[0], stops:input.stops??[], ...breakdown, currency:'LKR' });
      }
      return input.compare ? quotes : quotes[0];
    });
  }

  async quote(actor: Actor, routeId: string, categoryCode:string|null="standard") {
    this.requireRole(actor, 'rider');
    await countRequest(this.db,actor.id,'fares');
    const result = await this.db.pool.query(
      `INSERT INTO yamu.quotes (rider_id,route_id,pickup,dropoff,fare_minor,category_code,category_name)
       SELECT $1,r.id,r.pickup,r.dropoff,round(r.fare_minor*c.multiplier/100.0)::int,c.code,c.name FROM yamu.service_routes r CROSS JOIN yamu.vehicle_categories c WHERE r.id=$2 AND r.enabled AND ($3::text IS NULL OR c.code=$3) AND c.enabled
       RETURNING id,pickup,dropoff,category_code AS "categoryCode",category_name AS "categoryName",${scheduleWindow},fare_minor AS "fareMinor",expires_at AS "expiresAt"`, [actor.id, routeId,categoryCode],
    );
    if (!result.rows[0]) throw new NotFoundException('This route is unavailable.');
    const quotes=result.rows.map(row=>({...row,currency:'LKR'}));
    return categoryCode===null ? quotes : quotes[0];
  }

  // Materialize timeouts during ordinary polling and before rebooking, even after a disconnect.
  private async expireSearches(riderId?: string, tripId?: string) {
    await this.db.pool.query(`
      WITH expired AS (
        UPDATE yamu.trips SET status='cancelled', cancellation_reason='No driver available',
          version=version+1, updated_at=clock_timestamp()
        WHERE status='requested' AND updated_at <= now() - interval '5 minutes'
          AND ($1::uuid IS NULL OR rider_id=$1) AND ($2::uuid IS NULL OR id=$2)
        RETURNING id,version,rider_id,payment_method
      ), refunds AS (
        INSERT INTO yamu.rider_wallet_entries(rider_id,trip_id,kind,amount_minor,note,actor_id)
        SELECT e.rider_id,e.id,'refund',-sum(w.amount_minor),'No driver available',e.rider_id
        FROM expired e JOIN yamu.rider_wallet_entries w ON w.trip_id=e.id AND w.rider_id=e.rider_id
        WHERE e.payment_method='wallet' AND w.kind IN ('ride_debit','refund')
        GROUP BY e.rider_id,e.id HAVING sum(w.amount_minor)<0
      )
      INSERT INTO yamu.trip_events(trip_id,version,actor_id,status)
        SELECT id,version,NULL,'cancelled' FROM expired`, [riderId,tripId]);
  }

  async book(actor: Actor, quoteId: string, guestName?: string, additionalRide=false,acceptedDiscount?:number,paymentMethod:'cash'|'lankaqr'|'card'|'wallet'='cash') {
    this.requireRole(actor, 'rider');
    if (paymentMethod === 'card' && !stripeCardEnabled()) {
      throw new ConflictException('Stripe card payments are not configured yet. Use Cash for now.');
    }
    if (paymentMethod === 'lankaqr' && !lankaQrEnabled()) {
      throw new ConflictException('LankaQR is currently unavailable. Choose another payment method.');
    }
    await this.expireSearches(actor.id);
    try {
      return await this.db.transaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,25))',[actor.id]);
        const quote = await client.query(
          'SELECT id,route_id,dropoff,fare_minor,map_details,promotion_code,discount_minor FROM yamu.quotes WHERE id = $1 AND rider_id = $2 FOR UPDATE', [quoteId, actor.id],
        );
        if (!quote.rows[0]) throw new NotFoundException('Quote not found.');
        if ((await client.query('SELECT 1 FROM yamu.scheduled_rides WHERE quote_id=$1',[quoteId])).rowCount)
          throw new ConflictException('This fare was reserved. Request a new fare.');
        const existing = await client.query<{ id: string }>('SELECT id FROM yamu.trips WHERE quote_id = $1', [quoteId]);
        if (existing.rows[0]) {
          const booked = await this.get(existing.rows[0].id, client);
          if ((booked.payment_method ?? 'cash') !== paymentMethod ||
              (acceptedDiscount ?? 0) !== Number(quote.rows[0].discount_minor)) {
            throw new ConflictException('This fare has already been booked with different details. Check your rides.');
          }
          return this.snapshot(booked, actor);
        }

        const pkg=quote.rows[0].map_details?.ridePackage;
        if(pkg && !(await client.query('SELECT 1 FROM yamu.ride_packages WHERE id=$1 AND category_code=$2 AND enabled FOR SHARE',[pkg.id,pkg.categoryCode])).rowCount)
          throw new ConflictException('Package unavailable. Choose another package.');
        const slots=await client.query<{rider_slot:number}>(`SELECT rider_slot FROM yamu.trips WHERE rider_id=$1 AND status IN ('requested','assigned','arrived','in_progress')`,[actor.id]);
        const limit=(await client.query('SELECT max_rides FROM yamu.concurrent_policy FOR SHARE')).rows[0].max_rides;
        if(slots.rows.length>=limit)throw new ConflictException('Active booking limit reached.');
        if(slots.rowCount&&!additionalRide)throw new ConflictException('You already have an active ride.');
        if(slots.rowCount&&!guestName)throw new ConflictException('Enter the additional passenger name.');
        const slot=[1,2,3].find(number=>!slots.rows.some(row=>row.rider_slot===number));
        if(!slot)throw new ConflictException('You can have up to three active rides.');
        const promo=quote.rows[0].promotion_code;
        if((acceptedDiscount??0)!==quote.rows[0].discount_minor)throw new ConflictException('Review the current discount before booking.');
        if(promo&&await discount(client,quoteId,actor.id,promo)!==quote.rows[0].discount_minor)throw new ConflictException('Promotion changed. Request a new quote.');
        const netFareMinor = Math.max(0, Number(quote.rows[0].fare_minor) - Number(quote.rows[0].discount_minor));
        if (paymentMethod === 'wallet') {
          await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 29))', [actor.id]);
          const bal = (await client.query<{ b: number }>('SELECT COALESCE(SUM(amount_minor), 0)::int AS b FROM yamu.rider_wallet_entries WHERE rider_id = $1', [actor.id])).rows[0]?.b ?? 0;
          if (bal < netFareMinor) {
            throw new ConflictException(`Insufficient Yamu Wallet balance (LKR ${(bal / 100).toFixed(2)} available, LKR ${(netFareMinor / 100).toFixed(2)} required).`);
          }
        }
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO yamu.trips (quote_id,rider_id,guest_name,rider_slot,payment_method)
           SELECT q.id,q.rider_id,$2,$3,$4 FROM yamu.quotes q JOIN yamu.service_routes r ON r.id = q.route_id
           JOIN yamu.vehicle_categories vc ON vc.code=q.category_code AND vc.enabled
           WHERE q.id = $1 AND q.expires_at > clock_timestamp() AND r.enabled AND (q.map_details IS NULL OR r.map_enabled) RETURNING id`, [quoteId, guestName ?? null,slot,paymentMethod],
        );
        if (!inserted.rows[0]) throw new ConflictException('Request a new quote before booking.');
        const id = inserted.rows[0].id;
        if (paymentMethod === 'wallet' && netFareMinor > 0) {
          await client.query(
            `INSERT INTO yamu.rider_wallet_entries (rider_id, trip_id, kind, amount_minor, note, actor_id)
             VALUES ($1, $2, 'ride_debit', $3, $4, $1)`,
            [actor.id, id, -netFareMinor, `Ride to ${quote.rows[0].dropoff}`.slice(0, 200)],
          );
        }
        if(promo)await client.query('INSERT INTO yamu.promotion_redemptions(trip_id,code,rider_id,discount_minor) VALUES($1,$2,$3,$4)',[id,promo,actor.id,quote.rows[0].discount_minor]);
        await this.recordEvent(client, id, 1, actor.id, 'requested');
        const source = quote.rows[0];
        if (source.map_details) await remember(client,actor.id,source.route_id,source.map_details.dropoff,source.dropoff);
        await this.autoOffer(client, id);
        return this.snapshot(await this.get(id, client), actor);
      });
    } catch (error) {
      return this.rethrowConflict(error);
    }
  }

  async previewRoute(actor:Actor,id:string,input:{dropoff:Point;stops:Point[];version:number}) {
    const result=await this.db.pool.query<Trip>(tripSelect+' WHERE t.id=$1 AND t.rider_id=$2',[id,actor.id]);
    const trip=result.rows[0];
    if(!trip || actor.role!=='rider')throw new NotFoundException('Ride not found.');
    await countRequest(this.db,actor.id,'maps');
    if(trip.discount_minor)throw new ConflictException('Route changes are unavailable on discounted rides.');
    if(!trip.map_details || !['assigned','arrived','in_progress'].includes(trip.status) || trip.version!==input.version)
      throw new ConflictException('Refresh the active map ride before changing the route.');
    const details=trip.map_details;
    const visited=(details.stops??[]).slice(0,trip.completed_stops);
    if(input.stops.length<visited.length || visited.some((p,i)=>p.latitude!==input.stops[i].latitude || p.longitude!==input.stops[i].longitude))
      throw new ConflictException('Keep completed stops in their original order.');
    const area=(await this.db.pool.query(`SELECT r.pickup_lat AS latitude,r.pickup_lon AS longitude,r.radius_km AS "radiusKm"
      FROM yamu.trips t JOIN yamu.quotes q ON q.id=t.quote_id JOIN yamu.service_routes r ON r.id=q.route_id
      WHERE t.id=$1 AND r.enabled AND r.map_enabled AND r.route_changes_enabled`,[id])).rows[0];
    if(!area)throw new ConflictException('Route changes are unavailable for this area.');
    const pins={pickup:details.pickup,dropoff:input.dropoff,stops:input.stops};
    price(area,pins,{...area,baseLkr:details.baseMinor/100,kmLkr:details.perKmMinor/100});
    const road=await roadDistance(this.db,pins);
    const sameDestination=input.dropoff.latitude===details.dropoff.latitude&&input.dropoff.longitude===details.dropoff.longitude;
    const name=sameDestination?trip.dropoff:(await reverseGeocode(this.db,input.dropoff).catch(()=>null))?.label;
    const dropoff=name||input.dropoff.latitude.toFixed(5)+', '+input.dropoff.longitude.toFixed(5);
    const fareMinor=roadFare(details,road);
    const revised={...details,...pins,...road,distanceSource:'road',fareMinor};
    const saved=await this.db.pool.query(`INSERT INTO yamu.route_revisions(trip_id,actor_id,base_version,details,fare_minor,dropoff)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING id,expires_at AS "expiresAt"`,
      [id,actor.id,trip.version,revised,fareMinor,dropoff]);
    return {...saved.rows[0],dropoff,encodedPolyline:road.encodedPolyline,fareMinor:fareMinor+trip.waiting_minor,previousFareMinor:trip.fare_minor,meters:road.meters,durationSeconds:road.durationSeconds};
  }

  async confirmRoute(actor:Actor,id:string,revision:string) {
    return this.db.transaction(async client=>{
      const trip=await this.get(id,client,true);
      if(actor.role!=='rider'||trip.rider_id!==actor.id)throw new NotFoundException('Ride not found.');
      if(trip.route_revision_id===revision)return this.snapshot(trip,actor);
      if(!['assigned','arrived','in_progress'].includes(trip.status))throw new ConflictException('Ride is closed.');
      const enabled=await client.query(`SELECT 1 FROM yamu.trips t JOIN yamu.quotes q ON q.id=t.quote_id
        JOIN yamu.service_routes r ON r.id=q.route_id WHERE t.id=$1 AND r.enabled AND r.map_enabled AND r.route_changes_enabled FOR SHARE OF r`,[id]);
      if(!enabled.rowCount)throw new ConflictException('Route changes are paused.');
      const saved=await client.query(`UPDATE yamu.route_revisions SET applied_at=clock_timestamp()
        WHERE id=$1 AND trip_id=$2 AND actor_id=$3 AND base_version=$4 AND applied_at IS NULL AND expires_at>now()
        RETURNING id`,[revision,id,actor.id,trip.version]);
      if(!saved.rowCount)throw new ConflictException('Route estimate expired or ride changed. Request another estimate.');
      await client.query('UPDATE yamu.trips SET route_revision_id=$2,version=version+1,updated_at=clock_timestamp() WHERE id=$1',[id,revision]);
      const revised=(await client.query(`SELECT q.route_id,v.details,v.dropoff FROM yamu.trips t JOIN yamu.quotes q ON q.id=t.quote_id
        JOIN yamu.route_revisions v ON v.id=t.route_revision_id WHERE t.id=$1`,[id])).rows[0];
      const updated=await this.get(id,client);
      await this.reconcileWallet(client,updated,updated.fare_minor-updated.discount_minor,actor);
      await remember(client,actor.id,revised.route_id,revised.details.dropoff,revised.dropoff);
      await this.recordEvent(client,id,trip.version+1,actor.id,trip.status);
      await client.query('DELETE FROM yamu.trip_eta WHERE trip_id=$1',[id]);
      return this.snapshot(await this.get(id,client),actor);
    });
  }

  async completeStop(actor:Actor,id:string,version:number) {
    return this.db.transaction(async client=>{
      const trip=await this.get(id,client,true);
      if(actor.role!=='driver'||trip.driver_id!==actor.id)throw new NotFoundException('Ride not found.');
      if(trip.status!=='in_progress'||trip.version!==version||trip.completed_stops>=(trip.map_details?.stops?.length??0))
        throw new ConflictException('Refresh the ride before marking a stop.');
      await client.query('UPDATE yamu.trips SET completed_stops=completed_stops+1,version=version+1,updated_at=clock_timestamp() WHERE id=$1',[id]);
      await this.recordEvent(client,id,trip.version+1,actor.id,trip.status);
      await client.query('DELETE FROM yamu.trip_eta WHERE trip_id=$1',[id]);
      return this.snapshot(await this.get(id,client),actor);
    });
  }

  async switchPaymentMethod(actor: Actor, id: string, paymentMethod: 'cash' | 'card' | 'lankaqr') {
    this.requireRole(actor, 'rider');
    if (paymentMethod === 'card' && !stripeCardEnabled()) {
      throw new ConflictException('Card payments are not configured yet. Use Cash for now.');
    }
    if (paymentMethod === 'lankaqr' && !lankaQrEnabled()) {
      throw new ConflictException('LankaQR is not active yet. Use Cash or Card.');
    }
    return this.db.transaction(async client => {
      const trip = await this.get(id, client, true);
      if (trip.rider_id !== actor.id) throw new NotFoundException('Ride not found.');
      if (!['requested', 'assigned', 'arrived', 'in_progress'].includes(trip.status)) {
        throw new ConflictException('Payment method can only be changed while a ride is active.');
      }
      if (trip.payment_status === 'paid' || trip.payment_method === 'wallet') {
        throw new ConflictException('This ride is already paid.');
      }
      if (paymentMethod === 'card') {
        const hasCard = await client.query(
          'SELECT 1 FROM yamu.saved_cards WHERE account_id = $1 LIMIT 1',
          [actor.id],
        );
        if (!hasCard.rowCount) {
          throw new ConflictException('Add a payment card first before switching to Card.');
        }
      }
      if (trip.payment_method === paymentMethod) return this.snapshot(trip, actor);
      await client.query(
        `UPDATE yamu.trip_payments SET status = 'failed', updated_at = clock_timestamp()
         WHERE trip_id = $1 AND status = 'pending'`,
        [id],
      );
      await client.query(
        `UPDATE yamu.trips SET payment_method = $2, version = version + 1, updated_at = clock_timestamp()
         WHERE id = $1`,
        [id, paymentMethod],
      );
      await this.recordEvent(client, id, trip.version + 1, actor.id, trip.status);
      return this.snapshot(await this.get(id, client), actor);
    });
  }

  async packages() {
    return (await this.db.pool.query(
      `SELECT id, code, name, kind, hours, included_km AS "includedKm", extra_km_minor AS "extraKmMinor",
              base_fare_minor AS "baseFareMinor", category_code AS "categoryCode", description, enabled
       FROM yamu.ride_packages WHERE enabled AND EXISTS (SELECT 1 FROM yamu.vehicle_categories WHERE code=ride_packages.category_code AND enabled) ORDER BY base_fare_minor ASC`,
    )).rows;
  }

  async adminPackages(actor: Actor, input?: {
    id?: string; code?: string; name?: string; kind?: 'hourly' | 'outstation' | 'airport';
    hours?: number; includedKm?: number; extraKmMinor?: number; baseFareMinor?: number;
    categoryCode?: string; description?: string; enabled?: boolean;
  }) {
    this.requireRole(actor, 'dispatcher');
    if(input?.name && !(await this.db.pool.query('SELECT 1 FROM yamu.vehicle_categories WHERE code=$1',[input.categoryCode??'standard'])).rowCount)
      throw new ConflictException('Select an available vehicle category.');
    if (input?.id && input.enabled !== undefined && !input.name) {
      await this.db.pool.query('UPDATE yamu.ride_packages SET enabled = $2 WHERE id = $1', [input.id, input.enabled]);
    } else if (input?.code && input.name && input.kind && input.hours && input.includedKm && input.baseFareMinor) {
      await this.db.pool.query(
        `INSERT INTO yamu.ride_packages (code, name, kind, hours, included_km, extra_km_minor, base_fare_minor, category_code, description, enabled)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (code) DO UPDATE SET
           name = EXCLUDED.name, kind = EXCLUDED.kind, hours = EXCLUDED.hours, included_km = EXCLUDED.included_km,
           extra_km_minor = EXCLUDED.extra_km_minor, base_fare_minor = EXCLUDED.base_fare_minor,
           category_code = EXCLUDED.category_code, description = EXCLUDED.description, enabled = EXCLUDED.enabled`,
        [input.code.toUpperCase(), input.name, input.kind, input.hours, input.includedKm, input.extraKmMinor ?? 15000, input.baseFareMinor, input.categoryCode ?? 'standard', input.description ?? '', input.enabled ?? true],
      );
    }
    return (await this.db.pool.query(
      `SELECT id, code, name, kind, hours, included_km AS "includedKm", extra_km_minor AS "extraKmMinor",
              base_fare_minor AS "baseFareMinor", category_code AS "categoryCode", description, enabled
       FROM yamu.ride_packages ORDER BY base_fare_minor ASC`,
    )).rows;
  }

  maskedCall(actor:Actor,id:string){return rideCall(this.db,actor,id);}

  async trafficEta(actor:Actor,id:string) {
    const result=await this.db.pool.query<Trip>(tripSelect+' WHERE t.id=$1 AND (t.rider_id=$2 OR t.driver_id=$2)',[id,actor.id]);
    const trip=result.rows[0];
    if(!trip)throw new NotFoundException('Ride not found.');
    if(!trip.position || !trip.map_details || !['assigned','in_progress'].includes(trip.status))return {eta:null};
    const phase=trip.status;
    // One attempt per ride and phase every three minutes across both mobile clients.
    const claim=await this.db.pool.query(`INSERT INTO yamu.trip_eta(trip_id,phase,route_version) VALUES($1,$2,$3)
      ON CONFLICT(trip_id) DO UPDATE SET phase=EXCLUDED.phase,route_version=EXCLUDED.route_version,attempted_at=clock_timestamp(),
        seconds=CASE WHEN yamu.trip_eta.phase=EXCLUDED.phase AND yamu.trip_eta.route_version=EXCLUDED.route_version THEN yamu.trip_eta.seconds END,
        calculated_at=CASE WHEN yamu.trip_eta.phase=EXCLUDED.phase AND yamu.trip_eta.route_version=EXCLUDED.route_version THEN yamu.trip_eta.calculated_at END
      WHERE yamu.trip_eta.phase<>EXCLUDED.phase OR yamu.trip_eta.route_version<>EXCLUDED.route_version OR yamu.trip_eta.attempted_at<now()-interval '3 minutes'
      RETURNING attempted_at::text AS attempted_at`,[id,phase,trip.version]);
    if(claim.rowCount){
      try {
        const seconds=await trafficDuration(this.db,{pickup:trip.position,dropoff:phase==='assigned'?trip.map_details.pickup:trip.map_details.dropoff,stops:phase==='in_progress'?trip.map_details.stops?.slice(trip.completed_stops):[]});
        if(seconds!==undefined)await this.db.pool.query(`UPDATE yamu.trip_eta SET seconds=$3,calculated_at=clock_timestamp()
          WHERE trip_id=$1 AND attempted_at=$2 AND phase=$4`,[id,claim.rows[0].attempted_at,seconds,phase]);
      } catch { /* ETA availability must never block the ride. */ }
    }
    const cached=await this.db.pool.query(`SELECT seconds,calculated_at AS "calculatedAt",phase
      FROM yamu.trip_eta WHERE trip_id=$1 AND phase=$2 AND route_version=$3 AND calculated_at>now()-interval '5 minutes'`,[id,phase,trip.version]);
    return {eta:cached.rows[0]??null};
  }

  async readTrip(actor: Actor, id: string) {
    if (actor.role === 'rider') await this.expireSearches(actor.id, id);
    if (actor.role === 'dispatcher') await this.expireSearches(undefined, id);
    return this.db.transaction(async client => {
      const trip = await this.get(id, client);
      if (actor.role !== 'dispatcher' && actor.id !== (actor.role === 'driver' ? trip.driver_id : trip.rider_id)) {
        throw new NotFoundException('Ride not found.');
      }
      let driverPriority: ActiveRideDriverPriority | undefined;
      if (trip.driver_id && ['assigned', 'arrived', 'in_progress'].includes(trip.status) && (actor.id === trip.rider_id || actor.role === 'dispatcher')) {
        const computed = (await computeDriverPriority(client, [trip.driver_id])).get(trip.driver_id);
        if (computed) driverPriority = toActiveRideDriverPriority(computed);
      }
      return this.snapshot(trip, actor, driverPriority);
    });
  }

  async activeTrip(actor: Actor) {
    if (actor.role === 'rider') await this.expireSearches(actor.id);
    if (actor.role === 'dispatcher') throw new ForbiddenException();
    const result = await this.db.pool.query<Trip>(tripSelect +
      ` WHERE t.status IN ('requested','assigned','arrived','in_progress')
        AND ${actor.role==='driver'?'t.driver_id':'t.rider_id'} = $1 ORDER BY t.rider_slot,t.id LIMIT 3`, [actor.id]);
    const assignedDriverIds = actor.role === 'rider'
      ? result.rows
          .filter(t => t.driver_id && ['assigned', 'arrived', 'in_progress'].includes(t.status))
          .map(t => t.driver_id!)
      : [];
    const priorityMap = assignedDriverIds.length
      ? await computeDriverPriority(this.db, assignedDriverIds)
      : new Map();
    const trips = result.rows.map(trip => {
      const computed = trip.driver_id ? priorityMap.get(trip.driver_id) : undefined;
      const snapshot=this.snapshot(trip, actor, computed ? toActiveRideDriverPriority(computed) : undefined);
      return actor.role==='rider' ? {...snapshot,quoteId:trip.quote_id} : snapshot;
    });
    const maxRides=actor.role==='rider'?(await this.db.pool.query('SELECT max_rides FROM yamu.concurrent_policy')).rows[0].max_rides:1;
    return { trip: trips[0]??null, ...(actor.role==='rider'?{trips,maxRides}: {}) };
  }

  async receipts(actor: Actor) {
    const owner = actor.role === 'rider' ? 't.rider_id' : 't.driver_id';
    if (actor.role === 'dispatcher') throw new ForbiddenException('Use the dispatch queue.');
    const result = await this.db.pool.query<Trip>(tripSelect +
      ` WHERE ${owner} = $1 AND t.status = 'completed' AND c.recorded_at IS NOT NULL
        ORDER BY c.recorded_at DESC, t.id DESC LIMIT 20`, [actor.id]);
    return result.rows.map(trip => this.snapshot({...trip,ratings_enabled:false}, actor));
  }

  async matching(actor: Actor, change?: { routeId: string; enabled: boolean }) {
    this.requireRole(actor, 'dispatcher');
    if (change) {
      const updated = await this.db.pool.query(
        `UPDATE yamu.service_routes SET auto_offer = $2
         WHERE id = $1 AND enabled AND (NOT $2 OR (pickup_lat IS NOT NULL AND pickup_lon IS NOT NULL))`,
        [change.routeId, change.enabled]);
      if (!updated.rowCount) throw new ConflictException('Configure pickup coordinates before enabling offers.');
    }
    return (await this.db.pool.query(
      `SELECT id,pickup,dropoff,auto_offer AS enabled,
        (pickup_lat IS NOT NULL AND pickup_lon IS NOT NULL) AS configured
       FROM yamu.service_routes WHERE enabled ORDER BY pickup,dropoff LIMIT 100`)).rows;
  }

  async trackingStatus(actor:Actor) {
    this.requireRole(actor,'driver');
    const result=await this.db.pool.query(`SELECT
      ${breakUntil('$1')} AS "offerResumeAt", ${driverNotice} AS "releaseCase",
      EXISTS(SELECT FROM yamu.driver_presence WHERE driver_id=$1 AND captured_at>now()-interval '30 seconds') AS online,
      EXISTS(SELECT FROM yamu.trips WHERE driver_id=$1 AND status IN ('assigned','arrived','in_progress')) AS active,
      EXISTS(SELECT FROM yamu.driver_tracking WHERE driver_id=$1 AND enabled) AND
      (EXISTS(SELECT FROM yamu.driver_presence WHERE driver_id=$1 AND captured_at>now()-interval '30 seconds') OR
       EXISTS(SELECT FROM yamu.trip_locations l JOIN yamu.trips t ON t.id=l.trip_id
         WHERE t.driver_id=$1 AND t.status IN ('assigned','arrived','in_progress') AND l.captured_at>now()-interval '30 seconds')) AS sharing`,[actor.id]);
    return result.rows[0];
  }

  async tracking(actor:Actor,input:{action:'start'|'stop'|'fix';lease?:string;point?:{latitude:number;longitude:number;capturedAt:number}}) {
    this.requireRole(actor,'driver');
    return this.db.transaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,16))',[actor.id]);
      if(input.action==='start'){
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor.id]);
        const verified=await client.query(`SELECT 1 FROM yamu.accounts a WHERE a.id=$1 AND a.enabled AND ${eligible('a.id')}`,[actor.id]);
        if(!verified.rowCount)throw new ConflictException('Driver and vehicle approval required.');
        const result=await client.query(`INSERT INTO yamu.driver_tracking(driver_id,lease,enabled)
          VALUES($1,gen_random_uuid(),true) ON CONFLICT(driver_id) DO UPDATE SET lease=gen_random_uuid(),enabled=true
          RETURNING lease`,[actor.id]);
        await client.query('DELETE FROM yamu.driver_presence WHERE driver_id=$1',[actor.id]);
        return result.rows[0];
      }
      const valid=await client.query('SELECT 1 FROM yamu.driver_tracking WHERE driver_id=$1 AND lease=$2 AND enabled',[actor.id,input.lease]);
      if(!valid.rowCount)throw new ConflictException('Location sharing session ended. Go online again.');
      if(input.action==='stop'){
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor.id]);
        await client.query('UPDATE yamu.driver_tracking SET enabled=false WHERE driver_id=$1',[actor.id]);
        await client.query('DELETE FROM yamu.driver_presence WHERE driver_id=$1',[actor.id]);
        await client.query(`DELETE FROM yamu.trip_locations WHERE trip_id IN
          (SELECT id FROM yamu.trips WHERE driver_id=$1 AND status IN ('assigned','arrived','in_progress'))`,[actor.id]);
        await client.query(`UPDATE yamu.offers SET expires_at=clock_timestamp() WHERE driver_id=$1
          AND accepted_at IS NULL AND expires_at>clock_timestamp()`,[actor.id]);
        return {online:false};
      }
      const point=input.point!;
      const age=Date.now()-point.capturedAt;
      if(age>30000 || age< -5000)throw new ConflictException('Get a fresh GPS reading.');
      // Lock the active trip before updating its location. Completion removes the fix.
      const active=await client.query(`SELECT id FROM yamu.trips WHERE driver_id=$1
        AND status IN ('assigned','arrived','in_progress') FOR UPDATE`,[actor.id]);
      if(active.rows[0]){
        await client.query(`INSERT INTO yamu.trip_locations AS last(trip_id,latitude,longitude,captured_at)
          VALUES($1,$2,$3,$4) ON CONFLICT(trip_id) DO UPDATE SET latitude=EXCLUDED.latitude,
          longitude=EXCLUDED.longitude,captured_at=EXCLUDED.captured_at WHERE last.captured_at<EXCLUDED.captured_at`,
          [active.rows[0].id,point.latitude,point.longitude,new Date(point.capturedAt)]);
        return {online:false,sharing:true};
      }
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor.id]);
      const result=await client.query(`INSERT INTO yamu.driver_presence AS last(driver_id,latitude,longitude,captured_at)
        SELECT $1,$2,$3,$4 WHERE ${eligible('$1')} AND NOT EXISTS
          (SELECT FROM yamu.trips WHERE driver_id=$1 AND status IN ('assigned','arrived','in_progress'))
        ON CONFLICT(driver_id) DO UPDATE SET latitude=EXCLUDED.latitude,longitude=EXCLUDED.longitude,
          captured_at=EXCLUDED.captured_at WHERE last.captured_at<=EXCLUDED.captured_at`,
        [actor.id,point.latitude,point.longitude,new Date(point.capturedAt)]);
      if(result.rowCount)await this.retryWaitingRide(client,actor.id);
      return {online:!!result.rowCount,sharing:!!result.rowCount};
    });
  }

  async presence(actor: Actor, point: { latitude: number; longitude: number; capturedAt: number } | null) {
    this.requireRole(actor, 'driver');
    if ((await this.db.pool.query('SELECT 1 FROM yamu.driver_tracking WHERE driver_id=$1',[actor.id])).rowCount)
      throw new ConflictException('Use the current Driver app to manage availability.');
    if (!point) {
      await this.db.pool.query('DELETE FROM yamu.driver_presence WHERE driver_id = $1', [actor.id]);
      return { online: false };
    }
    const age = Date.now() - point.capturedAt;
    if (age > 30000 || age < -5000) throw new ConflictException('Get a fresh GPS reading.');
    return this.db.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,16))',[actor.id]);
      if((await client.query('SELECT 1 FROM yamu.driver_tracking WHERE driver_id=$1',[actor.id])).rowCount)
        throw new ConflictException('Use the current Driver app to manage availability.');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [actor.id]);
      const result = await client.query(
        `INSERT INTO yamu.driver_presence AS last (driver_id,latitude,longitude,captured_at)
         SELECT $1,$2,$3,$4 WHERE ${eligible('$1')} AND NOT EXISTS (SELECT 1 FROM yamu.trips
           WHERE driver_id = $1 AND status IN ('assigned','arrived','in_progress'))
         ON CONFLICT (driver_id) DO UPDATE SET latitude = EXCLUDED.latitude,
           longitude = EXCLUDED.longitude, captured_at = EXCLUDED.captured_at
         WHERE last.captured_at <= EXCLUDED.captured_at`,
        [actor.id, point.latitude, point.longitude, new Date(point.capturedAt)]);
      if (result.rowCount) await this.retryWaitingRide(client, actor.id);
      return { online: !!result.rowCount };
    });
  }

  private async retryWaitingRide(client: PoolClient, driverId: string) {
    // Most GPS updates have no queue. Use the partial waiting_deadline index
    // before computing driver priority and planning the full matching query.
    const waitingNow = await client.query(
      "SELECT 1 FROM yamu.trips WHERE status='requested' AND updated_at > statement_timestamp() - interval '5 minutes' LIMIT 1",
    );
    if (!waitingNow.rowCount) return;
    // One waiting ride per fresh update; prioritize On My Way destination matches first,
    // then high-value Best Trips for Platinum/Gold drivers.
    const driverPriority = (await computeDriverPriority(client, [driverId])).get(driverId);
    const bestEligible = Boolean(driverPriority?.bestTripEligible);
    // A waiting trip can receive an offer between the candidate snapshot and
    // acquisition of its row lock. Recheck once locked and skip stale choices.
    for(let attempt=0;attempt<4;attempt++){
      const waiting = await client.query<{ id: string }>(
        `SELECT t.id ${matchingTables}
         LEFT JOIN yamu.driver_preferences dp ON dp.driver_id = p.driver_id
         WHERE p.driver_id=$1 AND ${eligiblePair}
           AND ${distanceKey} <= ${nearbyLimit}
           AND NOT EXISTS (SELECT 1 FROM yamu.offers o WHERE o.trip_id=t.id AND o.expires_at > clock_timestamp())
           AND NOT EXISTS (SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id=o.trip_id
             WHERE o.driver_id=$1 AND open.status='requested' AND o.expires_at > clock_timestamp())
         ORDER BY CASE
           WHEN dp.destination_label IS NOT NULL AND position(lower(dp.destination_label) in lower(coalesce(q.dropoff, r.dropoff))) > 0 THEN 0
           ELSE 1
         END,
         CASE
           WHEN $2::boolean AND (
             q.fare_minor >= 150000
             OR COALESCE((q.map_details->>'meters')::float8, 0) >= 8000
             OR (q.map_details IS NOT NULL AND q.map_details ? 'ridePackage')
           ) THEN 0
           ELSE 1
         END,
         t.updated_at, t.id LIMIT 1 FOR UPDATE OF t SKIP LOCKED`,
        [driverId, bestEligible],
      );
      const id=waiting.rows[0]?.id;
      if(!id)return;
      const taken=await client.query('SELECT 1 FROM yamu.offers WHERE trip_id=$1 AND expires_at>clock_timestamp() LIMIT 1',[id]);
      if(taken.rowCount)continue;
      await this.autoOffer(client,id);
      return;
    }
  }

  private async autoOffer(client: PoolClient, id: string) {
    const tripRow = (await client.query<{
      id: string;
      categoryCode: string;
      categoryName: string;
      fareMinor: number;
      dropoff: string;
      mapDetails: { meters?: number; ridePackage?: unknown } | null;
      lat: number | null;
      lon: number | null;
    }>(
      `SELECT t.id, q.category_code AS "categoryCode", q.category_name AS "categoryName",
         COALESCE(rv.fare_minor,q.fare_minor) AS "fareMinor", COALESCE(rv.dropoff,q.dropoff, r.dropoff) AS dropoff,
         COALESCE(rv.details,q.map_details) AS "mapDetails",
         COALESCE((q.map_details #>> '{pickup,latitude}')::float8, r.pickup_lat) AS lat,
         COALESCE((q.map_details #>> '{pickup,longitude}')::float8, r.pickup_lon) AS lon
       FROM yamu.trips t
       JOIN yamu.quotes q ON q.id = t.quote_id
       JOIN yamu.service_routes r ON r.id = q.route_id
       LEFT JOIN yamu.route_revisions rv ON rv.id=t.route_revision_id
       WHERE t.id = $1 AND t.status = 'requested'
         AND t.updated_at > clock_timestamp() - interval '5 minutes'
         AND r.auto_offer AND r.enabled
         AND (q.map_details IS NULL OR r.map_enabled)
         AND NOT EXISTS (SELECT 1 FROM yamu.offers live WHERE live.trip_id = t.id AND live.expires_at > clock_timestamp())`,
      [id],
    )).rows[0];
    if (!tripRow || tripRow.lat == null || tripRow.lon == null) return;

    const bestTrip = isBestTrip({
      fareMinor: Number(tripRow.fareMinor) || 0,
      meters: Number(tripRow.mapDetails?.meters ?? 0),
      hasPackage: Boolean(tripRow.mapDetails?.ridePackage),
      categoryName: tripRow.categoryName,
      dropoff: tripRow.dropoff,
    });

    type Candidate = { driverId: string; destRank: number; distanceKm: number };

    const rankCandidates = async (candidates: Candidate[]) => {
      if (candidates.length <= 1) return candidates;
      const priorityMap = await computeDriverPriority(client, candidates.map(c => c.driverId));
      return [...candidates].sort((a, b) => {
        if (a.destRank !== b.destRank) return a.destRank - b.destRank;
        const pA = priorityMap.get(a.driverId) ?? { priorityScore: 50, tier: 'Standard' as const, bestTripEligible: false };
        const pB = priorityMap.get(b.driverId) ?? { priorityScore: 50, tier: 'Standard' as const, bestTripEligible: false };
        const scoreDiff = dispatchCompositeScore(a.distanceKm, pA, bestTrip)
          - dispatchCompositeScore(b.distanceKm, pB, bestTrip);
        if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
        if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
        return a.driverId.localeCompare(b.driverId);
      });
    };

    // 1. Prefer idle nearby available drivers ranked by On My Way + Priority Score + Distance
    const idleCandidates = (await client.query<Candidate>(
      `WITH raw AS (
         SELECT p.driver_id,
           CASE WHEN dp.destination_label IS NOT NULL AND position(lower(dp.destination_label) in lower($5::text)) > 0 THEN 0 ELSE 1 END AS dest_rank,
           power(sin(radians(p.latitude - $2::float8)/2),2)
             + cos(radians(p.latitude))*cos(radians($2::float8))
             * power(sin(radians(p.longitude - $3::float8)/2),2) AS dkey
         FROM yamu.driver_presence p
         JOIN yamu.accounts a ON a.id = p.driver_id
         LEFT JOIN yamu.driver_preferences dp ON dp.driver_id = p.driver_id
         WHERE a.enabled AND 'driver' = ANY(a.roles)
           AND ${eligible('a.id')}
           AND ${commissionClear('a.id')} AND ${offersAllowed('a.id')}
           AND EXISTS (SELECT 1 FROM yamu.driver_checks dc WHERE dc.driver_id = a.id AND dc.category_code = $4)
           AND p.captured_at > clock_timestamp() - interval '30 seconds'
           AND NOT EXISTS (SELECT 1 FROM yamu.offers prior WHERE prior.trip_id = $1 AND prior.driver_id = p.driver_id
             AND (prior.accepted_at IS NOT NULL OR prior.declined_at IS NOT NULL OR prior.dispatch_round=(SELECT dispatch_round FROM yamu.trips WHERE id=$1)))
           AND NOT EXISTS (SELECT 1 FROM yamu.trips busy WHERE busy.driver_id = p.driver_id AND busy.status IN ('assigned','arrived','in_progress'))
           AND NOT EXISTS (SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id = o.trip_id
             WHERE o.driver_id = p.driver_id AND open.status = 'requested' AND o.expires_at > clock_timestamp())
       )
       SELECT driver_id AS "driverId", dest_rank::int AS "destRank",
         (2 * 6371 * asin(sqrt(GREATEST(0.0, LEAST(1.0, dkey)))))::float8 AS "distanceKm"
       FROM raw
       WHERE dkey <= ${nearbyLimit}
       ORDER BY dest_rank, dkey, driver_id
       LIMIT 25`,
      [id, tripRow.lat, tripRow.lon, tripRow.categoryCode, tripRow.dropoff],
    )).rows;

    for (const candidate of await rankCandidates(idleCandidates)) {
      const claimed = await client.query<{ id: string }>(
        `WITH locked AS (
           SELECT p.driver_id
           FROM yamu.driver_presence p
           WHERE p.driver_id = $2
             AND p.captured_at > clock_timestamp() - interval '30 seconds'
             AND NOT EXISTS (SELECT 1 FROM yamu.trips busy WHERE busy.driver_id = p.driver_id AND busy.status IN ('assigned','arrived','in_progress'))
             AND NOT EXISTS (SELECT 1 FROM yamu.offers prior WHERE prior.trip_id = $1 AND prior.driver_id = p.driver_id
             AND (prior.accepted_at IS NOT NULL OR prior.declined_at IS NOT NULL OR prior.dispatch_round=(SELECT dispatch_round FROM yamu.trips WHERE id=$1)))
             AND NOT EXISTS (SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id = o.trip_id
               WHERE o.driver_id = p.driver_id AND open.status = 'requested' AND o.expires_at > clock_timestamp())
           FOR UPDATE OF p SKIP LOCKED
         )
         INSERT INTO yamu.offers(trip_id, driver_id, dispatch_round, expires_at)
         SELECT $1, l.driver_id, waiting.dispatch_round, least(clock_timestamp() + interval '45 seconds', waiting.updated_at + interval '5 minutes')
         FROM locked l
         JOIN yamu.trips waiting ON waiting.id = $1 AND ${offersAllowed('l.driver_id')}
         WHERE waiting.status = 'requested'
           AND waiting.updated_at > clock_timestamp() - interval '5 minutes'
           AND NOT EXISTS (SELECT 1 FROM yamu.offers live WHERE live.trip_id = $1 AND live.expires_at > clock_timestamp())
           AND NOT EXISTS (
             SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id = o.trip_id
             WHERE o.driver_id = l.driver_id AND open.status = 'requested' AND o.expires_at > clock_timestamp()
           )
         RETURNING id`,
        [id, candidate.driverId],
      );
      if (claimed.rowCount) return;
    }

    // 2. Fallback to Back-to-Back pre-queuing drivers (in_progress + accept_next_ride = true)
    const b2bCandidates = (await client.query<Candidate & { activeTripId: string }>(
      `WITH raw AS (
         SELECT cur.id AS active_trip_id, cur.driver_id,
           CASE WHEN dp.destination_label IS NOT NULL AND position(lower(dp.destination_label) in lower($5::text)) > 0 THEN 0 ELSE 1 END AS dest_rank,
           power(sin(radians(loc.latitude - $2::float8)/2),2)
             + cos(radians(loc.latitude))*cos(radians($2::float8))
             * power(sin(radians(loc.longitude - $3::float8)/2),2) AS dkey
         FROM yamu.trips cur
         JOIN yamu.driver_preferences dp ON dp.driver_id = cur.driver_id AND dp.accept_next_ride = true
         JOIN yamu.trip_locations loc ON loc.trip_id = cur.id AND loc.captured_at > clock_timestamp() - interval '30 seconds'
         JOIN yamu.accounts a ON a.id = cur.driver_id
         WHERE cur.status = 'in_progress' AND cur.driver_id IS NOT NULL
           AND a.enabled AND 'driver' = ANY(a.roles)
           AND ${eligible('a.id')}
           AND ${commissionClear('a.id')} AND ${offersAllowed('a.id')}
           AND EXISTS (SELECT 1 FROM yamu.driver_checks dc WHERE dc.driver_id = a.id AND dc.category_code = $4)
           AND NOT EXISTS (SELECT 1 FROM yamu.offers prior WHERE prior.trip_id = $1 AND prior.driver_id = cur.driver_id
             AND (prior.accepted_at IS NOT NULL OR prior.declined_at IS NOT NULL OR prior.dispatch_round=(SELECT dispatch_round FROM yamu.trips WHERE id=$1)))
           AND NOT EXISTS (SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id = o.trip_id
             WHERE o.driver_id = cur.driver_id AND open.status = 'requested' AND o.expires_at > clock_timestamp())
       )
       SELECT active_trip_id AS "activeTripId", driver_id AS "driverId", dest_rank::int AS "destRank",
         (2 * 6371 * asin(sqrt(GREATEST(0.0, LEAST(1.0, dkey)))))::float8 AS "distanceKm"
       FROM raw
       WHERE dkey <= ${nearbyLimit}
       ORDER BY dest_rank, dkey, driver_id
       LIMIT 25`,
      [id, tripRow.lat, tripRow.lon, tripRow.categoryCode, tripRow.dropoff],
    )).rows;

    const rankedB2b = await rankCandidates(b2bCandidates);
    const activeTripByDriver = new Map(b2bCandidates.map(c => [c.driverId, c.activeTripId]));
    for (const candidate of rankedB2b) {
      const activeTripId = activeTripByDriver.get(candidate.driverId);
      if (!activeTripId) continue;
      const claimed = await client.query<{ id: string }>(
        `WITH locked AS (
           SELECT cur.driver_id
           FROM yamu.trips cur
           WHERE cur.id = $3 AND cur.driver_id = $2 AND cur.status = 'in_progress'
             AND NOT EXISTS (SELECT 1 FROM yamu.offers prior WHERE prior.trip_id = $1 AND prior.driver_id = cur.driver_id
             AND (prior.accepted_at IS NOT NULL OR prior.declined_at IS NOT NULL OR prior.dispatch_round=(SELECT dispatch_round FROM yamu.trips WHERE id=$1)))
             AND NOT EXISTS (SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id = o.trip_id
               WHERE o.driver_id = cur.driver_id AND open.status = 'requested' AND o.expires_at > clock_timestamp())
           FOR UPDATE OF cur SKIP LOCKED
         )
         INSERT INTO yamu.offers(trip_id, driver_id, dispatch_round, expires_at)
         SELECT $1, l.driver_id, waiting.dispatch_round, least(clock_timestamp() + interval '45 seconds', waiting.updated_at + interval '5 minutes')
         FROM locked l
         JOIN yamu.trips waiting ON waiting.id = $1 AND ${offersAllowed('l.driver_id')}
         WHERE waiting.status = 'requested'
           AND waiting.updated_at > clock_timestamp() - interval '5 minutes'
           AND NOT EXISTS (SELECT 1 FROM yamu.offers live WHERE live.trip_id = $1 AND live.expires_at > clock_timestamp())
           AND NOT EXISTS (
             SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id = o.trip_id
             WHERE o.driver_id = l.driver_id AND open.status = 'requested' AND o.expires_at > clock_timestamp()
           )
         RETURNING id`,
        [id, candidate.driverId, activeTripId],
      );
      if (claimed.rowCount) return;
    }
  }

  async drivers(actor: Actor) {
    this.requireRole(actor, 'dispatcher');
    return (await this.db.pool.query(
      `SELECT a.id, a.display_name AS "displayName",
          dc.category_code AS "categoryCode", dc.vehicle, dc.plate,
          greatest(${breakUntil('a.id')},${suspensionUntil('a.id')}) AS "offerResumeAt",
          ${offersAllowed('a.id')} AND NOT EXISTS (SELECT 1 FROM yamu.trips t WHERE t.driver_id = a.id
            AND t.status IN ('assigned','arrived','in_progress')) AND
          (NOT EXISTS(SELECT FROM yamu.driver_tracking WHERE driver_id=a.id) OR
            EXISTS(SELECT FROM yamu.driver_presence WHERE driver_id=a.id AND captured_at>clock_timestamp()-interval '30 seconds')) AS available,
          EXISTS(SELECT FROM yamu.driver_presence WHERE driver_id=a.id AND captured_at>clock_timestamp()-interval '30 seconds') AS online,
          p.latitude, p.longitude, p.captured_at AS "capturedAt"
        FROM yamu.accounts a
        LEFT JOIN yamu.driver_checks dc ON dc.driver_id = a.id
        LEFT JOIN yamu.driver_presence p ON p.driver_id = a.id AND p.captured_at > clock_timestamp() - interval '60 seconds'
        WHERE 'driver' = ANY(a.roles) AND a.enabled AND ${eligible('a.id')} ORDER BY a.display_name LIMIT 100`,
    )).rows;
  }

  async auditLog(actor: Actor) {
    this.requireRole(actor, 'dispatcher');
    return (await this.db.pool.query(
      `SELECT * FROM (
        SELECT e.id, 'staff' AS category, e.action, e.detail AS summary,
          COALESCE(act.display_name, 'Staff') AS "actorName",
          COALESCE(tgt.display_name, '') AS "targetName",
          e.created_at AS "recordedAt"
        FROM yamu.staff_access_events e
        LEFT JOIN yamu.accounts act ON act.id = e.actor_id
        LEFT JOIN yamu.accounts tgt ON tgt.id = e.target_id
        UNION ALL
        SELECT e.id, 'verification' AS category, e.action, COALESCE(e.reason, 'Driver verification updated') AS summary,
          COALESCE(act.display_name, 'Staff') AS "actorName",
          COALESCE(drv.display_name, '') AS "targetName",
          e.recorded_at AS "recordedAt"
        FROM yamu.driver_check_events e
        LEFT JOIN yamu.accounts act ON act.id = e.actor_id
        LEFT JOIN yamu.accounts drv ON drv.id = e.driver_id
        UNION ALL
        SELECT e.id, 'finance' AS category, e.kind AS action,
          e.reference || ' (' || (e.amount_minor / 100.0)::numeric(12,2)::text || ' LKR)' AS summary,
          COALESCE(act.display_name, 'Staff') AS "actorName",
          COALESCE(drv.display_name, '') AS "targetName",
          e.created_at AS "recordedAt"
        FROM yamu.finance_events e
        LEFT JOIN yamu.accounts act ON act.id = e.actor_id
        LEFT JOIN yamu.accounts drv ON drv.id = e.driver_id
        UNION ALL
        SELECT e.id, 'policy' AS category, 'pickup_policy' AS action,
          COALESCE(e.details->>'reason', e.details->>'action', 'Pickup policy update') AS summary,
          COALESCE(act.display_name, 'Staff') AS "actorName",
          COALESCE(e.trip_id::text, '') AS "targetName",
          e.created_at AS "recordedAt"
        FROM yamu.pickup_audit e
        LEFT JOIN yamu.accounts act ON act.id = e.actor_id
      ) events ORDER BY "recordedAt" DESC LIMIT 100`,
    )).rows;
  }

  async riders(actor: Actor) {
    this.requireRole(actor, 'dispatcher');
    return (await this.db.pool.query(
      `SELECT a.id, a.display_name AS "displayName", a.enabled,
          COALESCE(s.total_rides, 0)::int AS "totalRides",
          COALESCE(s.completed_rides, 0)::int AS "completedRides",
          COALESCE(s.cancelled_rides, 0)::int AS "cancelledRides",
          COALESCE(s.spend_minor, 0)::bigint::text AS "spendMinor",
          COALESCE(w.balance_minor, 0)::int AS "walletBalanceMinor",
          s.last_ride_at AS "lastRideAt"
        FROM yamu.accounts a
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(amount_minor), 0) AS balance_minor FROM yamu.rider_wallet_entries WHERE rider_id = a.id
        ) w ON true
        LEFT JOIN LATERAL (
          SELECT count(*) AS total_rides,
            count(*) FILTER (WHERE status = 'completed') AS completed_rides,
            count(*) FILTER (WHERE status = 'cancelled') AS cancelled_rides,
            coalesce(sum(greatest(0,coalesce(rev.fare_minor,q.fare_minor)+t.waiting_minor-q.discount_minor))
              FILTER (WHERE t.status='completed'),0) AS spend_minor,
            max(t.updated_at) AS last_ride_at
          FROM yamu.trips t JOIN yamu.quotes q ON q.id=t.quote_id
          LEFT JOIN yamu.route_revisions rev ON rev.id=t.route_revision_id
          WHERE t.rider_id = a.id
        ) s ON true
        WHERE 'rider' = ANY(a.roles)
        ORDER BY s.last_ride_at DESC NULLS LAST, a.display_name
        LIMIT 200`,
    )).rows;
  }

  async setRiderStatus(actor: Actor, riderId: string, enabled: boolean, reason: string) {
    this.requireRole(actor, 'dispatcher');
    const updated = await this.db.pool.query<{ id: string; displayName: string; enabled: boolean }>(
      `UPDATE yamu.accounts SET enabled = $2 WHERE id = $1 AND 'rider' = ANY(roles) RETURNING id, display_name AS "displayName", enabled`,
      [riderId, enabled],
    );
    const rider = updated.rows[0];
    if (!rider) throw new NotFoundException('Rider account not found.');
    await this.db.pool.query(
      `INSERT INTO yamu.staff_access_events(actor_id, target_id, action, detail) VALUES($1, $2, $3, $4)`,
      [actor.id, rider.id, enabled ? 'rider_restored' : 'rider_suspended', reason.trim() || (enabled ? 'Restored rider access' : 'Suspended rider access')],
    );
    return rider;
  }

  async broadcastDrivers(
    actor: Actor,
    input: { mode: 'preview' | 'send'; audience: 'online' | 'available' | 'all_approved'; categoryCode?: string; message: string },
  ) {
    this.requireRole(actor, 'dispatcher');
    const rows = (await this.db.pool.query<{ id: string; displayName: string; categoryCode: string | null; online: boolean; available: boolean }>(
      `SELECT a.id, a.display_name AS "displayName", dc.category_code AS "categoryCode",
          EXISTS(SELECT FROM yamu.driver_presence WHERE driver_id=a.id AND captured_at>clock_timestamp()-interval '30 seconds') AS online,
          ${offersAllowed('a.id')} AND NOT EXISTS (SELECT 1 FROM yamu.trips t WHERE t.driver_id = a.id AND t.status IN ('assigned','arrived','in_progress'))
            AND EXISTS(SELECT FROM yamu.driver_presence WHERE driver_id=a.id AND captured_at>clock_timestamp()-interval '30 seconds') AS available
        FROM yamu.accounts a
        LEFT JOIN yamu.driver_checks dc ON dc.driver_id = a.id
        WHERE 'driver' = ANY(a.roles) AND a.enabled AND ${eligible('a.id')}
          AND ($1::text IS NULL OR COALESCE(dc.category_code, 'standard') = $1)
        ORDER BY a.display_name LIMIT 200`,
      [input.categoryCode ?? null],
    )).rows;

    const recipients = rows.filter(d =>
      input.audience === 'all_approved' ? true : input.audience === 'online' ? d.online : d.available,
    );

    if (input.mode === 'preview') {
      return {
        mode: 'preview',
        count: recipients.length,
        names: recipients.slice(0, 12).map(r => r.displayName),
      };
    }

    await this.db.pool.query(
      `INSERT INTO yamu.staff_access_events(actor_id, target_id, action, detail) VALUES($1, $1, 'driver_broadcast', $2)`,
      [actor.id, `[${input.audience}${input.categoryCode ? '/' + input.categoryCode : ''} · ${recipients.length} drivers] ${input.message.trim()}`],
    );
    return {
      mode: 'send',
      count: recipients.length,
      recordedAt: new Date().toISOString(),
    };
  }

  async tipTrip(actor: Actor, tripId: string, tipMinor: number) {
    this.requireRole(actor, 'rider');
    return this.db.transaction(async client=>{
      const trip=await this.get(tripId,client,true);
      if(trip.rider_id!==actor.id||trip.status!=='completed')throw new NotFoundException('Completed ride not found.');
      if((trip.tip_minor??0)===tipMinor)return {id:tripId,tipMinor};
      if(trip.payment_method==='card'||trip.payment_method==='lankaqr'){
        const payment=await client.query("SELECT status FROM yamu.trip_payments WHERE trip_id=$1 FOR UPDATE",[tripId]);
        if(payment.rows[0] && payment.rows[0].status!=='failed')
          throw new ConflictException('The tip cannot change after checkout starts.');
      }
      await this.reconcileWallet(client,trip,trip.fare_minor-trip.discount_minor+tipMinor,actor);
      await client.query('UPDATE yamu.trips SET tip_minor=$2 WHERE id=$1',[tripId,tipMinor]);
      return {id:tripId,tipMinor};
    });
  }

  async dispatchQueue(actor: Actor) {
    this.requireRole(actor, 'dispatcher');
    await this.expireSearches();
    const result = await this.db.pool.query<Trip>(tripSelect + ' ORDER BY t.updated_at DESC,t.id DESC LIMIT 50');
    const releasedIds=result.rows.filter(t=>t.dispatch_round>0).map(t=>t.id);
    const releases=releasedIds.length?(await this.db.pool.query(
      `SELECT r.trip_id,a.id,a.display_name AS name,r.reason,r.released_at AS "releasedAt"
       FROM yamu.driver_releases r JOIN yamu.accounts a ON a.id=r.driver_id
       WHERE r.trip_id=ANY($1::uuid[]) ORDER BY r.released_at`,[releasedIds])).rows:[];
    const waiting = result.rows.filter(t => t.status === 'requested').map(t => t.id);
    const declined = waiting.length ? (await this.db.pool.query<{trip_id:string; id:string; name:string}>(
      `SELECT o.trip_id, a.id, a.display_name AS name FROM yamu.offers o
       JOIN yamu.accounts a ON a.id=o.driver_id WHERE o.trip_id=ANY($1::uuid[]) AND o.declined_at IS NOT NULL
       ORDER BY o.declined_at`, [waiting])).rows : [];
    return result.rows.map(trip => ({
      ...this.snapshot(trip, actor),
      riderId:trip.rider_id,
      releases:releases.filter(r=>r.trip_id===trip.id).map(({id,name,reason,releasedAt})=>({id,name,reason,releasedAt})),
      ...(trip.status === 'requested' ? { declinedDrivers: declined.filter(d => d.trip_id === trip.id)
        .map(({id,name}) => ({id,name})) } : {}),
    }));
  }

  private async requireVerified(client: PoolClient, id: string) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
    const result = await client.query(`SELECT 1 FROM yamu.accounts a WHERE a.id=$1 AND a.enabled
      AND 'driver'=ANY(a.roles) AND ${eligible('a.id')}`,[id]);
    if (!result.rowCount) throw new ConflictException('Driver and vehicle approval required.');
    if ((await client.query(`SELECT 1 WHERE NOT ${offersAllowed('$1')}`,[id])).rowCount)
      throw new ConflictException('New offers are temporarily paused for this driver.');
  }

  private async requireCategory(client:PoolClient,code:string,driverId:string){
    if(!(await client.query('SELECT 1 FROM yamu.driver_checks WHERE driver_id=$1 AND category_code=$2',[driverId,code])).rowCount)throw new ConflictException('Driver vehicle category does not match the ride.');
  }

  async offer(actor: Actor, tripId: string, driverId: string) {
    this.requireRole(actor, 'dispatcher');
    return this.db.transaction(async client => {
      const trip = await this.get(tripId, client, true);
      if (trip.status !== 'requested') throw new ConflictException('This ride is no longer waiting.');
      await this.requireVerified(client, driverId);
      await this.requireCategory(client,trip.category_code,driverId);
      const offline=await client.query(`SELECT 1 FROM yamu.driver_tracking d WHERE d.driver_id=$1 AND
        (NOT d.enabled OR NOT EXISTS(SELECT FROM yamu.driver_presence p WHERE p.driver_id=$1 AND p.captured_at>clock_timestamp()-interval '30 seconds'))`,[driverId]);
      if(offline.rowCount)throw new ConflictException('This driver is offline.');
      const existing = await client.query<Offer>(
        `SELECT * FROM yamu.offers WHERE trip_id = $1 AND driver_id = $2
         AND expires_at > clock_timestamp() AND accepted_at IS NULL`, [tripId, driverId],
      );
      if (existing.rows[0]) return this.offerView(existing.rows[0]);
      const result = await client.query<Offer>(
        `INSERT INTO yamu.offers (trip_id,driver_id,dispatch_round,expires_at)
         SELECT $1,a.id,waiting.dispatch_round,least(clock_timestamp()+interval '45 seconds',waiting.updated_at+interval '5 minutes')
         FROM yamu.accounts a JOIN yamu.trips waiting ON waiting.id=$1
         WHERE waiting.updated_at > clock_timestamp()-interval '5 minutes'
         AND NOT EXISTS (SELECT FROM yamu.offers WHERE trip_id=$1 AND driver_id=$2 AND (declined_at IS NOT NULL OR accepted_at IS NOT NULL))
         AND a.id = $2 AND 'driver' = ANY(a.roles) AND a.enabled
         AND NOT EXISTS (SELECT 1 FROM yamu.trips WHERE driver_id = a.id
           AND status IN ('assigned','arrived','in_progress')) RETURNING *`, [tripId, driverId],
      );
      if (!result.rows[0]) throw new ConflictException('This driver is unavailable.');
      return this.offerView(result.rows[0]);
    });
  }

  private offerView(offer: Offer) {
    return { id: offer.id, tripId: offer.trip_id, expiresAt: offer.expires_at };
  }

  async offers(actor: Actor) {
    this.requireRole(actor, 'driver');
    const rows = (await this.db.pool.query(
      `SELECT sr.pickup_at AS "pickupAt",o.id, o.trip_id AS "tripId", o.expires_at AS "expiresAt",clock_timestamp() AS "serverTime",
              q.pickup,COALESCE(rv.dropoff,q.dropoff) AS dropoff,q.category_code AS "categoryCode",q.category_name AS "categoryName",COALESCE(rv.details,q.map_details) AS "mapDetails",(COALESCE(rv.fare_minor,q.fare_minor)-q.discount_minor) AS "fareMinor",COALESCE(rv.fare_minor,q.fare_minor) AS "originalFareMinor",q.discount_minor AS "discountMinor", t.payment_method AS "paymentMethod", COALESCE(vc.commission_bps, 1500) AS "commissionBps", 'LKR' AS currency
       FROM yamu.offers o JOIN yamu.trips t ON t.id = o.trip_id JOIN yamu.quotes q ON q.id = t.quote_id
       LEFT JOIN yamu.route_revisions rv ON rv.id=t.route_revision_id
       LEFT JOIN yamu.vehicle_categories vc ON vc.code = q.category_code
       LEFT JOIN yamu.scheduled_rides sr ON sr.trip_id=t.id
       WHERE o.driver_id = $1 AND ${eligible('o.driver_id')} AND ${commissionClear('o.driver_id')} AND ${offersAllowed('o.driver_id')} AND EXISTS(SELECT FROM yamu.driver_checks dc WHERE dc.driver_id=o.driver_id AND dc.category_code=q.category_code)
         AND (NOT EXISTS(SELECT FROM yamu.driver_tracking WHERE driver_id=$1) OR
           EXISTS(SELECT FROM yamu.driver_tracking d JOIN yamu.driver_presence p ON p.driver_id=d.driver_id
             WHERE d.driver_id=$1 AND d.enabled AND p.captured_at>clock_timestamp()-interval '30 seconds') OR
           EXISTS(SELECT FROM yamu.driver_tracking d JOIN yamu.trips cur ON cur.driver_id=d.driver_id AND cur.status='in_progress'
             JOIN yamu.trip_locations l ON l.trip_id=cur.id JOIN yamu.driver_preferences dp ON dp.driver_id=d.driver_id AND dp.accept_next_ride
             WHERE d.driver_id=$1 AND d.enabled AND l.captured_at>clock_timestamp()-interval '30 seconds'))
         AND o.declined_at IS NULL AND o.expires_at > clock_timestamp() AND t.status = 'requested'
         AND t.updated_at > clock_timestamp()-interval '5 minutes'
       ORDER BY o.expires_at LIMIT 20`, [actor.id],
    )).rows;
    return rows.map(row => ({
      ...row,
      isBestTrip: isBestTrip({
        fareMinor: Number(row.originalFareMinor ?? row.fareMinor ?? 0),
        meters: Number(row.mapDetails?.meters ?? 0),
        hasPackage: Boolean(row.mapDetails?.ridePackage),
        categoryName: row.categoryName,
        dropoff: row.dropoff,
      }),
    }));
  }

  private async recordDecline(client:PoolClient,driverId:string) {
    // Serialize policy changes with the decision. Only explicit, successful declines count.
    const policy=(await client.query(`SELECT config FROM yamu.platform_settings WHERE id=1 FOR SHARE`)).rows[0]?.config;
    if(!policy?.offerBreakEnabled)return;
    const result=await client.query(`WITH recent AS (
      SELECT array_append(ARRAY(
        SELECT stamp FROM yamu.offer_breaks b, unnest(b.declined_at) stamp
        WHERE b.driver_id=$1 AND stamp>statement_timestamp()-interval '15 minutes'
      ),statement_timestamp()) AS stamps
    )
    INSERT INTO yamu.offer_breaks AS current_break(driver_id,declined_at,resume_at)
    SELECT $1, CASE WHEN cardinality(stamps)>=$2 THEN '{}'::timestamptz[] ELSE stamps END,
      CASE WHEN cardinality(stamps)>=$2 THEN statement_timestamp()+make_interval(mins=>$3) END
    FROM recent
    ON CONFLICT(driver_id) DO UPDATE SET declined_at=excluded.declined_at,resume_at=excluded.resume_at
    WHERE current_break.resume_at IS NULL OR current_break.resume_at<=statement_timestamp()
    RETURNING resume_at`,[driverId,policy.offerBreakThreshold??3,policy.offerBreakMinutes??5]);
    if(result.rows[0]?.resume_at){
      await client.query(`UPDATE yamu.offers SET expires_at=clock_timestamp()
        WHERE driver_id=$1 AND declined_at IS NULL AND accepted_at IS NULL AND expires_at>clock_timestamp()`,[driverId]);
    }
  }

  async decline(actor: Actor, offerId: string) {
    this.requireRole(actor, 'driver');
    return this.db.transaction(async client => {
      const result = await client.query<Offer>('SELECT * FROM yamu.offers WHERE id=$1 AND driver_id=$2', [offerId, actor.id]);
      const offer = result.rows[0];
      if (!offer) throw new NotFoundException('Offer not found.');
      const trip = await this.get(offer.trip_id, client, true);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor.id]);
      const change = await client.query(
        `UPDATE yamu.offers SET declined_at=clock_timestamp(),expires_at=clock_timestamp()
         WHERE id=$1 AND accepted_at IS NULL AND declined_at IS NULL AND expires_at>clock_timestamp()
         AND EXISTS (SELECT FROM yamu.trips WHERE id=$2 AND status='requested'
           AND updated_at>clock_timestamp()-interval '5 minutes')`, [offerId,trip.id]);
      if (change.rowCount) {
        await this.recordDecline(client,actor.id);
        await this.autoOffer(client, trip.id);
      }
      else if (!(await client.query('SELECT FROM yamu.offers WHERE id=$1 AND declined_at IS NOT NULL',[offerId])).rowCount) {
        throw new ConflictException('This offer has closed.');
      }
      return { declined: true };
    });
  }

  async accept(actor: Actor, offerId: string) {
    this.requireRole(actor, 'driver');
    try {
      return await this.db.transaction(async client => {
        const result = await client.query<Offer>('SELECT * FROM yamu.offers WHERE id = $1 AND driver_id = $2', [offerId, actor.id]);
        const offer = result.rows[0];
        if (!offer) throw new NotFoundException('Offer not found.');
        const trip = await this.get(offer.trip_id, client, true);
        // Another request may have accepted this exact offer while we waited for the trip lock.
        if (trip.driver_id === actor.id && trip.status !== 'cancelled' &&
            (offer.accepted_at || (await client.query('SELECT 1 FROM yamu.offers WHERE id=$1 AND accepted_at IS NOT NULL', [offerId])).rowCount)) {
          return this.snapshot(trip, actor);
        }
        if (trip.status !== 'requested') throw new ConflictException('This ride has already been taken or closed.');
        await this.requireVerified(client, actor.id);
        await this.requireCategory(client,trip.category_code,actor.id);
        const commCheck = await client.query(`SELECT 1 WHERE ${commissionClear('$1')}`, [actor.id]);
        if (!commCheck.rowCount) {
          throw new ConflictException('Your unpaid commission exceeds the allowed limit. Settle your commission to accept rides.');
        }
        const offline=await client.query(`SELECT 1 FROM yamu.driver_tracking d WHERE d.driver_id=$1 AND
          (NOT d.enabled OR NOT EXISTS(SELECT FROM yamu.driver_presence p WHERE p.driver_id=$1 AND p.captured_at>clock_timestamp()-interval '30 seconds'))`,[actor.id]);
        if(offline.rowCount)throw new ConflictException('Go online again before accepting a ride.');
        const accepted = await client.query(
          `UPDATE yamu.offers SET accepted_at = clock_timestamp() WHERE id = $1
           AND accepted_at IS NULL AND declined_at IS NULL AND expires_at > clock_timestamp()
           AND EXISTS (SELECT FROM yamu.trips WHERE id=$2 AND updated_at>clock_timestamp()-interval '5 minutes')
           RETURNING id`, [offerId,trip.id],
        );
        if (!accepted.rowCount) throw new ConflictException('This offer has expired.');
        await client.query("UPDATE yamu.offer_breaks SET declined_at='{}',resume_at=NULL WHERE driver_id=$1",[actor.id]);
        await client.query('DELETE FROM yamu.driver_presence WHERE driver_id = $1', [actor.id]);
        await this.setStatus(client, trip, actor, 'assigned', actor.id);
        return this.snapshot(await this.get(trip.id, client), actor);
      });
    } catch (error) {
      return this.rethrowConflict(error);
    }
  }

  async location(actor: Actor, id: string, point: { latitude: number; longitude: number; capturedAt: number }) {
    this.requireRole(actor, 'driver');
    if ((await this.db.pool.query('SELECT 1 FROM yamu.driver_tracking WHERE driver_id=$1',[actor.id])).rowCount)
      throw new ConflictException('Use the current Driver app to share location.');
    return this.db.transaction(async client => {
      const trip = await this.get(id, client, true);
      if (trip.driver_id !== actor.id) throw new NotFoundException('Ride not found.');
      if (!['assigned', 'arrived', 'in_progress'].includes(trip.status)) {
        throw new ConflictException('This ride is closed.');
      }
      const age = Date.now() - point.capturedAt;
      if (age > 30000 || age < -5000) throw new ConflictException('Get a fresh GPS reading.');
      const result = await client.query(
        `INSERT INTO yamu.trip_locations AS current_fix (trip_id,latitude,longitude,captured_at)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (trip_id) DO UPDATE SET latitude = EXCLUDED.latitude,
           longitude = EXCLUDED.longitude, captured_at = EXCLUDED.captured_at
         WHERE current_fix.captured_at < EXCLUDED.captured_at`,
        [id, point.latitude, point.longitude, new Date(point.capturedAt)],
      );
      return { updated: !!result.rowCount };
    });
  }

  async driverPreferences(actor: Actor, update?: { destinationLabel?: string | null; acceptNextRide?: boolean }) {
    this.requireRole(actor, 'driver');
    if (update) {
      const existing = (await this.db.pool.query<{ destinationLabel: string | null; acceptNextRide: boolean }>(
        `SELECT destination_label AS "destinationLabel", accept_next_ride AS "acceptNextRide"
         FROM yamu.driver_preferences WHERE driver_id = $1`, [actor.id],
      )).rows[0];
      const nextLabel = update.destinationLabel !== undefined
        ? (update.destinationLabel?.trim() || null)
        : (existing?.destinationLabel ?? null);
      const nextQueue = update.acceptNextRide !== undefined
        ? update.acceptNextRide
        : (existing?.acceptNextRide ?? false);
      const saved = await this.db.pool.query<{ destinationLabel: string | null; acceptNextRide: boolean }>(
        `INSERT INTO yamu.driver_preferences (driver_id, destination_label, accept_next_ride, updated_at)
         VALUES ($1, $2, $3, clock_timestamp())
         ON CONFLICT (driver_id) DO UPDATE
           SET destination_label = EXCLUDED.destination_label,
               accept_next_ride = EXCLUDED.accept_next_ride,
               updated_at = clock_timestamp()
         RETURNING destination_label AS "destinationLabel", accept_next_ride AS "acceptNextRide"`,
        [actor.id, nextLabel, nextQueue],
      );
      return saved.rows[0];
    }
    const row = (await this.db.pool.query<{ destinationLabel: string | null; acceptNextRide: boolean }>(
      `SELECT destination_label AS "destinationLabel", accept_next_ride AS "acceptNextRide"
       FROM yamu.driver_preferences WHERE driver_id = $1`, [actor.id],
    )).rows[0];
    return row ?? { destinationLabel: null, acceptNextRide: false };
  }

  async release(actor:Actor,id:string,input:{version:number;reason:string}) {
    this.requireRole(actor,'driver');
    return this.db.transaction(async client=>{
      const trip=await this.get(id,client,true);
      // A lost response may be retried even after the new driver has accepted.
      const prior=await client.query('SELECT version FROM yamu.driver_releases WHERE trip_id=$1 AND driver_id=$2',[id,actor.id]);
      if(prior.rows[0]?.version===input.version)return {released:true};
      if(trip.driver_id!==actor.id)throw new NotFoundException('Ride not found.');
      if(!['assigned','arrived'].includes(trip.status)||trip.version!==input.version)
        throw new ConflictException('Refresh this ride before continuing.');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor.id]);
      await client.query('INSERT INTO yamu.driver_releases(trip_id,driver_id,version,reason) VALUES($1,$2,$3,$4)',
        [id,actor.id,input.version,input.reason]);
      await client.query(`UPDATE yamu.offers SET expires_at=clock_timestamp()
        WHERE trip_id=$1 AND expires_at>clock_timestamp()`,[id]);
      await client.query('DELETE FROM yamu.trip_locations WHERE trip_id=$1',[id]);
      await client.query(`UPDATE yamu.trip_shares SET revoked_at=clock_timestamp(),revoked_by=$2
        WHERE trip_id=$1 AND revoked_at IS NULL`,[id,actor.id]);
      await client.query(`UPDATE yamu.trips SET dispatch_round=dispatch_round+1, pickup_identity=NULL,
        failed_pin_attempts=0, arrived_at=NULL, pickup_policy=NULL, waiting_minor=0, cancellation_minor=0
        WHERE id=$1`,[id]);
      await evaluateRelease(client,actor.id,id);
      await this.setStatus(client,trip,actor,'requested',null);
      await this.autoOffer(client,id);
      return {released:true};
    });
  }

  async act(actor: Actor, tripId: string, action: Action, pin?: string, reason?: string) {
    if (action === 'cancel' && actor.role !== 'driver') {
      await this.expireSearches(actor.role === 'rider' ? actor.id : undefined, tripId);
    }
    const result = await this.db.transaction(async client => {
      const trip = await this.get(tripId, client, true);
      if(action==='no-show'){
        if(actor.role!=='driver'||actor.id!==trip.driver_id)throw new NotFoundException('Ride not found.');
        if(trip.status==='cancelled'&&trip.cancellation_reason==='Passenger no-show')return this.snapshot(trip,actor);
        if(trip.status!=='arrived'||!trip.arrived_at||!trip.pickup_policy||Date.now()-trip.arrived_at.getTime()<trip.pickup_policy.no_show_minutes*60000)throw new ConflictException('Wait until the no-show period ends.');
        await client.query("UPDATE yamu.trips SET cancellation_reason='Passenger no-show',cancellation_minor=$2 WHERE id=$1",[trip.id,trip.pickup_policy.cancel_minor]);
        await this.reconcileWallet(client,trip,trip.pickup_policy.cancel_minor,actor);
        await this.setStatus(client,trip,actor,'cancelled');
      } else if (action === 'cancel') {
        if (actor.id !== trip.rider_id && actor.role !== 'dispatcher') throw new NotFoundException('Ride not found.');
        if (trip.status === 'cancelled') return this.snapshot(trip, actor);
        if (!['requested', 'assigned', 'arrived'].includes(trip.status)) {
          throw new ConflictException('Contact dispatch for help with this ride.');
        }
        await client.query('UPDATE yamu.trips SET cancellation_reason=$2,cancellation_minor=$3 WHERE id=$1',
          [trip.id,reason ?? (actor.role === 'dispatcher' ? 'Cancelled by dispatch' : 'Other'),actor.role==='rider'&&trip.status==='arrived'&&reason==='Plans changed'?(trip.pickup_policy?.cancel_minor??0):0]);
        await this.setStatus(client, trip, actor, 'cancelled');
        const cancelled=await this.get(tripId,client);
        await this.reconcileWallet(client,trip,cancelled.cancellation_minor,actor);
      } else {
        if (actor.role !== 'driver' || actor.id !== trip.driver_id) throw new NotFoundException('Ride not found.');
        const transitions = { arrive: ['assigned', 'arrived'], start: ['arrived', 'in_progress'], complete: ['in_progress', 'completed'] } as const;
        const [from, to] = transitions[action];
        // A waiting SELECT FOR UPDATE can see the new trip row but an old receipt join.
        if (trip.status === to) return this.snapshot(action === 'complete' ? await this.get(tripId, client) : trip, actor);
        if (trip.status !== from) throw new ConflictException('Refresh this ride before continuing.');
        if (action === 'start') {
          if (trip.failed_pin_attempts >= 5) return 'locked';
          if (!pin || !timingSafeEqual(Buffer.from(this.pickupPin(trip)), Buffer.from(pin))) {
            await client.query(
              'UPDATE yamu.trips SET failed_pin_attempts = failed_pin_attempts + 1 WHERE id = $1', [trip.id],
            );
            if (trip.failed_pin_attempts === 4) {
              await this.setStatus(client, trip, actor, 'arrived');
            }
            return trip.failed_pin_attempts === 4 ? 'locked' : 'incorrect';
          }
        }
        if(action==='complete' && trip.completed_stops<(trip.map_details?.stops?.length??0))throw new ConflictException('Complete the remaining stops first.');
        if(action==='arrive')await client.query('UPDATE yamu.trips SET arrived_at=clock_timestamp(),pickup_policy=(SELECT to_jsonb(p) FROM yamu.pickup_policy p) WHERE id=$1',[trip.id]);
        if(action==='start'&&trip.arrived_at&&trip.pickup_policy){
          const minutes=Math.max(0,Math.min(trip.pickup_policy.no_show_minutes,Math.floor((Date.now()-trip.arrived_at.getTime())/60000))-trip.pickup_policy.free_minutes);
          await this.reconcileWallet(client,trip,trip.fare_minor-trip.discount_minor+minutes*trip.pickup_policy.wait_minor,actor);
          await client.query('UPDATE yamu.trips SET waiting_minor=$2 WHERE id=$1',[trip.id,minutes*trip.pickup_policy.wait_minor]);
        }
        await this.setStatus(client, trip, actor, to);
        if (action === 'complete') {
          await this.reconcileWallet(client,trip,trip.fare_minor-trip.discount_minor,actor);
          await client.query('INSERT INTO yamu.cash_receipts (trip_id,driver_id,fare_minor,discount_minor) VALUES ($1,$2,$3,$4)', [trip.id, actor.id, trip.fare_minor,trip.discount_minor]);
        }
      }
      return this.snapshot(await this.get(tripId, client), actor);
    });

    // Report PIN failures after the transaction commits the attempt count.
    if (result === 'locked') throw new ConflictException('Pickup PIN locked. Contact dispatch.');
    if (result === 'incorrect') throw new ConflictException('This pickup PIN does not match.');
    return result;
  }
}
