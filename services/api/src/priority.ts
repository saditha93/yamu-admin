import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type { Database } from './database.js';

export type PriorityDb = Database | Pool | PoolClient;

export type PriorityTier = 'Platinum' | 'Gold' | 'Silver' | 'Standard';

export const REVIEW_CATEGORY_TAGS = [
  'clean_vehicle',
  'safe_driving',
  'polite_friendly',
  'on_time',
  'smooth_route',
  'great_ac',
  'late_arrival',
  'cleanliness_issue',
  'route_issue',
  'unsafe_driving',
  'fare_issue',
] as const;

export type ReviewCategoryTag = (typeof REVIEW_CATEGORY_TAGS)[number];

export const POSITIVE_REVIEW_TAGS: readonly ReviewCategoryTag[] = [
  'clean_vehicle',
  'safe_driving',
  'polite_friendly',
  'on_time',
  'smooth_route',
  'great_ac',
];

export const CATEGORY_RATING_KEYS = ['vehicle', 'driving', 'punctuality', 'service'] as const;

export type CategoryRatingKey = (typeof CATEGORY_RATING_KEYS)[number];

export type CategoryRatings = Partial<Record<CategoryRatingKey, number>>;

export type CategoryAverages = Record<CategoryRatingKey, number | null>;

export type DriverBadgeCount = { code: string; count: number };

export type PriorityBreakdown = {
  ratingPoints: number;
  commissionPoints: number;
  reliabilityPoints: number;
};

export type DriverPriority = {
  priorityScore: number;
  tier: PriorityTier;
  bestTripEligible: boolean;
  avgRating: number | null;
  totalRatings: number;
  categoryAverages: CategoryAverages;
  topBadges: DriverBadgeCount[];
  commissionDueMinor: number;
  commissionLimitMinor: number;
  commissionRatio: number;
  verifiedSettlements: number;
  breakdown: PriorityBreakdown;
  nextTierHint: string;
  completedRides: number;
};

export type AdminDriverPriority = {
  driverId: string;
  name: string;
  plate: string;
  vehicle: string;
  tier: PriorityTier;
  priorityScore: number;
  bestTripEligible: boolean;
  avgRating: number | null;
  totalRatings: number;
  categoryAverages: CategoryAverages;
  topBadges: DriverBadgeCount[];
  commissionDueMinor: number;
  commissionLimitMinor: number;
  commissionRatio: number;
  verifiedSettlements: number;
  breakdown: PriorityBreakdown;
  completedRides: number;
};

export type ActiveRideDriverPriority = {
  tier: PriorityTier;
  priorityScore: number;
  bestTripEligible: boolean;
  avgRating: number | null;
  totalRatings: number;
  topBadges: DriverBadgeCount[];
};

const STARTER_RATING_POINTS = 38;
const BEST_TRIP_FARE_MINOR = 150000; // LKR 1,500
const BEST_TRIP_DISTANCE_METERS = 8000; // 8 km

function runQuery<T extends QueryResultRow>(db: PriorityDb, text: string, values?: unknown[]) {
  const client = 'pool' in db ? db.pool : db;
  return client.query<T>(text, values);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function round2(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

function resolveTier(priorityScore: number, commissionRatio: number): PriorityTier {
  if (priorityScore >= 85 && commissionRatio < 0.4) return 'Platinum';
  if (priorityScore >= 70 && commissionRatio < 0.65) return 'Gold';
  if (priorityScore >= 55) return 'Silver';
  return 'Standard';
}

function buildNextTierHint(input: {
  tier: PriorityTier;
  priorityScore: number;
  commissionRatio: number;
  verifiedSettlements: number;
  totalRatings: number;
}): string {
  const { tier, priorityScore, commissionRatio, verifiedSettlements, totalRatings } = input;
  if (tier === 'Platinum') {
    return 'You hold Platinum status with first priority on high-value Best Trips. Keep ratings high and commissions settled on time.';
  }
  if (tier === 'Gold') {
    if (commissionRatio >= 0.4) {
      return 'Settle unpaid cash commission below 40% of the cap to unlock Platinum priority on Best Trips.';
    }
    const need = Math.max(1, 85 - priorityScore);
    if (verifiedSettlements < 3) {
      return `Earn ${need} more priority ${need === 1 ? 'point' : 'points'} with verified commission settlements and high category ratings to reach Platinum.`;
    }
    return `Earn ${need} more priority ${need === 1 ? 'point' : 'points'} through completed rides and 4.5★+ category ratings to reach Platinum.`;
  }
  if (tier === 'Silver') {
    if (commissionRatio >= 0.65) {
      return 'Settle unpaid cash commission below 65% of the cap to unlock Gold tier and Best-Trip dispatch priority.';
    }
    const need = Math.max(1, 70 - priorityScore);
    if (totalRatings < 3) {
      return `Complete rides and collect ${3 - totalRatings} more rider ${3 - totalRatings === 1 ? 'rating' : 'ratings'} (${need} pts needed) to unlock Gold Best-Trip priority.`;
    }
    return `Earn ${need} more priority ${need === 1 ? 'point' : 'points'} with timely commission settlements and strong category ratings to unlock Gold Best-Trip priority.`;
  }
  if (commissionRatio >= 0.65) {
    return 'Settle your unpaid cash commission first to restore Commission Discipline points and climb toward Gold Best-Trip priority.';
  }
  const needSilver = Math.max(1, 55 - priorityScore);
  return `Build ${needSilver} more priority ${needSilver === 1 ? 'point' : 'points'} with clean-vehicle, safe, on-time rides to reach Silver and progress toward Gold Best Trips.`;
}

function computeRatingPoints(
  totalRatings: number,
  avgRating: number | null,
  categoryAverages: CategoryAverages,
): number {
  if (totalRatings < 3 || avgRating == null) return STARTER_RATING_POINTS;
  const subValues = CATEGORY_RATING_KEYS
    .map(key => categoryAverages[key])
    .filter((v): v is number => v != null);
  const subAvg = subValues.length
    ? subValues.reduce((sum, v) => sum + v, 0) / subValues.length
    : avgRating;
  const blended = avgRating * 0.6 + subAvg * 0.4;
  return clamp(Math.round(blended * 10), 0, 50);
}

function computeCommissionPoints(
  commissionRatio: number,
  verifiedSettlements: number,
): number {
  if (commissionRatio >= 1) return 0;

  let cleanBalancePoints: number;
  if (commissionRatio <= 0) {
    cleanBalancePoints = 28;
  } else if (commissionRatio < 0.3) {
    cleanBalancePoints = 28 - (commissionRatio / 0.3) * 3;
  } else if (commissionRatio < 0.65) {
    cleanBalancePoints = 25 - ((commissionRatio - 0.3) / 0.35) * 11;
  } else {
    cleanBalancePoints = 14 - ((commissionRatio - 0.65) / 0.35) * 12;
  }

  const rawSettlementBonus =
    verifiedSettlements >= 3 ? 7 : verifiedSettlements === 2 ? 5 : verifiedSettlements === 1 ? 3 : 0;
  const ratioDampener = commissionRatio <= 0.3
    ? 1
    : Math.max(0, 1 - (commissionRatio - 0.3) / 0.7);
  const settlementBonus = rawSettlementBonus * ratioDampener;

  return clamp(Math.round(cleanBalancePoints + settlementBonus), 0, 35);
}

function computeReliabilityPoints(completedRides: number, recentCompletedRides: number): number {
  const volumePoints = Math.min(10, Math.round((Math.min(Math.max(0, completedRides), 30) / 30) * 10));
  const consistencyPoints = Math.min(5, Math.round((Math.min(Math.max(0, recentCompletedRides), 10) / 10) * 5));
  return clamp(volumePoints + consistencyPoints, 0, 15);
}

export function isBestTrip(trip: {
  fareMinor: number;
  meters?: number | null;
  hasPackage?: boolean;
  categoryName?: string | null;
  dropoff?: string | null;
}): boolean {
  if (trip.fareMinor >= BEST_TRIP_FARE_MINOR) return true;
  if ((trip.meters ?? 0) >= BEST_TRIP_DISTANCE_METERS) return true;
  if (trip.hasPackage) return true;
  const text = `${trip.categoryName ?? ''} ${trip.dropoff ?? ''}`;
  if (/\b(return|round[\s-]?trip|package|outstation|airport)\b/i.test(text)) return true;
  return false;
}

/**
 * Lower score = dispatched earlier.
 * Combines pickup distance (km) with Driver Priority Score (0..100).
 * High-value "Best" trips weight Priority Score and Platinum/Gold eligibility strongly
 * while preserving fast nearby dispatch within the 5 km matching radius.
 */
export function dispatchCompositeScore(
  distanceKm: number,
  priority: Pick<DriverPriority, 'priorityScore' | 'tier' | 'bestTripEligible'>,
  bestTrip: boolean,
): number {
  const priorityWeightKm = bestTrip ? 3.0 : 0.75;
  const priorityBonusKm = (priority.priorityScore / 100) * priorityWeightKm;
  const tierBonusKm = bestTrip
    ? (priority.tier === 'Platinum' ? 0.6 : priority.tier === 'Gold' ? 0.3 : 0)
    : 0;
  return distanceKm - priorityBonusKm - tierBonusKm;
}

export function toActiveRideDriverPriority(priority: DriverPriority): ActiveRideDriverPriority {
  return {
    tier: priority.tier,
    priorityScore: priority.priorityScore,
    bestTripEligible: priority.bestTripEligible,
    avgRating: priority.avgRating,
    totalRatings: priority.totalRatings,
    topBadges: priority.topBadges,
  };
}

export async function computeDriverPriority(
  db: PriorityDb,
  driverIds: string[],
): Promise<Map<string, DriverPriority>> {
  const ids = [...new Set(driverIds.filter(Boolean))];
  const map = new Map<string, DriverPriority>();
  if (!ids.length) return map;

  const meta = (await runQuery<{ limitLkr: number | null; hasCommissionPayments: boolean }>(
    db,
    `SELECT
       (SELECT (config->>'driverCommissionLimitLkr')::int FROM yamu.platform_settings WHERE id = 1) AS "limitLkr",
       (to_regclass('yamu.commission_payments') IS NOT NULL) AS "hasCommissionPayments"`,
  )).rows[0];

  const limitLkr = meta?.limitLkr ?? 1500;
  const commissionLimitMinor = Math.max(0, limitLkr) * 100;
  const hasCommissionPayments = Boolean(meta?.hasCommissionPayments);

  const metricsRows = (await runQuery<{
    driverId: string;
    rawBalanceMinor: number;
    completedRides: number;
    recentCompletedRides: number;
    totalRatings: number;
    avgRating: number | null;
    avgVehicle: number | null;
    avgDriving: number | null;
    avgPunctuality: number | null;
    avgService: number | null;
  }>(
    db,
    `SELECT d.driver_id AS "driverId",
       COALESCE(r.cash_commission, 0)::float8 + COALESCE(e.events_sum, 0)::float8 AS "rawBalanceMinor",
       COALESCE(t.completed_rides, 0)::int AS "completedRides",
       COALESCE(t.recent_completed, 0)::int AS "recentCompletedRides",
       COALESCE(rv.total_ratings, 0)::int AS "totalRatings",
       rv.avg_rating::float8 AS "avgRating",
       rv.avg_vehicle::float8 AS "avgVehicle",
       rv.avg_driving::float8 AS "avgDriving",
       rv.avg_punctuality::float8 AS "avgPunctuality",
       rv.avg_service::float8 AS "avgService"
     FROM unnest($1::uuid[]) AS d(driver_id)
     LEFT JOIN LATERAL (
       SELECT COALESCE(SUM(commission_minor - discount_minor), 0) AS cash_commission
       FROM yamu.cash_receipts WHERE driver_id = d.driver_id
     ) r ON true
     LEFT JOIN LATERAL (
       SELECT COALESCE(SUM(amount_minor), 0) AS events_sum
       FROM yamu.finance_events WHERE driver_id = d.driver_id
     ) e ON true
     LEFT JOIN LATERAL (
       SELECT COUNT(*) FILTER (WHERE status = 'completed') AS completed_rides,
         COUNT(*) FILTER (WHERE status = 'completed' AND updated_at >= now() - interval '30 days') AS recent_completed
       FROM yamu.trips WHERE driver_id = d.driver_id
     ) t ON true
     LEFT JOIN LATERAL (
       SELECT COUNT(v.stars) AS total_ratings,
         AVG(v.stars) AS avg_rating,
         AVG(CASE WHEN (to_jsonb(v)->'category_ratings'->>'vehicle') ~ '^[1-5]$'
           THEN (to_jsonb(v)->'category_ratings'->>'vehicle')::float8 END) AS avg_vehicle,
         AVG(CASE WHEN (to_jsonb(v)->'category_ratings'->>'driving') ~ '^[1-5]$'
           THEN (to_jsonb(v)->'category_ratings'->>'driving')::float8 END) AS avg_driving,
         AVG(CASE WHEN (to_jsonb(v)->'category_ratings'->>'punctuality') ~ '^[1-5]$'
           THEN (to_jsonb(v)->'category_ratings'->>'punctuality')::float8 END) AS avg_punctuality,
         AVG(CASE WHEN (to_jsonb(v)->'category_ratings'->>'service') ~ '^[1-5]$'
           THEN (to_jsonb(v)->'category_ratings'->>'service')::float8 END) AS avg_service
       FROM yamu.reviews v
       JOIN yamu.trips tr ON tr.id = v.trip_id
       WHERE tr.driver_id = d.driver_id
     ) rv ON true`,
    [ids],
  )).rows;

  const badgeRows = (await runQuery<{ driverId: string; code: string; count: number }>(
    db,
    `SELECT t.driver_id AS "driverId", tag.code, COUNT(*)::int AS count
     FROM yamu.reviews v
     JOIN yamu.trips t ON t.id = v.trip_id
     CROSS JOIN LATERAL jsonb_array_elements_text(
       CASE WHEN jsonb_typeof(to_jsonb(v)->'categories') = 'array'
         THEN to_jsonb(v)->'categories' ELSE '[]'::jsonb END
     ) AS tag(code)
     WHERE t.driver_id = ANY($1::uuid[])
       AND tag.code = ANY($2::text[])
     GROUP BY t.driver_id, tag.code
     ORDER BY t.driver_id, count DESC, tag.code ASC`,
    [ids, [...POSITIVE_REVIEW_TAGS]],
  )).rows;

  const settlementRows = (await runQuery<{ driverId: string; verifiedSettlements: number }>(
    db,
    hasCommissionPayments
      ? `SELECT driver_id AS "driverId", COUNT(DISTINCT ref)::int AS "verifiedSettlements"
         FROM (
           SELECT driver_id, reference AS ref
           FROM yamu.commission_payments
           WHERE driver_id = ANY($1::uuid[]) AND status = 'paid'
           UNION ALL
           SELECT driver_id, reference AS ref
           FROM yamu.finance_events
           WHERE driver_id = ANY($1::uuid[]) AND kind = 'settlement'
         ) s
         GROUP BY driver_id`
      : `SELECT driver_id AS "driverId", COUNT(DISTINCT reference)::int AS "verifiedSettlements"
         FROM yamu.finance_events
         WHERE driver_id = ANY($1::uuid[]) AND kind = 'settlement'
         GROUP BY driver_id`,
    [ids],
  )).rows;

  const badgesByDriver = new Map<string, DriverBadgeCount[]>();
  for (const row of badgeRows) {
    const list = badgesByDriver.get(row.driverId) ?? [];
    list.push({ code: row.code, count: Number(row.count) });
    badgesByDriver.set(row.driverId, list);
  }

  const settlementsByDriver = new Map<string, number>();
  for (const row of settlementRows) {
    settlementsByDriver.set(row.driverId, Number(row.verifiedSettlements) || 0);
  }

  for (const row of metricsRows) {
    const avgRating = round2(row.avgRating);
    const totalRatings = Number(row.totalRatings) || 0;
    const categoryAverages: CategoryAverages = {
      vehicle: round2(row.avgVehicle),
      driving: round2(row.avgDriving),
      punctuality: round2(row.avgPunctuality),
      service: round2(row.avgService),
    };
    const commissionDueMinor = Math.max(0, Math.round(Number(row.rawBalanceMinor) || 0));
    const commissionRatio = commissionLimitMinor > 0
      ? Number((commissionDueMinor / commissionLimitMinor).toFixed(4))
      : commissionDueMinor > 0
        ? Number(Math.min(1, commissionDueMinor / 150000).toFixed(4))
        : 0;
    const verifiedSettlements = settlementsByDriver.get(row.driverId) ?? 0;
    const completedRides = Number(row.completedRides) || 0;
    const recentCompletedRides = Number(row.recentCompletedRides) || 0;

    const ratingPoints = computeRatingPoints(totalRatings, avgRating, categoryAverages);
    const commissionPoints = computeCommissionPoints(commissionRatio, verifiedSettlements);
    const reliabilityPoints = computeReliabilityPoints(completedRides, recentCompletedRides);
    const priorityScore = clamp(ratingPoints + commissionPoints + reliabilityPoints, 0, 100);
    const tier = resolveTier(priorityScore, commissionRatio);
    const bestTripEligible = tier === 'Platinum' || tier === 'Gold';

    map.set(row.driverId, {
      priorityScore,
      tier,
      bestTripEligible,
      avgRating,
      totalRatings,
      categoryAverages,
      topBadges: (badgesByDriver.get(row.driverId) ?? []).slice(0, 6),
      commissionDueMinor,
      commissionLimitMinor,
      commissionRatio,
      verifiedSettlements,
      breakdown: {
        ratingPoints,
        commissionPoints,
        reliabilityPoints,
      },
      nextTierHint: buildNextTierHint({
        tier,
        priorityScore,
        commissionRatio,
        verifiedSettlements,
        totalRatings,
      }),
      completedRides,
    });
  }

  return map;
}

export async function listAdminDriverPriority(db: PriorityDb): Promise<AdminDriverPriority[]> {
  const drivers = (await runQuery<{
    driverId: string;
    name: string;
    plate: string | null;
    vehicle: string | null;
  }>(
    db,
    `SELECT a.id AS "driverId", a.display_name AS name, dc.plate, dc.vehicle
     FROM yamu.accounts a
     LEFT JOIN yamu.driver_checks dc ON dc.driver_id = a.id
     WHERE 'driver' = ANY(a.roles) AND a.enabled
     ORDER BY a.display_name ASC
     LIMIT 200`,
  )).rows;

  if (!drivers.length) return [];

  const priorityMap = await computeDriverPriority(
    db,
    drivers.map(d => d.driverId),
  );

  return drivers
    .map(d => {
      const p = priorityMap.get(d.driverId)!;
      return {
        driverId: d.driverId,
        name: d.name,
        plate: d.plate ?? '',
        vehicle: d.vehicle ?? '',
        tier: p.tier,
        priorityScore: p.priorityScore,
        bestTripEligible: p.bestTripEligible,
        avgRating: p.avgRating,
        totalRatings: p.totalRatings,
        categoryAverages: p.categoryAverages,
        topBadges: p.topBadges,
        commissionDueMinor: p.commissionDueMinor,
        commissionLimitMinor: p.commissionLimitMinor,
        commissionRatio: p.commissionRatio,
        verifiedSettlements: p.verifiedSettlements,
        breakdown: p.breakdown,
        completedRides: p.completedRides,
      };
    })
    .sort((a, b) =>
      b.priorityScore - a.priorityScore
      || (b.avgRating ?? 0) - (a.avgRating ?? 0)
      || b.totalRatings - a.totalRatings
      || a.name.localeCompare(b.name),
    );
}
