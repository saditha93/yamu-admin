import { reconcileCommission, reserveBankConfirmation } from './commission-payments.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get,
  Header, Headers, HttpCode, NotFoundException, Param, Post, Query, Req, Res, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { AccountGuard, ActorRequest } from './auth.js';
import { Database } from './database.js';
import { buildLankaQrPayload, lankaQrEnabled, renderLankaQrPngBase64 } from './lankaqr.js';
import {
  buildPayHereFormFields,
  payHereCheckoutEndpoint,
  payHereEnabled, payHereRefundEnabled, payHereRefundToken, requestPayHereRefund,
  renderPayHereAutoSubmitHtml,
  verifyPayHereIpnSignature,
} from './payhere.js';

function stripeBase() {
  return (process.env.STRIPE_API_BASE ?? 'https://api.stripe.com').replace(/\/$/, '');
}

function paypalBase() {
  if (process.env.PAYPAL_API_BASE?.trim()) return process.env.PAYPAL_API_BASE.trim().replace(/\/$/, '');
  return process.env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
}

export function paypalConfigured() {
  return Boolean(process.env.PAYPAL_CLIENT_ID?.trim() && process.env.PAYPAL_CLIENT_SECRET?.trim());
}

export function stripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim());
}

export function activeCardProvider(): 'payhere' | 'paypal' | 'stripe' | null {
  if (payHereEnabled()) return 'payhere';
  if (paypalConfigured()) return 'paypal';
  if (stripeConfigured()) return 'stripe';
  return null;
}

export function stripeCardEnabled() {
  return activeCardProvider() !== null;
}

const FX_TTL_MS = 6 * 60 * 60 * 1000;
let fxCache: { rate: number; fetchedAt: number; source: 'live' | 'fallback' } | null = null;
let fxInFlight: Promise<{ rate: number; source: 'live' | 'override' | 'fallback'; updatedAt: string | null }> | null = null;

async function getLkrPerUsd(db?: Database): Promise<{ rate: number; source: 'live' | 'override' | 'fallback'; updatedAt: string | null }> {
  if (db) {
    try {
      const row = (await db.pool.query<{ v: string | null }>(
        `SELECT config->>'paypalLkrPerUsdOverride' AS v FROM yamu.platform_settings WHERE id = 1`,
      )).rows[0];
      const adminOverride = Number(row?.v);
      if (Number.isFinite(adminOverride) && adminOverride >= 100 && adminOverride <= 1000) {
        return { rate: adminOverride, source: 'override', updatedAt: null };
      }
    } catch { /* fall through to env / live FX */ }
  }
  const manual = Number(process.env.PAYPAL_LKR_PER_USD);
  if (process.env.PAYPAL_LKR_PER_USD?.trim() && Number.isFinite(manual) && manual >= 100 && manual <= 1000) {
    return { rate: manual, source: 'override', updatedAt: null };
  }
  if (fxCache && Date.now() - fxCache.fetchedAt < FX_TTL_MS) {
    return { rate: fxCache.rate, source: fxCache.source, updatedAt: new Date(fxCache.fetchedAt).toISOString() };
  }
  if (fxInFlight) return fxInFlight;
  fxInFlight = (async () => {
    const fxUrl = process.env.FX_RATE_URL?.trim() || 'https://open.er-api.com/v6/latest/USD';
    try {
      const response = await fetch(fxUrl, { signal: AbortSignal.timeout(4000) });
      if (response.ok) {
        const data = await response.json() as { rates?: { LKR?: number } };
        const live = Number(data?.rates?.LKR);
        if (Number.isFinite(live) && live >= 100 && live <= 1000) {
          fxCache = { rate: Number(live.toFixed(2)), fetchedAt: Date.now(), source: 'live' };
          return { rate: fxCache.rate, source: 'live' as const, updatedAt: new Date(fxCache.fetchedAt).toISOString() };
        }
      }
    } catch {
      // Fall back to last cached rate or safe default so checkout is never blocked.
    }
    if (fxCache) {
      return { rate: fxCache.rate, source: 'fallback' as const, updatedAt: new Date(fxCache.fetchedAt).toISOString() };
    }
    return { rate: 300, source: 'fallback' as const, updatedAt: null };
  })().finally(() => { fxInFlight = null; });
  return fxInFlight;
}

function lkrMinorToUsd(amountMinor: number, lkrPerUsd: number) {
  const lkr = amountMinor / 100;
  const usd = Math.max(1, lkr / lkrPerUsd);
  return usd.toFixed(2);
}

async function paypalAccessToken(): Promise<string> {
  const clientId = process.env.PAYPAL_CLIENT_ID?.trim();
  const secret = process.env.PAYPAL_CLIENT_SECRET?.trim();
  if (!clientId || !secret) throw new ConflictException('PayPal is not configured yet.');
  const auth = Buffer.from(`${clientId}:${secret}`).toString('base64');
  const response = await fetch(paypalBase() + '/v1/oauth2/token', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + auth,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(10000),
  });
  const payload = await response.json().catch(() => ({})) as { access_token?: string; error_description?: string };
  if (!response.ok || !payload.access_token) {
    throw new ConflictException(payload.error_description ?? 'PayPal authentication failed.');
  }
  return payload.access_token;
}

async function paypalPost<T>(path: string, body: unknown, requestId?: string): Promise<T> {
  const token = await paypalAccessToken();
  const response = await fetch(paypalBase() + path, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      ...(requestId ? { 'PayPal-Request-Id': requestId } : {}),
    },
    body: body === undefined ? '{}' : JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  const payload = await response.json().catch(() => ({})) as T & { message?: string };
  if (!response.ok) {
    throw new ConflictException(payload.message ?? 'PayPal payment request failed.');
  }
  return payload;
}

async function stripePost<T>(path: string, params: Record<string, string>, idempotencyKey?: string): Promise<T> {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new ConflictException('Stripe card payments are not configured yet.');
  const body = new URLSearchParams(params).toString();
  const response = await fetch(stripeBase() + path, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body,
    signal: AbortSignal.timeout(10000),
  });
  const payload = await response.json().catch(() => ({})) as T & { error?: { message?: string } };
  if (!response.ok) {
    throw new ConflictException(payload.error?.message ?? 'Stripe payment request failed.');
  }
  return payload;
}

export function verifyStripeSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined, secret: string) {
  if (!rawBody || !signatureHeader) return false;
  const parts = Object.fromEntries(
    signatureHeader.split(',').map(item => {
      const idx = item.indexOf('=');
      return idx > 0 ? [item.slice(0, idx).trim(), item.slice(idx + 1).trim()] : ['', ''];
    }),
  );
  const timestamp = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(timestamp) || !v1 || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
    return false;
  }
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody.toString('utf8')}`).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(v1, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

@Controller('v1')
@UseGuards(AccountGuard)
export class PaymentsController {
  constructor(private readonly db: Database) {}
  // A provider call may finish after the rider edits the trip. Lock and
  // recheck the total before making the generated checkout available.
  private async saveCheckout(id:string,method:'card'|'lankaqr',amount:number,sql:string,params:unknown[]){
    await this.db.transaction(async client=>{
      const current=await client.query(`SELECT t.payment_method,t.status,
          coalesce(r.fare_minor,q.fare_minor)+t.waiting_minor-q.discount_minor+coalesce(t.tip_minor,0) AS amount
        FROM yamu.trips t JOIN yamu.quotes q ON q.id=t.quote_id
        LEFT JOIN yamu.route_revisions r ON r.id=t.route_revision_id
        WHERE t.id=$1 FOR UPDATE OF t`,[id]);
      const trip=current.rows[0];
      if(!trip||trip.status==='cancelled'||trip.payment_method!==method||Number(trip.amount)!==amount)
        throw new ConflictException('Ride total changed. Refresh before paying.');
      const result=await client.query(sql,params);
      if(!result.rowCount)throw new ConflictException('This payment is closed.');
    });
  }


  @Get('cards')
  @Header('Cache-Control', 'private, no-store')
  async listCards(@Req() { actor }: ActorRequest) {
    if (actor.role !== 'rider' && actor.role !== 'driver') throw new ForbiddenException();
    return (await this.db.pool.query(
      `SELECT id, purpose, brand, last4, exp_month AS "expMonth", exp_year AS "expYear",
              holder_name AS "holderName", bank_name AS "bankName", is_default AS "isDefault", created_at AS "createdAt"
       FROM yamu.saved_cards
       WHERE account_id = $1
       ORDER BY is_default DESC, created_at DESC LIMIT 10`,
      [actor.id],
    )).rows;
  }

  @Post('cards')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async saveCard(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    if (actor.role !== 'rider' && actor.role !== 'driver') throw new ForbiddenException();
    const parsed = z.strictObject({
      brand: z.enum(['Visa', 'Mastercard', 'Amex', 'Card']),
      last4: z.string().regex(/^[0-9]{4}$/),
      expMonth: z.int().min(1).max(12),
      expYear: z.int().min(2025).max(2060),
      holderName: z.string().trim().min(2).max(80),
      bankName: z.string().trim().max(80).optional(),
      purpose: z.enum(['payment', 'commission_payout']).optional(),
      setDefault: z.boolean().optional(),
    }).safeParse(body);
    if (!parsed.success) throw new BadRequestException('Check the card details and try again.');
    const input = parsed.data;
    const purpose = actor.role === 'driver' ? (input.purpose ?? 'commission_payout') : 'payment';
    return this.db.transaction(async client => {
      const existing = (await client.query<{ c: number }>('SELECT count(*)::int AS c FROM yamu.saved_cards WHERE account_id = $1', [actor.id])).rows[0].c;
      if (existing >= 5) throw new ConflictException('You can save up to 5 cards. Remove one before adding another.');
      const makeDefault = input.setDefault ?? true;
      if (makeDefault) {
        await client.query('UPDATE yamu.saved_cards SET is_default = false WHERE account_id = $1', [actor.id]);
      }
      await client.query(
        `INSERT INTO yamu.saved_cards (account_id, role, purpose, brand, last4, exp_month, exp_year, holder_name, bank_name, is_default)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [actor.id, actor.role, purpose, input.brand, input.last4, input.expMonth, input.expYear, input.holderName, input.bankName ?? '', makeDefault],
      );
      return (await client.query(
        `SELECT id, purpose, brand, last4, exp_month AS "expMonth", exp_year AS "expYear",
                holder_name AS "holderName", bank_name AS "bankName", is_default AS "isDefault", created_at AS "createdAt"
         FROM yamu.saved_cards WHERE account_id = $1 ORDER BY is_default DESC, created_at DESC LIMIT 10`,
        [actor.id],
      )).rows;
    });
  }

  @Post('cards/:id/default')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async setDefaultCard(@Req() { actor }: ActorRequest, @Param('id') rawId: string) {
    if (actor.role !== 'rider' && actor.role !== 'driver') throw new ForbiddenException();
    const id = z.uuid().safeParse(rawId);
    if (!id.success) throw new BadRequestException('Invalid card id.');
    return this.db.transaction(async client => {
      const own = await client.query('SELECT 1 FROM yamu.saved_cards WHERE id = $1 AND account_id = $2', [id.data, actor.id]);
      if (!own.rowCount) throw new NotFoundException('Card not found.');
      await client.query('UPDATE yamu.saved_cards SET is_default = (id = $2) WHERE account_id = $1', [actor.id, id.data]);
      return (await client.query(
        `SELECT id, purpose, brand, last4, exp_month AS "expMonth", exp_year AS "expYear",
                holder_name AS "holderName", bank_name AS "bankName", is_default AS "isDefault", created_at AS "createdAt"
         FROM yamu.saved_cards WHERE account_id = $1 ORDER BY is_default DESC, created_at DESC LIMIT 10`,
        [actor.id],
      )).rows;
    });
  }

  @Post('cards/:id/remove')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async removeCard(@Req() { actor }: ActorRequest, @Param('id') rawId: string) {
    if (actor.role !== 'rider' && actor.role !== 'driver') throw new ForbiddenException();
    const id = z.uuid().safeParse(rawId);
    if (!id.success) throw new BadRequestException('Invalid card id.');
    return this.db.transaction(async client => {
      await client.query('DELETE FROM yamu.saved_cards WHERE id = $1 AND account_id = $2', [id.data, actor.id]);
      const left = (await client.query<{ id: string; isDefault: boolean }>(
        `SELECT id, is_default AS "isDefault" FROM yamu.saved_cards WHERE account_id = $1 ORDER BY created_at DESC`,
        [actor.id],
      )).rows;
      if (left.length > 0 && !left.some(c => c.isDefault)) {
        await client.query('UPDATE yamu.saved_cards SET is_default = true WHERE id = $1', [left[0].id]);
      }
      return (await client.query(
        `SELECT id, purpose, brand, last4, exp_month AS "expMonth", exp_year AS "expYear",
                holder_name AS "holderName", bank_name AS "bankName", is_default AS "isDefault", created_at AS "createdAt"
         FROM yamu.saved_cards WHERE account_id = $1 ORDER BY is_default DESC, created_at DESC LIMIT 10`,
        [actor.id],
      )).rows;
    });
  }

  @Get('payments/config')
  @Header('Cache-Control', 'no-store')
  async config() {
    const provider = activeCardProvider() ?? 'paypal';
    const fx = await getLkrPerUsd(this.db);
    return {
      provider,
      currency: 'LKR',
      settlementCurrency: provider === 'paypal' ? 'USD' : 'LKR',
      lkrPerUsd: fx.rate,
      fxSource: fx.source,
      fxUpdatedAt: fx.updatedAt,
      cardEnabled: activeCardProvider() !== null,
      lankaQrEnabled: lankaQrEnabled(),
    };
  }

  @Post('payments/trips/:id/lankaqr')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async createLankaQr(@Req() { actor }: ActorRequest, @Param('id') rawId: string) {
    if (!lankaQrEnabled()) {
      throw new ConflictException('LankaQR is currently unavailable. Choose another payment method.');
    }
    const id = z.uuid().safeParse(rawId);
    if (!id.success) throw new BadRequestException('Invalid ride id.');
    const trip = (await this.db.pool.query<{
      id: string; rider_id: string; driver_id: string | null; status: string; payment_method: string;
      fare_minor: number; tip_minor: number;
    }>(
      `SELECT t.id, t.rider_id, t.driver_id, t.status, t.payment_method,
              GREATEST(0, COALESCE(rev.fare_minor, q.fare_minor) + t.waiting_minor - q.discount_minor)::int AS fare_minor,
              COALESCE(t.tip_minor, 0)::int AS tip_minor
       FROM yamu.trips t
       JOIN yamu.quotes q ON q.id = t.quote_id
       LEFT JOIN yamu.route_revisions rev ON rev.id = t.route_revision_id
       WHERE t.id = $1`, [id.data],
    )).rows[0];
    if (!trip || (actor.role !== 'dispatcher' && actor.id !== trip.rider_id && actor.id !== trip.driver_id)) {
      throw new NotFoundException('Ride not found.');
    }
    if (trip.status === 'cancelled') throw new ConflictException('Cannot pay for a cancelled ride.');
    if(trip.payment_method!=='lankaqr')throw new ConflictException('Select LankaQR first.');
    const amountMinor = trip.fare_minor + trip.tip_minor;
    if (amountMinor < 100) throw new ConflictException('Invalid ride fare for LankaQR.');

    const reference = 'YAMU-' + trip.id.replace(/-/g, '').slice(0, 15).toUpperCase();
    const merchantName = (process.env.LANKAQR_MERCHANT_NAME ?? 'Yamu Taxi').trim();
    const qrPayload = buildLankaQrPayload({ amountMinor, reference });
    const qrImageBase64 = await renderLankaQrPngBase64(qrPayload);

    await this.saveCheckout(trip.id,'lankaqr',amountMinor,
      `INSERT INTO yamu.trip_payments (trip_id, rider_id, provider, session_id, amount_minor, currency, status, qr_payload, updated_at)
       VALUES ($1, $2, 'lankaqr', $3, $4, 'LKR', 'pending', $5, clock_timestamp())
       ON CONFLICT (trip_id) DO UPDATE SET
         provider = CASE WHEN yamu.trip_payments.status = 'paid' THEN yamu.trip_payments.provider ELSE 'lankaqr' END,
         session_id = CASE WHEN yamu.trip_payments.status = 'paid' THEN yamu.trip_payments.session_id ELSE EXCLUDED.session_id END,
         amount_minor = CASE WHEN yamu.trip_payments.status = 'paid' THEN yamu.trip_payments.amount_minor ELSE EXCLUDED.amount_minor END,
         qr_payload = CASE WHEN yamu.trip_payments.status = 'paid' THEN yamu.trip_payments.qr_payload ELSE EXCLUDED.qr_payload END,
         status='pending',updated_at = clock_timestamp()
       WHERE yamu.trip_payments.status IN ('failed','pending')
       RETURNING status`,
      [trip.id, trip.rider_id, reference, amountMinor, qrPayload],
    );
    return {
      provider: 'lankaqr',
      tripId: trip.id,
      reference,
      amountMinor,
      currency: 'LKR',
      merchantName,
      qrPayload,
      qrImageBase64,
      status: 'pending',
    };
  }

  @Post('payments/trips/:id/lankaqr/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async confirmLankaQr(@Req() { actor }: ActorRequest, @Param('id') rawId: string, @Body() body: unknown) {
    const id = z.uuid().safeParse(rawId);
    if (!id.success) throw new BadRequestException('Invalid ride id.');
    const parsed = z.strictObject({ bankReference: z.string().trim().max(120).optional() }).safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException('Invalid confirmation details.');
    const trip = (await this.db.pool.query<{ id: string; driver_id: string | null }>(
      'SELECT id, driver_id FROM yamu.trips WHERE id = $1', [id.data],
    )).rows[0];
    if (!trip || (actor.role !== 'dispatcher' && actor.id !== trip.driver_id)) {
      throw new ForbiddenException('Only the assigned driver or dispatch can confirm LankaQR receipt.');
    }
    const paid=await this.db.pool.query(
      `SELECT status,paid_at AS "paidAt" FROM yamu.trip_payments WHERE trip_id=$1 AND provider='lankaqr' AND status='paid'`,[trip.id]);
    if(!paid.rowCount)throw new ConflictException('Waiting for bank confirmation.');
    return {tripId:trip.id,...paid.rows[0]};
  }

  @Get('payments/trips/:id')
  @Header('Cache-Control', 'no-store')
  async status(@Req() { actor }: ActorRequest, @Param('id') rawId: string) {
    const id = z.uuid().safeParse(rawId);
    if (!id.success) throw new BadRequestException('Invalid ride id.');
    const trip = (await this.db.pool.query<{ rider_id: string; driver_id: string | null; payment_method: string }>(
      'SELECT rider_id, driver_id, payment_method FROM yamu.trips WHERE id = $1', [id.data],
    )).rows[0];
    if (!trip || (actor.role !== 'dispatcher' && actor.id !== trip.rider_id && actor.id !== trip.driver_id)) {
      throw new NotFoundException('Ride not found.');
    }
    const payment = (await this.db.pool.query(
      `SELECT trip_id AS "tripId", provider, session_id AS "sessionId", payment_intent_id AS "paymentIntentId",
              amount_minor AS "amountMinor", currency, settled_currency AS "settledCurrency",
              settled_amount::float8 AS "settledAmount", status, checkout_url AS "checkoutUrl",
              paid_at AS "paidAt", refunded_at AS "refundedAt", refund_id AS "refundId"
       FROM yamu.trip_payments WHERE trip_id = $1`, [id.data],
    )).rows[0];
    return { paymentMethod: trip.payment_method, payment: payment ?? null };
  }

  @Post('payments/trips/:id/checkout')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async createCheckout(@Req() { actor }: ActorRequest, @Param('id') rawId: string) {
    if (actor.role !== 'rider') throw new ForbiddenException('Only riders can pay for a ride.');
    const provider = activeCardProvider();
    if (!provider) throw new ConflictException('Online card / PayPal payments are not configured yet.');
    const id = z.uuid().safeParse(rawId);
    if (!id.success) throw new BadRequestException('Invalid ride id.');

    const trip = (await this.db.pool.query<{
      id: string; rider_id: string; status: string; payment_method: string;
      fare_minor: number; discount_minor: number; waiting_minor: number; tip_minor: number;
      pickup: string; dropoff: string; version: number;
    }>(
      `SELECT t.id, t.rider_id, t.status, t.payment_method,
              coalesce(rev.fare_minor, q.fare_minor) AS fare_minor,
              q.discount_minor, t.waiting_minor, t.tip_minor,
              q.pickup, coalesce(rev.dropoff, q.dropoff) AS dropoff, t.version
       FROM yamu.trips t
       JOIN yamu.quotes q ON q.id = t.quote_id
       LEFT JOIN yamu.route_revisions rev ON rev.id = t.route_revision_id
       WHERE t.id = $1 AND t.rider_id = $2`, [id.data, actor.id],
    )).rows[0];
    if (!trip) throw new NotFoundException('Ride not found.');
    if (trip.payment_method !== 'card') throw new ConflictException('This ride is set to cash payment.');
    if (trip.status === 'cancelled') throw new ConflictException('Cancelled rides cannot be paid.');

    const amountMinor=trip.fare_minor-trip.discount_minor+trip.waiting_minor+(trip.tip_minor??0);
    if(amountMinor<100)throw new ConflictException('Ride total is below the minimum card payment.');

    const existing = (await this.db.pool.query<{
      provider: string; session_id: string; checkout_url: string; status: string; amount_minor: number; currency: string;
      settled_currency: string | null; settled_amount: string | null;
    }>(
      `SELECT provider, session_id, checkout_url, status, amount_minor, currency, settled_currency, settled_amount
       FROM yamu.trip_payments WHERE trip_id = $1`, [trip.id],
    )).rows[0];
    if(existing?.status==='refunded')throw new ConflictException('This ride has been refunded.');
    if (existing?.status === 'paid') {
      return {
        provider: existing.provider, sessionId: existing.session_id, checkoutUrl: existing.checkout_url,
        status: 'paid', amountMinor: existing.amount_minor, currency: existing.currency,
        settledCurrency: existing.settled_currency, settledAmount: existing.settled_amount ? Number(existing.settled_amount) : undefined,
      };
    }
    if (existing?.status === 'pending' && existing.provider === provider && existing.amount_minor === amountMinor && existing.checkout_url) {
      return {
        provider: existing.provider, sessionId: existing.session_id, checkoutUrl: existing.checkout_url,
        status: 'pending', amountMinor: existing.amount_minor, currency: existing.currency,
        settledCurrency: existing.settled_currency, settledAmount: existing.settled_amount ? Number(existing.settled_amount) : undefined,
      };
    }

    const returnBase = (process.env.PAYMENT_RETURN_URL ?? process.env.STRIPE_RETURN_URL ?? 'https://downloads.yamu.taxi').replace(/\/$/, '');

    if (provider === 'payhere') {
      const apiPublic = (process.env.PUBLIC_API_URL ?? 'https://api-staging.yamu.taxi').replace(/\/$/, '');
      const acct = (await this.db.pool.query<{ display_name: string | null; phone_e164: string | null }>(
        'SELECT display_name, phone_e164 FROM yamu.accounts WHERE id = $1',
        [actor.id],
      )).rows[0];
      const fullName = (acct?.display_name ?? 'Yamu Rider').trim();
      const [firstName, ...rest] = fullName.split(/\s+/);
      const lastName = rest.join(' ') || 'Rider';
      const orderId = `YAMU-${trip.id.replace(/-/g, '').slice(0, 10).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
      const fields = buildPayHereFormFields({
        orderId,
        amountMinor,
        items: `Yamu Taxi: ${trip.pickup} to ${trip.dropoff}`,
        firstName,
        lastName,
        email: 'rider@yamu.taxi',
        phone: acct?.phone_e164 || '+94770000000',
        returnUrl: `${apiPublic}/v1/payments/payhere/return?order_id=${encodeURIComponent(orderId)}`,
        cancelUrl: `${apiPublic}/v1/payments/payhere/cancel?order_id=${encodeURIComponent(orderId)}`,
        notifyUrl: `${apiPublic}/v1/webhooks/payhere`,
      });
      const checkoutUrl = `${apiPublic}/v1/payments/payhere/redirect/${encodeURIComponent(orderId)}`;
      await this.saveCheckout(trip.id,'card',amountMinor,
        `INSERT INTO yamu.trip_payments (trip_id, rider_id, provider, session_id, amount_minor, currency, settled_currency, settled_amount, status, checkout_url, payhere_payload)
         VALUES ($1, $2, 'payhere', $3, $4, 'LKR', 'LKR', $5, 'pending', $6, $7::jsonb)
         ON CONFLICT (trip_id) DO UPDATE
           SET provider = 'payhere',
               session_id = EXCLUDED.session_id,
               amount_minor = EXCLUDED.amount_minor,
               currency = 'LKR',
               settled_currency = 'LKR',
               settled_amount = EXCLUDED.settled_amount,
               status = 'pending',
               checkout_url = EXCLUDED.checkout_url,
               payhere_payload = EXCLUDED.payhere_payload,
               updated_at = clock_timestamp()
          WHERE yamu.trip_payments.status IN ('pending','failed')`,
        [trip.id, actor.id, orderId, amountMinor, Number((amountMinor / 100).toFixed(2)), checkoutUrl, JSON.stringify(fields)],
      );
      return {
        provider: 'payhere',
        sessionId: orderId,
        checkoutUrl,
        status: 'pending',
        amountMinor,
        currency: 'LKR',
        settledCurrency: 'LKR',
        settledAmount: Number((amountMinor / 100).toFixed(2)),
      };
    }

    if (provider === 'paypal') {
      const apiPublic = (process.env.PUBLIC_API_URL ?? 'https://api-staging.yamu.taxi').replace(/\/$/, '');
      const fx = await getLkrPerUsd(this.db);
      const usdValue = lkrMinorToUsd(amountMinor, fx.rate);
      const order = await paypalPost<{
        id: string; status: string; links?: { rel: string; href: string }[];
      }>(
        '/v2/checkout/orders',
        {
          intent: 'CAPTURE',
          purchase_units: [{
            reference_id: trip.id,
            custom_id: trip.id,
            description: `Yamu Ride · ${trip.pickup.slice(0, 32)} to ${trip.dropoff.slice(0, 32)}`,
            amount: { currency_code: 'USD', value: usdValue },
          }],
          application_context: {
            brand_name: 'Yamu Taxi',
            landing_page: 'BILLING',
            shipping_preference: 'NO_SHIPPING',
            user_action: 'PAY_NOW',
            return_url: `${apiPublic}/v1/payments/paypal/return?tripId=${trip.id}`,
            cancel_url: `${returnBase}/?payment=cancelled&tripId=${trip.id}`,
          },
        },
        `yamu-pp-${trip.id}-${amountMinor}-${trip.version}`,
      );
      const approveUrl = order.links?.find(l => l.rel === 'approve' || l.rel === 'payer-action')?.href;
      if (!approveUrl) throw new ConflictException('PayPal did not return a checkout link.');

      await this.saveCheckout(trip.id,'card',amountMinor,
        `INSERT INTO yamu.trip_payments (trip_id, rider_id, provider, session_id, amount_minor, currency, settled_currency, settled_amount, status, checkout_url, updated_at)
         VALUES ($1, $2, 'paypal', $3, $4, 'LKR', 'USD', $5, 'pending', $6, clock_timestamp())
         ON CONFLICT (trip_id) DO UPDATE
           SET provider = 'paypal',
               session_id = EXCLUDED.session_id,
               amount_minor = EXCLUDED.amount_minor,
               settled_currency = 'USD',
               settled_amount = EXCLUDED.settled_amount,
               status = 'pending',
               checkout_url = EXCLUDED.checkout_url,
               updated_at = clock_timestamp()
         WHERE yamu.trip_payments.status IN ('pending','failed')`,
        [trip.id, actor.id, order.id, amountMinor, usdValue, approveUrl],
      );

      return {
        provider: 'paypal', sessionId: order.id, checkoutUrl: approveUrl,
        status: 'pending', amountMinor, currency: 'LKR', settledCurrency: 'USD', settledAmount: Number(usdValue),
      };
    }

    const session = await stripePost<{ id: string; url: string; payment_intent?: string }>(
      '/v1/checkout/sessions',
      {
        mode: 'payment',
        'payment_method_types[0]': 'card',
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][currency]': 'lkr',
        'line_items[0][price_data][unit_amount]': String(amountMinor),
        'line_items[0][price_data][product_data][name]': `Yamu Ride · ${trip.pickup.slice(0, 32)} → ${trip.dropoff.slice(0, 32)}`,
        'metadata[tripId]': trip.id,
        'metadata[riderId]': actor.id,
        success_url: `${returnBase}/?payment=success&tripId=${trip.id}`,
        cancel_url: `${returnBase}/?payment=cancelled&tripId=${trip.id}`,
      },
      `yamu-checkout-${trip.id}-${amountMinor}-${trip.version}`,
    );

    await this.saveCheckout(trip.id,'card',amountMinor,
      `INSERT INTO yamu.trip_payments (trip_id, rider_id, provider, session_id, payment_intent_id, amount_minor, currency, settled_currency, settled_amount, status, checkout_url, updated_at)
       VALUES ($1, $2, 'stripe', $3, $4, $5, 'LKR', 'LKR', $6, 'pending', $7, clock_timestamp())
       ON CONFLICT (trip_id) DO UPDATE
         SET provider = 'stripe',
             session_id = EXCLUDED.session_id,
             payment_intent_id = COALESCE(EXCLUDED.payment_intent_id, yamu.trip_payments.payment_intent_id),
             amount_minor = EXCLUDED.amount_minor,
             settled_currency = 'LKR',
             settled_amount = EXCLUDED.settled_amount,
             status = 'pending',
             checkout_url = EXCLUDED.checkout_url,
             updated_at = clock_timestamp()
       WHERE yamu.trip_payments.status IN ('pending','failed')`,
      [trip.id, actor.id, session.id, session.payment_intent ?? null, amountMinor, (amountMinor / 100).toFixed(2), session.url],
    );

    return { provider: 'stripe', sessionId: session.id, checkoutUrl: session.url, status: 'pending', amountMinor, currency: 'LKR' };
  }

  @Post('admin/payments/trips/:id/refund')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async refund(@Req() { actor }: ActorRequest, @Param('id') rawId: string) {
    if (actor.role !== 'dispatcher') throw new ForbiddenException('Dispatcher access required.');
    const id = z.uuid().safeParse(rawId);
    if (!id.success) throw new BadRequestException('Invalid ride id.');

    const payment = (await this.db.pool.query<{
      trip_id: string; rider_id: string; provider: string; payment_intent_id: string | null; status: string; amount_minor: number; refund_id: string | null; reversal_reason:string|null;
    }>(
      'SELECT trip_id, rider_id, provider, payment_intent_id, status, amount_minor, refund_id,reversal_reason FROM yamu.trip_payments WHERE trip_id = $1',
      [id.data],
    )).rows[0];
    if (!payment) throw new NotFoundException('No online payment found for this ride.');
    if(payment.reversal_reason==='chargeback')throw new ConflictException('Payment already reversed by the bank.');
    if (payment.status === 'refunded') return { status: 'refunded', refundId: payment.refund_id };
    if (payment.status !== 'paid' || !payment.payment_intent_id) {
      throw new ConflictException('Only settled online payments can be refunded.');
    }

    let refundId: string;
    let actionName: string;
    if(payment.provider==='payhere' && payHereRefundEnabled()){
      const token=await payHereRefundToken().catch(()=>{throw new ServiceUnavailableException('Refund authorization unavailable.');});
      const claim=await this.db.pool.query(
        `UPDATE yamu.trip_payments SET refund_started_at=clock_timestamp()
         WHERE trip_id=$1 AND provider='payhere' AND status='paid' AND payment_intent_id=$2
         AND refund_started_at IS NULL RETURNING trip_id`,[payment.trip_id,payment.payment_intent_id]);
      if(!claim.rowCount)throw new ConflictException('Refund already requested. Check the provider before retrying.');
      const reference=await requestPayHereRefund(token,payment.payment_intent_id).catch(()=>{
        throw new ServiceUnavailableException('Refund outcome unknown. Reconcile with provider before retrying.');
      });
      if(!reference){
        await this.db.pool.query("UPDATE yamu.trip_payments SET refund_started_at=NULL WHERE trip_id=$1 AND status='paid'",[payment.trip_id]);
        throw new ConflictException('Refund declined by payment provider.');
      }
      refundId=reference;
      actionName='payhere_refund';
    } else if (payment.provider === 'paypal') {
      const refunded = await paypalPost<{ id: string; status: string }>(
        `/v2/payments/captures/${encodeURIComponent(payment.payment_intent_id)}/refund`,
        {},
        `yamu-pp-refund-${payment.trip_id}`,
      );
      refundId = refunded.id;
      actionName = 'paypal_refund';
      if(refunded.status!=='COMPLETED'||!refundId)throw new ConflictException('Refund is awaiting provider confirmation.');
    } else if(payment.provider==='stripe') {
      const refunded = await stripePost<{ id: string; status: string }>(
        '/v1/refunds',
        { payment_intent: payment.payment_intent_id },
        `yamu-refund-${payment.trip_id}`,
      );
      refundId = refunded.id;
      actionName = 'stripe_refund';
      if(refunded.status!=='succeeded'||!refundId)throw new ConflictException('Refund is awaiting provider confirmation.');
    } else {
      throw new ConflictException('Use the original payment provider to process this refund. No refund has been issued.');
    }

    await this.db.transaction(async client => {
      const changed=await client.query(
        `UPDATE yamu.trip_payments
         SET status = 'refunded', refund_id = $2, refunded_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE trip_id = $1 AND status='paid' AND provider=$3 AND payment_intent_id=$4`,
        [payment.trip_id, refundId,payment.provider,payment.payment_intent_id],
      );
      if(!changed.rowCount)return;
      await client.query(
        `INSERT INTO yamu.staff_access_events (actor_id, target_id, action, detail)
         VALUES ($1, $2, $3, $4)`,
        [actor.id, payment.rider_id, actionName, `Refunded LKR ${(payment.amount_minor / 100).toFixed(2)} for trip ${payment.trip_id.slice(0, 8)} (${refundId})`],
      );
    });

    return { status: 'refunded', refundId };
  }
}

@Controller('v1/payments/paypal')
export class PayPalCallbackController {
  constructor(private readonly db: Database) {}

  @Get('return')
  async captureOnReturn(
    @Query('token') token: string | undefined,
    @Query('tripId') tripId: string | undefined,
    @Res() res: { redirect: (status: number, url: string) => void },
  ) {
    const returnBase = (process.env.PAYMENT_RETURN_URL ?? 'https://downloads.yamu.taxi').replace(/\/$/, '');
    const safeTrip = z.uuid().safeParse(tripId).success ? tripId : '';
    if (!token || !/^[A-Z0-9_-]{8,64}$/i.test(token)) {
      res.redirect(302, `${returnBase}/?payment=error&tripId=${safeTrip}`);
      return;
    }
    const existing = (await this.db.pool.query<{ trip_id: string; status: string }>(
      `SELECT trip_id,status FROM yamu.trip_payments WHERE provider='paypal' AND status IN ('pending','paid') AND session_id=$1`, [token],
    )).rows[0];
    if (!existing) {
      res.redirect(302, `${returnBase}/?payment=error&tripId=${safeTrip}`);
      return;
    }
    if (existing.status === 'paid') {
      res.redirect(302, `${returnBase}/?payment=success&tripId=${existing.trip_id}`);
      return;
    }
    try {
      const captured = await paypalPost<{
        id: string;
        status: string;
        purchase_units?: { payments?: { captures?: { id: string; status: string }[] } }[];
      }>(`/v2/checkout/orders/${encodeURIComponent(token)}/capture`, {}, `yamu-pp-cap-${token}`);
      const capture = captured.purchase_units?.[0]?.payments?.captures?.[0];
      if (captured.status === 'COMPLETED' || capture?.status === 'COMPLETED') {
        await this.db.pool.query(
          `UPDATE yamu.trip_payments
           SET status = 'paid',
               payment_intent_id = COALESCE($2, payment_intent_id),
               paid_at = COALESCE(paid_at, clock_timestamp()),
               updated_at = clock_timestamp()
           WHERE provider='paypal' AND status='pending' AND session_id = $1`,
          [token, capture?.id ?? captured.id],
        );
        res.redirect(302, `${returnBase}/?payment=success&tripId=${existing.trip_id}`);
        return;
      }
      res.redirect(302, `${returnBase}/?payment=pending&tripId=${existing.trip_id}`);
    } catch {
      res.redirect(302, `${returnBase}/?payment=error&tripId=${existing.trip_id}`);
    }
  }
}

@Controller('v1/webhooks')
export class StripeWebhookController {
  constructor(private readonly db: Database) {}

  @Post('stripe')
  @HttpCode(200)
  async handleStripe(
    @Req() req: { rawBody?: Buffer; body?: unknown },
    @Headers('stripe-signature') signature: string | undefined,
  ) {
    const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!secret) throw new ConflictException('Stripe webhook secret is not configured.');
    if (!verifyStripeSignature(req.rawBody, signature, secret)) {
      throw new BadRequestException('Invalid Stripe webhook signature.');
    }

    const event = req.body as {
      type?: string;
      data?: { object?: { id?: string; payment_intent?: string; metadata?: { tripId?: string }; refunds?: { data?: { id?: string }[] } } };
    };
    const obj = event?.data?.object;
    if (!event?.type || !obj) return { received: true };

    if (event.type === 'checkout.session.completed' && obj.id) {
      await this.db.pool.query(
        `UPDATE yamu.trip_payments
         SET status = 'paid',
             payment_intent_id = COALESCE($2, payment_intent_id),
             paid_at = COALESCE(paid_at, clock_timestamp()),
             updated_at = clock_timestamp()
         WHERE provider='stripe' AND status='pending' AND session_id=$1 AND ($3::uuid IS NULL OR trip_id=$3::uuid)`,
        [obj.id, obj.payment_intent ?? null, obj.metadata?.tripId ?? null],
      );
    } else if (event.type === 'checkout.session.expired' && obj.id) {
      await this.db.pool.query(
        `UPDATE yamu.trip_payments
         SET status = 'failed', updated_at = clock_timestamp()
         WHERE provider='stripe' AND session_id = $1 AND status = 'pending'`,
        [obj.id],
      );
    } else if (event.type === 'charge.refunded' && obj.payment_intent) {
      await this.db.pool.query(
        `UPDATE yamu.trip_payments
         SET status = 'refunded',
             refund_id = COALESCE($2, refund_id),
             refunded_at = COALESCE(refunded_at, clock_timestamp()),
             updated_at = clock_timestamp()
         WHERE provider='stripe' AND status='paid' AND payment_intent_id = $1`,
        [obj.payment_intent, obj.refunds?.data?.[0]?.id ?? null],
      );
    }

    return { received: true };
  }

  @Post('paypal')
  @HttpCode(200)
  async handlePayPal(
    @Req() req: { body?: unknown },
    @Headers() headers: Record<string, string | undefined>,
  ) {
    const webhookId = process.env.PAYPAL_WEBHOOK_ID?.trim();
    if (!webhookId) throw new ConflictException('PayPal webhook ID is not configured.');

    const verified = await paypalPost<{ verification_status?: string }>(
      '/v1/notifications/verify-webhook-signature',
      {
        auth_algo: headers['paypal-auth-algo'] ?? '',
        cert_url: headers['paypal-cert-url'] ?? '',
        transmission_id: headers['paypal-transmission-id'] ?? '',
        transmission_sig: headers['paypal-transmission-sig'] ?? '',
        transmission_time: headers['paypal-transmission-time'] ?? '',
        webhook_id: webhookId,
        webhook_event: req.body,
      },
    );
    if (verified.verification_status !== 'SUCCESS') {
      throw new BadRequestException('Invalid PayPal webhook signature.');
    }

    const event = req.body as {
      event_type?: string;
      resource?: { id?: string; custom_id?: string; supplementary_data?: { related_ids?: { order_id?: string; capture_id?: string } } };
    };
    const resource = event?.resource;
    if (!event?.event_type || !resource) return { received: true };

    if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
      const orderId = resource.supplementary_data?.related_ids?.order_id ?? null;
      const tripId = z.uuid().safeParse(resource.custom_id).success ? resource.custom_id : null;
      await this.db.pool.query(
        `UPDATE yamu.trip_payments
         SET status = 'paid',
             payment_intent_id = COALESCE($1, payment_intent_id),
             paid_at = COALESCE(paid_at, clock_timestamp()),
             updated_at = clock_timestamp()
         WHERE provider='paypal' AND status='pending' AND session_id=$2 AND ($3::uuid IS NULL OR trip_id=$3)`,
        [resource.id ?? null, orderId, tripId],
      );
    } else if (event.event_type === 'PAYMENT.CAPTURE.REFUNDED') {
      const captureId = resource.supplementary_data?.related_ids?.capture_id ?? resource.id ?? null;
      await this.db.pool.query(
        `UPDATE yamu.trip_payments
         SET status = 'refunded',
             refund_id = COALESCE($2, refund_id),
             refunded_at = COALESCE(refunded_at, clock_timestamp()),
             updated_at = clock_timestamp()
         WHERE provider='paypal' AND status='paid' AND payment_intent_id = $1`,
        [captureId, resource.id ?? null],
      );
    }

    return { received: true };
  }
}

@Controller('v1/webhooks/lankaqr')
export class LankaQrWebhookController {
  constructor(private readonly db: Database) {}

  @Post()
  @HttpCode(200)
  async handle(
    @Req() req: { rawBody?: Buffer; body?: unknown },
    @Headers('x-lankaqr-signature') signature?: string,
  ) {
    const secret = process.env.LANKAQR_WEBHOOK_SECRET?.trim();
    if (!secret) throw new ServiceUnavailableException('LankaQR webhook is not configured.');
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    const expected = createHmac('sha256', secret).update(raw).digest('hex');
    const provided = (signature ?? '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(provided) || provided.length !== expected.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(provided))) {
      throw new BadRequestException('Invalid LankaQR webhook signature.');
    }
    const parsed=z.object({
      status:z.string(),reference:z.string().trim().min(1).max(20),
      transactionId:z.string().trim().min(1).max(128),tripId:z.uuid().optional(),
      amountMinor:z.int().positive().max(2147483647),currency:z.literal('LKR')
    }).safeParse(req.body);
    if(!parsed.success)throw new BadRequestException('Missing bank payment details.');
    const {status,reference,transactionId,tripId,amountMinor}=parsed.data;
    if(!['PAID','SUCCESS'].includes(status.toUpperCase()))return {received:true};
    if(!lankaQrEnabled())throw new ServiceUnavailableException('Bank integration is unavailable.');
    if(reference.startsWith('COM-')){
      if(tripId)throw new BadRequestException('Unexpected trip for commission.');
      await reconcileCommission(this.db,'lankaqr',reference,amountMinor,transactionId,'paid');
    }else{
      await this.db.transaction(async client=>{
        const trip=(await client.query(
          `SELECT tp.trip_id,tp.status,tp.payment_intent_id FROM yamu.trip_payments tp
           JOIN yamu.trips t ON t.id=tp.trip_id
           WHERE tp.provider='lankaqr' AND tp.session_id=$1 AND tp.amount_minor=$2
           AND ($3::uuid IS NULL OR tp.trip_id=$3) AND t.payment_method='lankaqr' AND t.status<>'cancelled'
           FOR UPDATE OF tp`,[reference,amountMinor,tripId??null])).rows[0];
        if(trip?.status==='paid' && trip.payment_intent_id===transactionId)return;
        if(trip?.status!=='pending')throw new ConflictException('No matching pending payment.');
        await reserveBankConfirmation(client,transactionId,reference,amountMinor);
        await client.query(
          `UPDATE yamu.trip_payments SET status='paid',payment_intent_id=$2,paid_at=now(),updated_at=now()
           WHERE trip_id=$1`,[trip.trip_id,transactionId]);
      });
    }
    return { received: true };
  }
}

@Controller('v1')
export class PayHereCallbackController {
  constructor(private readonly db: Database) {}

  @Get('payments/payhere/redirect/:orderId')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async redirectForm(@Param('orderId') orderId: string, @Res() res: { status: (c: number) => { send: (b: string) => void } }) {
    if (!payHereEnabled()) {
      res.status(503).send('<h1>PayHere is not configured yet.</h1>');
      return;
    }
    if(orderId.startsWith('COM-')){
      const order=(await this.db.pool.query(
        `SELECT c.amount_minor,a.display_name,a.phone_e164 FROM yamu.commission_payments c
         JOIN yamu.accounts a ON a.id=c.driver_id WHERE c.reference=$1 AND c.provider='payhere'
         AND c.status='pending' AND c.created_at>now()-interval '15 minutes'`,[orderId])).rows[0];
      const base=process.env.PUBLIC_API_URL?.replace(/\/$/,'');
      if(!order||!base)throw new NotFoundException('Commission checkout unavailable.');
      const fields=buildPayHereFormFields({orderId,amountMinor:order.amount_minor,items:'Yamu driver commission',
        firstName:order.display_name,lastName:'Driver',phone:order.phone_e164??'',email:'payments@yamu.taxi',
        returnUrl:base+'/v1/payments/payhere/return',cancelUrl:base+'/v1/payments/payhere/cancel',
        notifyUrl:base+'/v1/webhooks/payhere'});
      res.status(200).send(renderPayHereAutoSubmitHtml(payHereCheckoutEndpoint(),fields));
      return;
    }
    const row = (await this.db.pool.query<{ payhere_payload: Record<string, string> | null }>(
      `SELECT payhere_payload FROM yamu.trip_payments WHERE provider = 'payhere' AND session_id = $1 AND status = 'pending'`,
      [orderId],
    )).rows[0];
    if (!row?.payhere_payload) {
      res.status(404).send('<h1>Payment session not found or already completed.</h1>');
      return;
    }
    res.status(200).send(renderPayHereAutoSubmitHtml(payHereCheckoutEndpoint(), row.payhere_payload));
  }

  @Get('payments/payhere/return')
  @Header('Content-Type', 'text/html; charset=utf-8')
  returnPage() {
    return `<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Payment Complete · Yamu</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#FBF8F3;font-family:sans-serif;color:#0F3D3E;"><div style="background:#fff;padding:28px;border-radius:20px;text-align:center;max-width:340px;box-shadow:0 8px 24px rgba(15,61,62,.1);"><h2>Check payment status</h2><p style="color:#536761;">Return to Yamu to check your payment once the bank confirms it.</p></div></body></html>`;
  }

  @Get('payments/payhere/cancel')
  @Header('Content-Type', 'text/html; charset=utf-8')
  cancelPage() {
    return `<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Payment Cancelled · Yamu</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#FBF8F3;font-family:sans-serif;color:#0F3D3E;"><div style="background:#fff;padding:28px;border-radius:20px;text-align:center;max-width:340px;box-shadow:0 8px 24px rgba(15,61,62,.1);"><h2>Payment cancelled</h2><p style="color:#536761;">No charge was made. Return to the Yamu app to retry or switch to Cash.</p></div></body></html>`;
  }

  @Post('webhooks/payhere')
  @HttpCode(200)
  async ipn(@Body() body: Record<string, string>) {
    if (!payHereEnabled()) throw new ServiceUnavailableException('PayHere is not configured.');
    const merchantId = String(body?.merchant_id ?? '');
    const orderId = String(body?.order_id ?? '');
    const payhereAmount = String(body?.payhere_amount ?? '');
    const payhereCurrency = String(body?.payhere_currency ?? '');
    const statusCode = String(body?.status_code ?? '');
    const md5sig = String(body?.md5sig ?? '');
    const paymentId = body?.payment_id ? String(body.payment_id) : null;

    const valid = verifyPayHereIpnSignature({
      merchantId,
      orderId,
      payhereAmount,
      payhereCurrency,
      statusCode,
      md5sig,
    });
    if (!valid) throw new BadRequestException('Invalid PayHere md5sig.');

    if(merchantId!==process.env.PAYHERE_MERCHANT_ID?.trim() || payhereCurrency!=='LKR' ||
       !/^\d+\.\d{2}$/.test(payhereAmount))throw new BadRequestException('Unexpected payment details.');
    const amountMinor=Number(payhereAmount.replace('.',''));
    if(orderId.startsWith('COM-')){
      if(['2','-1','-2','-3'].includes(statusCode))
        await reconcileCommission(this.db,'payhere',orderId,amountMinor,paymentId,
          statusCode==='2'?'paid':statusCode==='-3'?'reversed':'failed');
      return {received:true};
    }
    if (statusCode === '2') {
      if(!paymentId)throw new BadRequestException('Missing payment ID.');
      await this.db.pool.query(
        `UPDATE yamu.trip_payments
         SET status = 'paid',
             payment_intent_id = COALESCE($2, payment_intent_id),
             paid_at = COALESCE(paid_at, clock_timestamp()),
             updated_at = clock_timestamp()
         WHERE provider = 'payhere' AND session_id = $1 AND status='pending' AND amount_minor=$3`,
        [orderId, paymentId,amountMinor],
      );
    } else if (statusCode === '-1' || statusCode === '-2') {
      await this.db.pool.query(
        `UPDATE yamu.trip_payments
         SET status = 'failed', updated_at = clock_timestamp()
         WHERE provider = 'payhere' AND session_id = $1 AND status='pending'`,
        [orderId],
      );
    } else if (statusCode === '-3') {
      await this.db.pool.query(
        `UPDATE yamu.trip_payments
         SET status = 'refunded', reversal_reason='chargeback', refunded_at = COALESCE(refunded_at, clock_timestamp()), updated_at = clock_timestamp()
         WHERE provider = 'payhere' AND session_id = $1 AND status='paid' AND amount_minor=$2 AND payment_intent_id=$3`,
        [orderId,amountMinor,paymentId],
      );
    }
    return { received: true };
  }
}
