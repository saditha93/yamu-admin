import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException, ConflictException, Controller, ForbiddenException, Get,
  Header, Headers, HttpCode, NotFoundException, Param, Post, Req, UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { AccountGuard, ActorRequest } from './auth.js';
import { Database } from './database.js';

function stripeBase() {
  return (process.env.STRIPE_API_BASE ?? 'https://api.stripe.com').replace(/\/$/, '');
}

export function stripeCardEnabled() {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim());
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

  @Get('payments/config')
  @Header('Cache-Control', 'no-store')
  config() {
    return {
      provider: 'stripe',
      currency: 'LKR',
      cardEnabled: stripeCardEnabled(),
    };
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
              amount_minor AS "amountMinor", currency, status, checkout_url AS "checkoutUrl",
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
    if (!stripeCardEnabled()) throw new ConflictException('Stripe card payments are not configured yet.');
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

    const amountMinor = Math.max(100, (trip.fare_minor - trip.discount_minor) + trip.waiting_minor + (trip.tip_minor ?? 0));

    const existing = (await this.db.pool.query<{
      session_id: string; checkout_url: string; status: string; amount_minor: number; currency: string;
    }>(
      `SELECT session_id, checkout_url, status, amount_minor, currency
       FROM yamu.trip_payments WHERE trip_id = $1`, [trip.id],
    )).rows[0];
    if (existing?.status === 'paid') {
      return { sessionId: existing.session_id, checkoutUrl: existing.checkout_url, status: 'paid', amountMinor: existing.amount_minor, currency: existing.currency };
    }
    if (existing?.status === 'pending' && existing.amount_minor === amountMinor && existing.checkout_url) {
      return { sessionId: existing.session_id, checkoutUrl: existing.checkout_url, status: 'pending', amountMinor: existing.amount_minor, currency: existing.currency };
    }

    const returnBase = (process.env.STRIPE_RETURN_URL ?? 'https://downloads.yamu.taxi').replace(/\/$/, '');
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

    await this.db.pool.query(
      `INSERT INTO yamu.trip_payments (trip_id, rider_id, provider, session_id, payment_intent_id, amount_minor, currency, status, checkout_url, updated_at)
       VALUES ($1, $2, 'stripe', $3, $4, $5, 'LKR', 'pending', $6, clock_timestamp())
       ON CONFLICT (trip_id) DO UPDATE
         SET session_id = EXCLUDED.session_id,
             payment_intent_id = COALESCE(EXCLUDED.payment_intent_id, yamu.trip_payments.payment_intent_id),
             amount_minor = EXCLUDED.amount_minor,
             status = 'pending',
             checkout_url = EXCLUDED.checkout_url,
             updated_at = clock_timestamp()
       WHERE yamu.trip_payments.status <> 'paid'`,
      [trip.id, actor.id, session.id, session.payment_intent ?? null, amountMinor, session.url],
    );

    return { sessionId: session.id, checkoutUrl: session.url, status: 'pending', amountMinor, currency: 'LKR' };
  }

  @Post('admin/payments/trips/:id/refund')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async refund(@Req() { actor }: ActorRequest, @Param('id') rawId: string) {
    if (actor.role !== 'dispatcher') throw new ForbiddenException('Dispatcher access required.');
    if (!stripeCardEnabled()) throw new ConflictException('Stripe card payments are not configured yet.');
    const id = z.uuid().safeParse(rawId);
    if (!id.success) throw new BadRequestException('Invalid ride id.');

    const payment = (await this.db.pool.query<{
      trip_id: string; rider_id: string; payment_intent_id: string | null; status: string; amount_minor: number; refund_id: string | null;
    }>(
      'SELECT trip_id, rider_id, payment_intent_id, status, amount_minor, refund_id FROM yamu.trip_payments WHERE trip_id = $1',
      [id.data],
    )).rows[0];
    if (!payment) throw new NotFoundException('No card payment found for this ride.');
    if (payment.status === 'refunded') return { status: 'refunded', refundId: payment.refund_id };
    if (payment.status !== 'paid' || !payment.payment_intent_id) {
      throw new ConflictException('Only settled card payments can be refunded.');
    }

    const refunded = await stripePost<{ id: string; status: string }>(
      '/v1/refunds',
      { payment_intent: payment.payment_intent_id },
      `yamu-refund-${payment.trip_id}`,
    );

    await this.db.transaction(async client => {
      await client.query(
        `UPDATE yamu.trip_payments
         SET status = 'refunded', refund_id = $2, refunded_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE trip_id = $1`,
        [payment.trip_id, refunded.id],
      );
      await client.query(
        `INSERT INTO yamu.staff_access_events (actor_id, target_id, action, detail)
         VALUES ($1, $2, 'stripe_refund', $3)`,
        [actor.id, payment.rider_id, `Refunded LKR ${(payment.amount_minor / 100).toFixed(2)} for trip ${payment.trip_id.slice(0, 8)} (${refunded.id})`],
      );
    });

    return { status: 'refunded', refundId: refunded.id };
  }
}

@Controller('v1/webhooks')
export class StripeWebhookController {
  constructor(private readonly db: Database) {}

  @Post('stripe')
  @HttpCode(200)
  async handle(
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
         WHERE session_id = $1 OR ($3::uuid IS NOT NULL AND trip_id = $3::uuid)`,
        [obj.id, obj.payment_intent ?? null, obj.metadata?.tripId ?? null],
      );
    } else if (event.type === 'checkout.session.expired' && obj.id) {
      await this.db.pool.query(
        `UPDATE yamu.trip_payments
         SET status = 'failed', updated_at = clock_timestamp()
         WHERE session_id = $1 AND status = 'pending'`,
        [obj.id],
      );
    } else if (event.type === 'charge.refunded' && obj.payment_intent) {
      await this.db.pool.query(
        `UPDATE yamu.trip_payments
         SET status = 'refunded',
             refund_id = COALESCE($2, refund_id),
             refunded_at = COALESCE(refunded_at, clock_timestamp()),
             updated_at = clock_timestamp()
         WHERE payment_intent_id = $1`,
        [obj.payment_intent, obj.refunds?.data?.[0]?.id ?? null],
      );
    }

    return { received: true };
  }
}
