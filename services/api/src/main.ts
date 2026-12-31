import {monitor,OperationsController} from './operations.js';
import {VoiceController} from './ride-calls.js';
import {ReleasePolicyController} from './release-policy.js';
import { StaffController } from './staff.js';
import { EnterpriseController } from './enterprise.js';
import { LankaQrWebhookController, PayHereCallbackController, PaymentsController, PayPalCallbackController, StripeWebhookController } from './payments.js';
import { SmsAuthController } from './sms-auth.js';
import { PrivacyController } from './privacy.js';
import { ChatController } from './chat.js';
import {PromotionsController} from './promotions.js';
import {ConcurrentPolicyController} from './concurrent-policy.js';
import {PickupPolicyController} from './pickup-policy.js';
import {ReportsController} from './reports.js';
import {FinanceController} from './finance.js';
import {CategoriesController,categoryCode} from './categories.js';
import {SafetyController} from './safety.js';
import { SharingController, SharedTripController } from './sharing.js';
import { PushController } from './push.js';
import { ScheduleController } from './schedules.js';
import 'reflect-metadata';
import { PlacesController } from './places.js';
import { FeedbackController } from './feedback.js';
import { VerificationController } from './verification.js';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  BadRequestException, Body, Controller, Get, Header, HttpCode, Module, Param,
  Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { z } from 'zod';
import { AccountGuard, ActorRequest, MobileRegistrationController, MobileProfileController } from './auth.js';
import { Booking } from './booking.js';
import { Database } from './database.js';

function validate<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new BadRequestException('Check the ride details and try again.');
  return parsed.data;
}

@Controller('health')
class HealthController {
  constructor(private readonly db: Database) {}

  @Get()
  live() { return { status: 'ok' }; }

  @Get('ready')
  ready() { return this.db.ready(); }
}

@Controller('v1')
@UseGuards(AccountGuard)
class BookingController {
  constructor(private readonly booking: Booking) {}

  @Get('me')
  me(@Req() { actor }: ActorRequest) { return actor; }

  @Get('drivers/me/map-center')
  @Header('Cache-Control','private, no-store')
  driverCenter(@Req() {actor}:ActorRequest){return this.booking.driverCenter(actor);}

  @Get('drivers/me/zones')
  @Header('Cache-Control', 'private, no-store')
  driverZones(@Req() { actor }: ActorRequest) {
    return this.booking.driverZones(actor);
  }

  @Get('drivers/nearby')
  @Header('Cache-Control', 'private, no-store')
  nearbyDrivers(@Req() { actor }: ActorRequest, @Query('lat') lat: string, @Query('lng') lng: string) {
    const point = validate(z.strictObject({
      latitude: z.coerce.number().min(-90).max(90),
      longitude: z.coerce.number().min(-180).max(180),
    }), { latitude: lat, longitude: lng });
    return this.booking.nearbyDrivers(actor, point);
  }

  @Get('routes')
  routes(@Req() { actor }: ActorRequest) { return this.booking.routes(actor); }

  @Post('map-address')
  @Header('Cache-Control','no-store')
  searchAddress(@Req() {actor}:ActorRequest,@Body() body:unknown) {
    const input=validate(z.strictObject({address:z.string().trim().min(3).max(160),routeId:z.uuid().optional()}),body);
    return this.booking.searchAddress(actor,input.address,input.routeId);
  }

  @Post('map-pin-address')
  @HttpCode(200)
  @Header('Cache-Control','no-store')
  pinAddress(@Req() {actor}:ActorRequest,@Body() body:unknown){
    const input=validate(z.strictObject({routeId:z.uuid(),latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180)}),body);
    return this.booking.lookupPin(actor,input.routeId,{latitude:input.latitude,longitude:input.longitude});
  }

  @Post('map-preview')
  @HttpCode(200)
  @Header('Cache-Control','no-store')
  mapPreview(@Req() {actor}:ActorRequest,@Body() body:unknown){
    const point=z.strictObject({latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180)});
    return this.booking.mapPreview(actor,validate(z.strictObject({routeId:z.uuid(),pickup:point,dropoff:point,stops:z.array(point).max(3).optional()}),body));
  }

  @Post('map-quotes')
  @Header('Cache-Control', 'no-store')
  mapQuote(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    const point = z.strictObject({ latitude:z.number().min(-90).max(90), longitude:z.number().min(-180).max(180) });
    return this.booking.mapQuote(actor, validate(z.strictObject({ routeId:z.uuid(), packageId:z.uuid().optional(), compare:z.literal(true).optional(), categoryCode:categoryCode.optional(), pickup:point, dropoff:point, stops:z.array(point).max(3).optional(), pickupLabel:z.string().trim().min(1).max(200).optional(), dropoffLabel:z.string().trim().min(1).max(200).optional() }),body));
  }

  @Get('admin/google-maps-usage')
  @Header('Cache-Control','no-store')
  googleUsage(@Req() {actor}:ActorRequest) { return this.booking.googleUsage(actor); }

  @Get('admin/map-settings')
  @Header('Cache-Control', 'no-store')
  mapSettings(@Req() { actor }: ActorRequest) { return this.booking.mapSettings(actor); }

  @Post('admin/map-settings')
  @HttpCode(200)
  saveMapSettings(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    return this.booking.mapSettings(actor, validate(z.strictObject({
      routeId:z.uuid(), enabled:z.boolean(), routeChangesEnabled:z.boolean().optional(), baseLkr:z.int().min(0).max(10000),
      kmLkr:z.int().min(1).max(10000), radiusKm:z.int().min(1).max(100), surgePercent:z.int().min(100).max(200).optional(),
      geofencePolygon: z.array(z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)])).min(3).max(64).nullable().optional(),
    }),body));
  }

  @Post('admin/pricing-plans')
  @HttpCode(200)
  createPricingPlan(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    return this.booking.createPricingPlan(actor, validate(z.strictObject({
      pickup: z.string().trim().min(2).max(80),
      dropoff: z.string().trim().min(2).max(80),
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      baseLkr: z.int().min(0).max(10000),
      kmLkr: z.int().min(1).max(10000),
      radiusKm: z.int().min(1).max(100),
      surgePercent: z.int().min(100).max(200).optional(),
      geofencePolygon: z.array(z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)])).min(3).max(64).nullable().optional(),
    }), body));
  }

  @Get('wallet')
  @Header('Cache-Control', 'private, no-store')
  wallet(@Req() { actor }: ActorRequest) {
    return this.booking.riderWallet(actor);
  }

  @Post('admin/riders/:id/wallet')
  @HttpCode(200)
  creditRiderWallet(@Req() { actor }: ActorRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.booking.creditRiderWallet(actor, validate(z.uuid(), id), validate(z.strictObject({
      kind: z.enum(['topup', 'refund', 'adjustment']),
      amountMinor: z.int().refine(v => v !== 0 && Math.abs(v) <= 50000000),
      note: z.string().trim().min(2).max(200),
    }), body));
  }

  @Get('landmarks/:routeId')
  @Header('Cache-Control', 'private, no-store')
  routeLandmarks(@Req() { actor }: ActorRequest, @Param('routeId') routeId: string) {
    return this.booking.routeLandmarks(actor, validate(z.uuid(), routeId));
  }

  @Get('admin/landmarks')
  @Header('Cache-Control', 'no-store')
  listAdminLandmarks(@Req() { actor }: ActorRequest) {
    return this.booking.adminLandmarks(actor);
  }

  @Post('admin/landmarks')
  @HttpCode(200)
  saveAdminLandmark(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    return this.booking.adminLandmarks(actor, validate(z.union([
      z.strictObject({ id: z.uuid(), enabled: z.boolean() }),
      z.strictObject({
        routeId: z.uuid(),
        name: z.string().trim().min(2).max(80),
        category: z.string().trim().min(2).max(30).optional(),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
      }),
    ]), body));
  }

  @Get('admin/payouts')
  @Header('Cache-Control', 'no-store')
  listPayouts(@Req() { actor }: ActorRequest) {
    return this.booking.driverPayouts(actor);
  }

  @Post('admin/payouts')
  @HttpCode(200)
  recordPayout(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    return this.booking.recordDriverPayout(actor, validate(z.strictObject({
      driverId: z.uuid(),
      operationId: z.uuid().optional(),
      amountMinor: z.int().min(100).max(50000000),
      reference: z.string().trim().min(2).max(120),
    }), body));
  }

  @Get('admin/roles')
  @Header('Cache-Control', 'no-store')
  listRoles(@Req() { actor }: ActorRequest) {
    return this.booking.customRoles(actor);
  }

  @Post('admin/roles')
  @HttpCode(200)
  saveRole(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    return this.booking.customRoles(actor, validate(z.strictObject({
      code: z.string().trim().regex(/^[a-z][a-z0-9_-]{1,31}$/),
      name: z.string().trim().min(2).max(60),
      description: z.string().trim().max(200).optional(),
      permissions: z.array(z.enum(['dispatch', 'finance', 'pricing', 'promotions', 'verification', 'analytics', 'broadcast', 'refunds', 'roles'])).min(1).max(9),
    }), body));
  }

  @Get('config/public')
  @Header('Cache-Control', 'no-store')
  publicConfig() {
    return this.booking.platformSettings();
  }

  @Get('admin/settings')
  @Header('Cache-Control', 'no-store')
  adminSettings(@Req() { actor }: ActorRequest) {
    return this.booking.platformSettings(actor);
  }

  @Post('admin/settings')
  @HttpCode(200)
  saveAdminSettings(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    return this.booking.platformSettings(actor, validate(z.strictObject({
      dailyQuestTargetRides: z.int().min(1).max(50).optional(),
      dailyQuestBonusLkr: z.int().min(0).max(50000).optional(),
      docExpiryWarningDays: z.int().min(1).max(180).optional(),
      tipPresetsLkr: z.array(z.int().min(50).max(10000)).min(1).max(5).optional(),
      nearbyRadiusKm: z.int().min(1).max(50).optional(),
      freeMapsFallbackEnabled: z.boolean().optional(),
      paypalLkrPerUsdOverride: z.number().min(0).max(1000).optional(),
      rideCallsEnabled:z.boolean().optional(),
      supportPhone: z.string().trim().max(40).optional(),
      supportEmail: z.string().trim().max(100).optional(),
      emergencyPoliceNumber: z.string().trim().min(2).max(20).optional(),
      emergencyAmbulanceNumber: z.string().trim().min(2).max(20).optional(),
      offerExpirySeconds: z.int().min(15).max(180).optional(),
      searchTimeoutMinutes: z.int().min(1).max(30).optional(),
      offerBreakEnabled: z.boolean().optional(),
      offerBreakThreshold: z.int().min(2).max(20).optional(),
      offerBreakMinutes: z.int().min(1).max(60).optional(),
      driverCommissionLimitLkr: z.int().min(0).max(500000).optional(),
      announcementBanner: z.string().trim().max(240).optional(),
    }), body));
  }

  @Get('packages')
  @Header('Cache-Control', 'private, no-store')
  packages() { return this.booking.packages(); }

  @Get('admin/packages')
  @Header('Cache-Control', 'private, no-store')
  adminPackages(@Req() { actor }: ActorRequest) { return this.booking.adminPackages(actor); }

  @Post('admin/packages')
  @HttpCode(200)
  saveAdminPackage(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    return this.booking.adminPackages(actor, validate(z.strictObject({
      id: z.uuid().optional(),
      code: z.string().trim().min(2).max(32).optional(),
      name: z.string().trim().min(3).max(80).optional(),
      kind: z.enum(['hourly', 'outstation', 'airport']).optional(),
      hours: z.int().min(1).max(72).optional(),
      includedKm: z.int().min(5).max(1000).optional(),
      extraKmMinor: z.int().min(0).max(500000).optional(),
      baseFareMinor: z.int().min(10000).max(50000000).optional(),
      categoryCode: z.string().trim().min(2).max(32).optional(),
      description: z.string().trim().max(240).optional(),
      enabled: z.boolean().optional(),
    }), body));
  }

  @Post('quotes')
  quote(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    const input=validate(z.strictObject({routeId:z.uuid(),compare:z.literal(true).optional(),categoryCode:categoryCode.optional()}),body);
    return this.booking.quote(actor,input.routeId,input.compare?null:input.categoryCode);
  }

  @Post('trips')
  @HttpCode(200)
  book(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    const input = validate(z.strictObject({
      quoteId: z.uuid(),
      additionalRide: z.boolean().optional(),
      discountMinor:z.int().min(0).optional(),
      paymentMethod: z.enum(['cash', 'lankaqr', 'card', 'wallet']).optional(),
      guestName: z.string().trim().min(2).max(60)
        .regex(/^[\p{L}\p{M}][\p{L}\p{M} .’'\-\u200C\u200D]*$/u).optional(),
    }), body);
    return this.booking.book(actor, input.quoteId, input.guestName,input.additionalRide,input.discountMinor,input.paymentMethod);
  }

  @Get('receipts')
  @Header('Cache-Control', 'private, no-store')
  receipts(@Req() { actor }: ActorRequest) { return this.booking.receipts(actor); }

  @Get('trips/active')
  @Header('Cache-Control', 'no-store')
  active(@Req() { actor }: ActorRequest) { return this.booking.activeTrip(actor); }

  @Get('trips/:id/eta')
  @Header('Cache-Control','no-store')
  eta(@Req() {actor}:ActorRequest,@Param('id') id:string) {return this.booking.trafficEta(actor,validate(z.uuid(),id));}

  @Get('trips/:id')
  @Header('Cache-Control', 'no-store')
  trip(@Req() { actor }: ActorRequest, @Param('id') id: string) {
    return this.booking.readTrip(actor, validate(z.uuid(), id));
  }

  @Get('admin/trips')
  @Header('Cache-Control', 'no-store')
  queue(@Req() { actor }: ActorRequest) { return this.booking.dispatchQueue(actor); }

  @Get('admin/matching')
  @Header('Cache-Control', 'no-store')
  matching(@Req() { actor }: ActorRequest) { return this.booking.matching(actor); }

  @Post('admin/matching')
  @HttpCode(200)
  setMatching(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    return this.booking.matching(actor, validate(z.strictObject({ routeId: z.uuid(), enabled: z.boolean() }), body));
  }

  @Get('drivers/me/tracking')
  @Header('Cache-Control','no-store')
  trackingStatus(@Req() {actor}:ActorRequest) {return this.booking.trackingStatus(actor);}

  @Get('drivers/me/preferences')
  @Header('Cache-Control', 'no-store')
  driverPreferences(@Req() { actor }: ActorRequest) {
    return this.booking.driverPreferences(actor);
  }

  @Post('drivers/me/preferences')
  @HttpCode(200)
  saveDriverPreferences(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    const input = validate(z.strictObject({
      destinationLabel: z.string().trim().min(2).max(80).nullable().optional(),
      acceptNextRide: z.boolean().optional(),
    }), body);
    return this.booking.driverPreferences(actor, input);
  }

  @Post('drivers/me/tracking')
  @HttpCode(200)
  tracking(@Req() {actor}:ActorRequest,@Body() body:unknown) {
    return this.booking.tracking(actor,validate(z.discriminatedUnion('action',[
      z.strictObject({action:z.literal('start')}),
      z.strictObject({action:z.literal('stop'),lease:z.uuid()}),
      z.strictObject({action:z.literal('fix'),lease:z.uuid(),point:z.strictObject({
        latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180),
        capturedAt:z.number().int().positive().max(8640000000000000)
      })})
    ]),body));
  }

  @Post('drivers/me/presence')
  @HttpCode(200)
  presence(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    const data = validate(z.strictObject({ point: z.strictObject({
      latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
      capturedAt: z.number().int().positive().max(8640000000000000),
    }).nullable() }), body);
    return this.booking.presence(actor, data.point);
  }

  @Get('admin/drivers')
  @Header('Cache-Control', 'no-store')
  drivers(@Req() { actor }: ActorRequest) { return this.booking.drivers(actor); }

  @Get('admin/audit')
  @Header('Cache-Control', 'no-store')
  audit(@Req() { actor }: ActorRequest) { return this.booking.auditLog(actor); }

  @Get('admin/riders')
  @Header('Cache-Control', 'no-store')
  riders(@Req() { actor }: ActorRequest) { return this.booking.riders(actor); }

  @Post('admin/riders/:id/status')
  @HttpCode(200)
  riderStatus(@Req() { actor }: ActorRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = validate(z.strictObject({
      enabled: z.boolean(),
      reason: z.string().trim().min(3).max(200),
    }), body);
    return this.booking.setRiderStatus(actor, validate(z.uuid(), id), input.enabled, input.reason);
  }

  @Post('admin/broadcast')
  @HttpCode(200)
  broadcast(@Req() { actor }: ActorRequest, @Body() body: unknown) {
    const input = validate(z.strictObject({
      mode: z.enum(['preview', 'send']),
      audience: z.enum(['online', 'available', 'all_approved']),
      categoryCode: categoryCode.optional(),
      message: z.string().trim().min(5).max(240),
    }), body);
    return this.booking.broadcastDrivers(actor, input);
  }

  @Post('admin/trips/:id/offers')
  @HttpCode(200)
  offer(@Req() { actor }: ActorRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.booking.offer(actor, validate(z.uuid(), id), validate(z.strictObject({ driverId: z.uuid() }), body).driverId);
  }

  @Get('drivers/me/offers')
  @Header('Cache-Control', 'no-store')
  offers(@Req() { actor }: ActorRequest) { return this.booking.offers(actor); }

  @Post('offers/:id/decline')
  @HttpCode(200)
  decline(@Req() { actor }: ActorRequest, @Param('id') id: string) {
    return this.booking.decline(actor, validate(z.uuid(), id));
  }

  @Post('offers/:id/accept')
  @HttpCode(200)
  accept(@Req() { actor }: ActorRequest, @Param('id') id: string) {
    return this.booking.accept(actor, validate(z.uuid(), id));
  }

  @Post('trips/:id/location')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  location(@Req() { actor }: ActorRequest, @Param('id') id: string, @Body() body: unknown) {
    const point = validate(z.strictObject({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      capturedAt: z.number().int().positive().max(8640000000000000),
    }), body);
    return this.booking.location(actor, validate(z.uuid(), id), point);
  }

  @Post('trips/:id/route-preview')
  routePreview(@Req() {actor}:ActorRequest,@Param('id') id:string,@Body() body:unknown){
    const point=z.strictObject({latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180)});
    return this.booking.previewRoute(actor,validate(z.uuid(),id),validate(z.strictObject({
      dropoff:point,stops:z.array(point).max(3),version:z.int().positive()
    }),body));
  }
  @Post('trips/:id/route-confirm')
  @HttpCode(200)
  routeConfirm(@Req() {actor}:ActorRequest,@Param('id') id:string,@Body() body:unknown){
    return this.booking.confirmRoute(actor,validate(z.uuid(),id),validate(z.strictObject({revision:z.uuid()}),body).revision);
  }
  @Post('trips/:id/stop-complete')
  @HttpCode(200)
  stopComplete(@Req() {actor}:ActorRequest,@Param('id') id:string,@Body() body:unknown){
    return this.booking.completeStop(actor,validate(z.uuid(),id),validate(z.strictObject({version:z.int().positive()}),body).version);
  }

  @Post('trips/:id/tip')
  @HttpCode(200)
  tip(@Req() {actor}:ActorRequest,@Param('id') id:string,@Body() body:unknown){
    const {tipMinor}=validate(z.strictObject({tipMinor:z.int().min(0).max(1000000)}),body);
    return this.booking.tipTrip(actor,validate(z.uuid(),id),tipMinor);
  }

  @Post('trips/:id/payment-method')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  switchPaymentMethod(@Req() { actor }: ActorRequest, @Param('id') id: string, @Body() body: unknown) {
    const { paymentMethod } = validate(z.strictObject({ paymentMethod: z.enum(['cash', 'card', 'lankaqr']) }), body);
    return this.booking.switchPaymentMethod(actor, validate(z.uuid(), id), paymentMethod);
  }

  @Post('trips/:id/call')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  maskedCall(@Req() { actor }: ActorRequest, @Param('id') id: string) {
    return this.booking.maskedCall(actor, validate(z.uuid(), id));
  }

  @Post('trips/:id/release')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  release(@Req() {actor}:ActorRequest,@Param('id') id:string,@Body() body:unknown) {
    const input=validate(z.strictObject({version:z.int().positive(),reason:z.enum(['vehicle','pickup','personal'])}),body);
    return this.booking.release(actor,validate(z.uuid(),id),input);
  }

  @Post('trips/:id/:action')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  act(@Req() { actor }: ActorRequest, @Param() params: unknown, @Body() body: unknown) {
    const { id, action } = validate(z.strictObject({
      id: z.uuid(), action: z.enum(['arrive', 'start', 'complete', 'cancel', 'no-show']),
    }), params);
    const pin = action === 'start' ? validate(z.strictObject({ pin: z.string().regex(/^\d{4}$/) }), body).pin : undefined;
    const reason = action === 'cancel' ? validate(z.strictObject({
      reason: z.enum(['Plans changed', 'Wait too long', 'Wrong pickup', 'Vehicle mismatch', 'Other']).optional(),
    }), body ?? {}).reason : undefined;
    return this.booking.act(actor, id, action, pin, reason);
  }
}

@Module({ controllers: [OperationsController,VoiceController,ReportsController, ReleasePolicyController, StaffController, EnterpriseController, SmsAuthController, PaymentsController, PayHereCallbackController, PayPalCallbackController, StripeWebhookController, LankaQrWebhookController, PrivacyController, MobileRegistrationController, MobileProfileController, ChatController, HealthController, PromotionsController, ConcurrentPolicyController, PickupPolicyController, FinanceController, CategoriesController, SafetyController, SharingController, SharedTripController, BookingController, VerificationController, FeedbackController, PlacesController, ScheduleController, PushController], providers: [Database, AccountGuard, Booking] })
class AppModule {}

async function bootstrap() {
  const deployment = process.env.VERCEL_ENV;
  const environment = process.env.APP_ENV;
  if ((deployment === 'production' && environment !== 'production') ||
      (deployment === 'preview' && environment !== 'staging')) {
    throw new Error('APP_ENV must match the Vercel deployment environment.');
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'], abortOnError: false, rawBody: true });
  app.use('/v1', (_req:unknown,res:import('node:http').ServerResponse,next:()=>void)=>{
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    next();
  });
  app.use(monitor(app.get(Database)));
  app.useBodyParser('json', {limit:'3mb'});
  app.useBodyParser('urlencoded', { extended: false, limit: '256kb' });
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.enableShutdownHooks();
  const origins = process.env.CORS_ORIGIN?.split(',').map(origin => origin.trim()).filter(Boolean) ?? [];
  app.enableCors({ origin: origins, allowedHeaders: ['Content-Type', 'Authorization', 'x-yamu-role'] });
  const port=process.env.PORT ?? 3000;
  if(environment==='local'&&!deployment) await app.listen(port,'127.0.0.1');
  else await app.listen(port);
}

void bootstrap().catch(() => {
  console.error('API startup failed. Check environment configuration.');
  process.exitCode = 1;
});
