import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Database } from './database.js';

export function textLkEnabled(): boolean {
  if(process.env.TEXTLK_SENDER_ID?.trim().toLowerCase()==='textlkdemo')return false;
  return Boolean(process.env.TEXTLK_API_TOKEN?.trim() && process.env.TEXTLK_SENDER_ID?.trim()
    && process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
    && process.env.PICKUP_PIN_SECRET?.trim());
}

export function normalizeSriLankaPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (/^947[0-9]{8}$/.test(digits)) return '+' + digits;
  if (/^07[0-9]{8}$/.test(digits)) return '+94' + digits.slice(1);
  if (/^7[0-9]{8}$/.test(digits)) return '+94' + digits;
  throw new BadRequestException('Enter a valid Sri Lanka mobile number (+94 7X XXX XXXX).');
}

function hashOtp(phoneE164: string, code: string): string {
  const secret = process.env.PICKUP_PIN_SECRET;
  if(!secret)throw new ServiceUnavailableException('SMS verification unavailable.');
  return createHmac('sha256', secret).update(`${phoneE164}:${code}`).digest('hex');
}

export async function sendTextLkSms(phoneE164: string, message: string): Promise<{ providerId?: string }> {
  const token = (process.env.TEXTLK_API_TOKEN ?? '').trim();
  const senderId = (process.env.TEXTLK_SENDER_ID ?? '').trim();
  if (!token || !senderId) {
    throw new ServiceUnavailableException('Text.lk SMS is not configured yet.');
  }
  const baseUrl = (process.env.TEXTLK_BASE_URL ?? 'https://app.text.lk/api/v3').replace(/\/$/, '');
  const recipient = phoneE164.replace(/^\+/, '');
  const res = await fetch(`${baseUrl}/sms/send`, {
    method: 'POST', redirect:'error',signal:AbortSignal.timeout(8000),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      recipient,
      sender_id: senderId,
      type: 'plain',
      message,
    }),
  }).catch(()=>{throw new ServiceUnavailableException('SMS gateway unavailable.');});
  const text = await res.text();
  let json: { status?: string; message?: string; data?: { uid?: string } } = {};
  try { json = text ? JSON.parse(text) : {}; } catch {}
  if (!res.ok || json?.status !== 'success' || !json.data?.uid) {
    throw new ServiceUnavailableException('Could not deliver SMS. Try again shortly.');
  }
  return { providerId: json.data?.uid };
}

async function issueSupabaseSessionForPhone(phoneE164: string, role: 'rider' | 'driver', displayName?: string) {
  const supabaseUrl = (process.env.SUPABASE_URL ?? '').replace(/\/$/, '');
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!supabaseUrl || !serviceKey) {
    throw new ServiceUnavailableException('Server auth service key is not configured for SMS login.');
  }
  const email = `${phoneE164.replace(/^\+/, '')}@sms.yamu.taxi`;
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  };
  // Ensure user exists in Supabase Auth (idempotent create)
  await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      email,
      email_confirm: true,
      phone: phoneE164,
      phone_confirm: true,
      user_metadata: { role, phone_e164: phoneE164, ...(displayName ? { display_name: displayName } : {}) },
    }),
  }).catch(() => {});

  // Generate one-time magiclink token_hash so mobile client exchanges it via verifyOtp({ token_hash, type: 'magiclink' })
  const linkRes = await fetch(`${supabaseUrl}/auth/v1/admin/generate_link`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ type: 'magiclink', email }),
  });
  const linkBody = (await linkRes.json().catch(() => ({}))) as {
    id?: string;
    user?: { id?: string };
    hashed_token?: string;
    properties?: { hashed_token?: string };
  };
  const userId = linkBody.user?.id ?? linkBody.id;
  const tokenHash = linkBody.properties?.hashed_token ?? linkBody.hashed_token;
  if (!linkRes.ok || !userId || !tokenHash) {
    throw new ServiceUnavailableException('Could not create verified session for this mobile number.');
  }
  return { userId, email, tokenHash };
}

const sendSchema = z.strictObject({
  phone: z.string().trim().min(9).max(20),
  role: z.enum(['rider', 'driver']).default('rider'),
  name: z.string().trim().min(2).max(100).optional(),
});

const verifySchema = z.strictObject({
  phone: z.string().trim().min(9).max(20),
  code: z.string().trim().regex(/^\d{6}$/),
  role: z.enum(['rider', 'driver']).default('rider'),
  name: z.string().trim().min(2).max(100).optional(),
});

@Controller('v1/auth/sms')
export class SmsAuthController {
  constructor(private readonly db: Database) {}

  @Get('config')
  @Header('Cache-Control', 'no-store')
  config() {
    return {
      enabled: textLkEnabled(),
      provider: 'text.lk',
      countryCode: '+94',
    };
  }

  @Post('send')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async send(@Body() body: unknown) {
    if (!textLkEnabled()) {
      throw new ConflictException('SMS OTP via Text.lk is not active yet. Use Email sign-in.');
    }
    const parsed = sendSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Check mobile number details.');
    const phoneE164 = normalizeSriLankaPhone(parsed.data.phone);

    // Rate-limit: max 1 SMS per 45 seconds per phone number
    const otp = String(randomInt(100000, 1000000));
    await this.db.transaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,51))',[phoneE164]);
      const recent = await client.query(
        `SELECT 1 FROM yamu.sms_otp_challenges
         WHERE phone_e164 = $1 AND created_at > clock_timestamp() - interval '45 seconds' LIMIT 1`,
        [phoneE164],
      );
      if (recent.rowCount) {
        throw new ConflictException('Wait 45 seconds before requesting another SMS code.');
      }

      const codeHash = hashOtp(phoneE164, otp);
      await client.query(
        `INSERT INTO yamu.sms_otp_challenges (phone_e164, role, code_hash, display_name, expires_at)
         VALUES ($1, $2, $3, $4, clock_timestamp() + interval '5 minutes')`,
        [phoneE164, parsed.data.role, codeHash, parsed.data.name ?? null],
      );

    });

    const smsResult = await sendTextLkSms(
      phoneE164,
      `Your Yamu verification code is ${otp}. Valid for 5 minutes. Do not share this code.`,
    );
    return { sent: true, phone: phoneE164, provider: 'text.lk', providerId: smsResult.providerId ?? null, expiresInSeconds: 300 };
  }

  @Post('verify')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async verify(@Body() body: unknown) {
    if (!textLkEnabled()) {
      throw new ConflictException('SMS OTP via Text.lk is not active yet.');
    }
    const parsed = verifySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Enter the 6-digit SMS code.');
    const phoneE164 = normalizeSriLankaPhone(parsed.data.phone);

    const challenge = await this.db.transaction(async client => {
      const row = (await client.query<{
        id: string; code_hash: string; attempts: number; display_name: string | null; expires_at: Date; consumed_at: Date | null;
      }>(
        `SELECT id, code_hash, attempts, display_name, expires_at, consumed_at
         FROM yamu.sms_otp_challenges
         WHERE phone_e164 = $1 AND role = $2
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [phoneE164, parsed.data.role],
      )).rows[0];
      if (!row || row.consumed_at) throw new ConflictException('Request a new SMS code.');
      if (row.expires_at.getTime() <= Date.now()) throw new ConflictException('SMS code expired. Request a new code.');
      if (row.attempts >= 5) throw new ConflictException('Too many incorrect codes. Request a new SMS code.');

      const candidate = Buffer.from(hashOtp(phoneE164, parsed.data.code), 'hex');
      const expected = Buffer.from(row.code_hash, 'hex');
      const match = candidate.length === expected.length && timingSafeEqual(candidate, expected);
      if (!match) {
        await client.query('UPDATE yamu.sms_otp_challenges SET attempts = attempts + 1 WHERE id = $1', [row.id]);
        return null; // Commit the attempt before reporting rejection.
      }
      await client.query('UPDATE yamu.sms_otp_challenges SET consumed_at = clock_timestamp() WHERE id = $1', [row.id]);
      return row;
    });

    if(!challenge)throw new ConflictException('Incorrect SMS code.');
    const displayName = parsed.data.name || challenge.display_name || (parsed.data.role === 'driver' ? 'Yamu Driver' : 'Yamu Rider');
    const session = await issueSupabaseSessionForPhone(phoneE164, parsed.data.role, displayName);

    await this.db.pool.query(
      `INSERT INTO yamu.accounts (id, role, roles, display_name, phone_e164, enabled)
       VALUES ($1, $2, ARRAY[$2]::text[], $3, $4, true)
       ON CONFLICT (id) DO UPDATE SET
         phone_e164 = COALESCE(yamu.accounts.phone_e164, EXCLUDED.phone_e164),
         roles = CASE
           WHEN EXCLUDED.role = ANY(yamu.accounts.roles) THEN yamu.accounts.roles
           ELSE array_append(yamu.accounts.roles, EXCLUDED.role)
         END`,
      [session.userId, parsed.data.role, displayName, phoneE164],
    );

    return {
      verified: true,
      phone: phoneE164,
      email: session.email,
      tokenHash: session.tokenHash,
      type: 'magiclink',
    };
  }
}
