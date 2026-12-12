import {
  CanActivate, ExecutionContext, ForbiddenException, Injectable,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { z } from 'zod';
import { Database } from './database.js';

export type Role = 'rider' | 'driver' | 'dispatcher';
export type Actor = { id: string; role: Role };
export type ActorRequest = { actor: Actor; headers: { authorization?: string } };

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

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<ActorRequest>();
    const token = request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) throw new UnauthorizedException('Sign in to continue.');
    let subject: string;
    let assurance: unknown;
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.issuer, audience: 'authenticated', algorithms: ['ES256', 'RS256'],
        requiredClaims: ['sub', 'exp'],
      });
      subject = z.uuid().parse(payload.sub);
      assurance = payload.aal;
    } catch (error) {
      if (error instanceof errors.JWKSTimeout || error instanceof TypeError) {
        throw new ServiceUnavailableException('Sign-in verification is temporarily unavailable.');
      }
      throw new UnauthorizedException('Your session could not be verified.');
    }

    const result = await this.db.pool.query<Actor>(
      'SELECT id, role FROM yamu.accounts WHERE id = $1 AND enabled', [subject],
    );
    const actor = result.rows[0];
    if (!actor) throw new ForbiddenException('This account is not enabled for rides.');
    if (actor.role === 'dispatcher' && assurance !== 'aal2') {
      throw new ForbiddenException('Verify a second factor for dispatch access.');
    }
    request.actor = actor;
    return true;
  }
}
