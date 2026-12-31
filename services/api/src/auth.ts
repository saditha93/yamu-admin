import {countRequest} from './request-limit.js';
import {
  BadRequestException, Body, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, Header, HttpCode, Injectable, Post, Req, UseGuards,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { z } from 'zod';
import { Database } from './database.js';

export type Role = 'rider' | 'driver' | 'dispatcher';
export type StaffScope='admin'|'dispatch'|'finance'|'support'|'verification';
export type Actor = { id: string; role: Role; roles?: Role[]; scope?:StaffScope };
const scopedRoutes:Record<Exclude<StaffScope,'admin'>,RegExp> = {
 dispatch:/^\/v1\/admin\/(?:trips(?:\/[^/]+\/(?:offers|sharing))?|drivers|broadcast|matching|schedules|pickup-policy|concurrent-rides)$/,
 finance:/^\/v1\/admin\/(?:finance(?:\/(?:offset|reports|statement))?|payouts|payments\/trips\/[^/]+\/refund|audit)$/,
 support:/^\/v1\/admin\/(?:feedback|support|safety|privacy|riders)$/,
 verification:/^\/v1\/admin\/(?:verifications(?:\/[^/]+\/(?:licence|registration|insurance))?|drivers\/[a-f0-9-]{36}\/photos)$/i,
};
export type ActorRequest = { actor: Actor; headers: { authorization?: string; 'x-yamu-role'?: string } };

@Injectable()
export class AccountGuard implements CanActivate {
  private readonly issuer: string;
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(private readonly db: Database) {
    const project = new URL(process.env.SUPABASE_URL ?? '');
    if (project.protocol !== 'https:' && (project.hostname !== '127.0.0.1' || process.env.VERCEL_ENV)) {
      throw new Error('SUPABASE_URL must use HTTPS.');
    }
    this.issuer = new URL('/auth/v1', project).href;
    this.jwks = createRemoteJWKSet(new URL(this.issuer + '/.well-known/jwks.json'), { timeoutDuration: 2500 });
  }

  async authenticate(request: Pick<ActorRequest,'headers'>) {
    const token = request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) throw new UnauthorizedException('Sign in to continue.');
    let subject: string;
    let assurance: unknown;
    let methods: unknown;
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.issuer, audience: 'authenticated', algorithms: ['ES256', 'RS256'],
        requiredClaims: ['sub', 'exp'],
      });
      subject = z.uuid().parse(payload.sub);
      assurance = payload.aal;
      methods = payload.amr;
    } catch (error) {
      if (error instanceof errors.JWKSTimeout || error instanceof TypeError) {
        throw new ServiceUnavailableException('Sign-in verification is temporarily unavailable.');
      }
      throw new UnauthorizedException('Your session could not be verified.');
    }

    return {subject,assurance,methods};
  }

  async canActivate(context: ExecutionContext) {
    const request=context.switchToHttp().getRequest<ActorRequest>();
    const {subject,assurance}=await this.authenticate(request);
    const result = await this.db.pool.query<Actor & { roles: Role[] | null }>(
      'SELECT a.id,a.role,a.roles,s.scope FROM yamu.accounts a LEFT JOIN yamu.staff_access s ON s.account_id=a.id AND s.enabled WHERE a.id=$1 AND a.enabled', [subject],
    );
    const row = result.rows[0];
    if (!row) throw new ForbiddenException('This account is not enabled for rides.');
    const roles: Role[] = Array.isArray(row.roles) && row.roles.length ? row.roles : [row.role];
    const requested = request.headers['x-yamu-role']?.toLowerCase() as Role | undefined;
    // Registration reads /me to discover an existing companion account.
    const path=context.switchToHttp().getRequest<{path:string}>().path;
    if (requested !== undefined && !roles.includes(requested) && path !== '/v1/me') {
      throw new ForbiddenException('App access required.');
    }
    const activeRole: Role = requested && roles.includes(requested) ? requested : row.role;
    const actor: Actor = { id: row.id, role: activeRole, roles, ...(activeRole==='dispatcher' && row.scope ? { scope: row.scope } : {}) };
    if (actor.role === 'dispatcher' && assurance !== 'aal2') {
      throw new ForbiddenException('Verify a second factor for dispatch access.');
    }
    if(actor.role==='dispatcher'){
      if(!actor.scope || (actor.scope!=='admin' && path!=='/v1/me' && !scopedRoutes[actor.scope]?.test(path))){
        throw new ForbiddenException('Staff permission required.');
      }
    }
    request.actor = actor;
    return true;
  }
}

@Controller('v1/account')
export class MobileRegistrationController {
  constructor(private readonly auth:AccountGuard,private readonly db:Database){}

  @Post('register')
  @HttpCode(200)
  async register(@Req() request:ActorRequest,@Body() body:unknown){
    const {subject,methods}=await this.auth.authenticate(request);
    await countRequest(this.db,subject,'registration');
    const proof=z.array(z.object({method:z.string(),timestamp:z.number()})).safeParse(methods);
    const now=Math.floor(Date.now()/1000);
    if(!proof.success||!proof.data.some(item=>item.method==='otp'&&item.timestamp<=now+30&&item.timestamp>=now-600)){
      throw new ForbiddenException('Verify your email or phone number to register.');
    }
    const input=z.strictObject({role:z.enum(['rider','driver']),name:z.string().trim().min(2).max(100)}).safeParse(body);
    if(!input.success)throw new BadRequestException('Enter your name to continue.');
    const result=await this.db.pool.query<{registered:boolean}>(
      'SELECT yamu.register_mobile_account($1,$2,$3) AS registered',[subject,input.data.role,input.data.name]);
    if(!result.rows[0]?.registered)throw new ForbiddenException('Unable to register this account.');
    return {role:input.data.role};
  }
}

@Controller('v1/account/profile')
@UseGuards(AccountGuard)
export class MobileProfileController {
  constructor(private readonly db: Database) {}

  @Get()
  @Header('Cache-Control','private, no-store')
  async profile(@Req() {actor}: ActorRequest) {
    if(actor.role==='dispatcher') throw new ForbiddenException();
    return (await this.db.pool.query('SELECT display_name AS name FROM yamu.accounts WHERE id=$1 AND enabled',[actor.id])).rows[0];
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async update(@Req() {actor}: ActorRequest,@Body() body:unknown) {
    if(actor.role==='dispatcher') throw new ForbiddenException();
    const input=z.strictObject({name:z.string().trim().min(2).max(100).regex(/^[^\p{Cc}]+$/u)}).safeParse(body);
    if(!input.success) throw new BadRequestException('Enter a valid display name.');
    const result=await this.db.pool.query(
      'UPDATE yamu.accounts SET display_name=$2 WHERE id=$1 AND enabled AND $3=ANY(roles) RETURNING display_name AS name',
      [actor.id,input.data.name,actor.role]);
    if(!result.rowCount) throw new ForbiddenException();
    return result.rows[0];
  }
}
