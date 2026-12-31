import {SafetyPolicy} from './SafetyPolicy';
import {receiptState} from './receipt';
import {Operations,useOperations} from './Operations';
import {recoveryLoop} from './recovery';
import {Reports,Statements} from "./Reports";
import {ReleasePolicy} from './ReleasePolicy';
import { FleetMap, type FleetDriver } from './FleetMap';
import { AuditLog } from './AuditLog';
import { Riders } from './Riders';
import { Broadcast } from './Broadcast';
import { PlatformSettings } from './PlatformSettings';
import { Payouts } from './Payouts';
import { BackupAuthenticator } from './BackupAuthenticator';
import { Staff, type StaffScope } from './Staff';
import { CommandPalette, type CommandItem } from './CommandPalette';
import { Privacy } from './Privacy';
import { Promotions } from './Promotions';
import { ConcurrentRides } from './ConcurrentRides';
import { PickupPolicy } from './PickupPolicy';
import { Finance } from './Finance';
import { Categories } from './Categories';
import { Safety } from './Safety';
import { TripSharing } from './TripSharing';
import { Schedules } from './Schedules';
import { PlaceSettings } from './PlaceSettings';
import { Support } from './Support';
import { Verification } from './Verification';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useRef, useState, useCallback, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { icons, logo } from './heritageAssets';
import './heritage.css';
import './style.css';

type TripStatus = 'requested' | 'assigned' | 'arrived' | 'in_progress' | 'completed' | 'cancelled';
type Trip = {
  releases?: { id: string; name: string; reason: 'vehicle' | 'pickup' | 'personal'; releasedAt: string }[];
  refundSupported?: boolean;
  originalFareMinor?: number;
  discountMinor?: number;
  waitingMinor?: number;
  cancellationMinor?: number;
  arrivedAt?: string;
  guestName?: string;
  categoryCode?: string;
  categoryName?: string;
  pickupAt?: string;
  declinedDrivers?: { id: string; name: string }[];
  cancellationReason?: string;
  searchUntil?: string;
  pickupIdentity?: { name: string; plate: string; colour: string; vehicle: string };
  completedStops?: number;
  mapDetails?: {
    ridePackage?: { hours: number; includedKm: number };
    stops?: { latitude: number; longitude: number }[];
    distanceSource?: string;
    pickup?: { latitude: number; longitude: number };
    dropoff?: { latitude: number; longitude: number };
    meters: number;
    baseMinor: number;
    perKmMinor: number;
  };
  id: string;
  pickup: string;
  dropoff: string;
  fareMinor: number;
  tipMinor?: number;
  paymentMethod?: 'cash' | 'lankaqr' | 'card' | 'wallet';
  paymentStatus?: 'pending' | 'paid' | 'failed' | 'refunded';
  cashRecordedAt: string | null;
  status: TripStatus;
  updatedAt: string;
  version: number;
};
type Driver = FleetDriver;

type OpsSummary = {
  pendingKyc: number;
  incompleteKyc: number;
  activeSos: number;
  latestSos?: { id: string; category: string; reporter: string; createdAt: string };
  commissionLocked: number;
  commissionLimitMinor: number;
};

const statuses: Record<TripStatus, string> = {
  requested: 'Waiting for driver',
  assigned: 'Driver assigned',
  arrived: 'At pickup',
  in_progress: 'On trip',
  completed: 'Completed',
  cancelled: 'Cancelled',
};
const apiUrl = import.meta.env.VITE_API_URL;
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const environment = import.meta.env.VITE_APP_ENV ?? 'local';
const currency = new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 0 });
const currencyExact = new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 2 });
const receiptTime = new Intl.DateTimeFormat('en-LK', {
  timeZone: 'Asia/Colombo',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const time = new Intl.DateTimeFormat('en-LK', { timeZone: 'Asia/Colombo', hour: 'numeric', minute: '2-digit' });

function locationLabel(value: string, fallback: string) {
  const trimmed = value.trim();
  if (!trimmed || /^(unknown|undefined|null)( address)?$/i.test(trimmed) || /^[-+]?\d+(\.\d+)?,\s*[-+]?\d+(\.\d+)?$/.test(trimmed))
    return fallback;
  const cleaned = trimmed.replace(/^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}(?:,\s*|\s+)/i, '').trim();
  return cleaned || trimmed;
}

function freshnessLabel(iso?: string | null) {
  if (!iso) return 'No recent GPS';
  const secs = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (secs < 15) return 'Live just now';
  if (secs < 60) return `${secs}s ago`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  return `${Math.floor(secs / 3600)}h ago`;
}

function Sparkline({ values, stroke }: { values: number[]; stroke: string }) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * 96 + 2).toFixed(1)},${(26 - (v / max) * 21).toFixed(1)}`).join(' ');
  return (
    <svg className="kpi-sparkline" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <polyline fill="none" stroke={stroke} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" points={pts} />
    </svg>
  );
}

function RingGauge({ pct, size = 50, color = '#0F766E', sub }: { pct: number; size?: number; color?: string; sub?: string }) {
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = c - (clamped / 100) * c;
  return (
    <div className="ring-wrap" style={{ width: size, height: size }} aria-hidden="true">
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#EAE3D5" strokeWidth="5.5" />
        <circle
          className="fg"
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="5.5"
          strokeDasharray={c.toFixed(1)}
          strokeDashoffset={offset.toFixed(1)}
        />
      </svg>
      <div className="ring-label">
        {Math.round(clamped)}%
        {sub && <div style={{ fontSize: 8.5, fontWeight: 700, color: 'var(--ink-secondary)' }}>{sub}</div>}
      </div>
    </div>
  );
}

function Glyph({ name }: { name: keyof typeof icons }) {
  return <span className="heritage-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons[name] }} />;
}

function IconBadge({
  name,
  tone = 'teal',
  size = '',
  pulse = false,
  pulseTone = '',
}: {
  name: keyof typeof icons;
  tone?: 'teal' | 'amber' | 'emerald' | 'sky' | 'violet' | 'coral';
  size?: '' | 'sm' | 'lg';
  pulse?: boolean;
  pulseTone?: '' | 'coral';
}) {
  return (
    <span className={`icon-badge ${tone}${size ? ' ' + size : ''}`} aria-hidden="true">
      <Glyph name={name} />
      {pulse && <span className={`badge-pulse-dot${pulseTone ? ' ' + pulseTone : ''}`} />}
    </span>
  );
}

function EnvironmentLabel() {
  if (environment === 'production') return null;
  return (
    <span className="environment-label">
      <span aria-hidden="true" /> {environment === 'staging' ? 'Staging' : 'Local'}
    </span>
  );
}

function Brand() {
  return (
    <div className="brand">
      <span className="brand-logo-slot" aria-hidden="true" dangerouslySetInnerHTML={{ __html: logo }} />
      <strong>yamu.taxi</strong>
      <span>Dispatch</span>
    </div>
  );
}

class DispatchAccessError extends Error {}

async function call<T>(auth: SupabaseClient, path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const { data } = await auth.auth.getSession();
  if (!data.session) throw new Error('Sign in to continue.');
  const endpoint =
    environment !== 'staging'
      ? new URL('/v1/' + path, apiUrl)
      : import.meta.env.DEV
        ? '/v1/' + path
        : '/api/dispatch?path=' + encodeURIComponent(path);
  const response = await fetch(endpoint, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(7000)]) : AbortSignal.timeout(7000),
    headers: { Authorization: 'Bearer ' + data.session.access_token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status===403 && path==='staff/redeem')throw new Error('Check the invitation code and verified work email. Ask an administrator for a new code if necessary.');
  if (response.status === 403 && path !== 'me') {
    window.dispatchEvent(new Event('yamu-permission-changed'));
    throw new Error('You do not have permission for this action.');
  }
  if (response.status === 401 || response.status === 403) {
    window.dispatchEvent(new Event('yamu-dispatch-denied'));
    throw new DispatchAccessError('Sign in to continue.');
  }
  if (response.status >= 500) throw new Error('Dispatch is temporarily unavailable. Try again shortly.');
  const result = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(typeof result?.message === 'string' ? result.message : 'Could not load dispatch.');
  if (result === undefined) throw new Error('Could not load dispatch. Try again.');
  return result;
}

function AuthenticatorCode() {
  const [value, setValue] = useState('');
  const remaining = () => 30 - (Math.floor(Date.now() / 1000) % 30);
  const [seconds, setSeconds] = useState(remaining);
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(remaining()), 500);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <label className="auth-code">
      Six-digit authenticator code
      <span className="auth-code-control">
        <input
          name="code"
          value={value}
          onChange={event => setValue(event.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          required
        />
        <span className="auth-code-cells" aria-hidden="true">
          {Array.from({ length: 6 }, (_, index) => (
            <span key={index} data-current={index === value.length}>
              {value[index] ?? '•'}
            </span>
          ))}
        </span>
      </span>
      <span className="auth-code-time" aria-hidden="true">
        <progress max={30} value={seconds} />
        <span>{seconds}s</span>
      </span>
    </label>
  );
}

function SignIn({ auth, onReady }: { auth: SupabaseClient; onReady: (scope: StaffScope) => void }) {
  const [showPassword, setShowPassword] = useState(false);
  const [invite, setInvite] = useState('');
  const [inviteMode, setInviteMode] = useState(false);
  const [factor, setFactor] = useState<{ id: string; qr?: string; secret?: string; name?: string }>();
  const [verifiedFactors, setVerifiedFactors] = useState<{ id: string; name?: string }[]>([]);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function prepareAuthenticator() {
    const { data, error } = await auth.auth.mfa.listFactors();
    if (error) throw new Error('Could not check your authenticator. Please sign in again.');
    if (data.totp.length) {
      const factors = data.totp.map(item => ({ id: item.id, name: item.friendly_name }));
      setVerifiedFactors(factors);
      setFactor(factors[0]);
      return;
    }
    const name = 'Yamu Dispatch ' + environment;
    const pending = data.all.find(item => item.factor_type === 'totp' && item.status === 'unverified' && item.friendly_name === name);
    if (pending) {
      const result = await auth.auth.mfa.unenroll({ factorId: pending.id });
      if (result.error) throw new Error('Could not restart setup. Please sign in again.');
    }
    const enrollment = await auth.auth.mfa.enroll({ factorType: 'totp', friendlyName: name, issuer: name });
    if (enrollment.error) throw new Error('Could not set up an authenticator. Contact your administrator.');
    const { id, totp } = enrollment.data;
    setFactor({ id, qr: totp.qr_code, secret: totp.secret });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setShowPassword(false);
    if (busy) return;
    const input = new FormData(event.currentTarget);
    setError('');
    setBusy(true);
    try {
      if (!factor) {
        const outcome = await auth.auth.signInWithPassword({
          email: String(input.get('email')).trim(),
          password: String(input.get('password')),
        });
        if (outcome.error) throw new Error('Check your email and password, then try again.');
        await prepareAuthenticator();
        return;
      }
      if (!verified) {
        const { error } = await auth.auth.mfa.challengeAndVerify({
          factorId: factor.id,
          code: String(input.get('code')).replace(/\s/g, ''),
        });
        if (error) {
          const code = error.code;
          if (
            ['session_not_found', 'session_expired', 'refresh_token_not_found', 'bad_jwt', 'no_authorization', 'mfa_factor_not_found'].includes(
              code ?? '',
            ) ||
            error.status === 401
          ) {
            await auth.auth.signOut({ scope: 'local' });
            setFactor(undefined);
            setVerified(false);
            throw new Error('Your sign-in session expired. Enter your email and password again.');
          }
          if (code === 'mfa_verification_failed' || code === 'mfa_verification_rejected') {
            throw new Error(
              'Code rejected. Use the current code for Yamu Dispatch ' + environment + ', and check automatic date and time on your phone.',
            );
          }
          if (code === 'mfa_challenge_expired' || code === 'otp_expired')
            throw new Error('Verification expired. Wait for a new code and try again.');
          if (error.status === 429 || code === 'over_request_rate_limit')
            throw new Error('Too many attempts. Wait a minute before trying again.');
          throw new Error('Authenticator service could not verify your session. Try again.');
        }
        setFactor({ id: factor.id });
        setVerified(true);
      }
      if (inviteMode && invite.trim()) {
        await call(auth, 'staff/redeem', { token: invite.trim() });
        setInvite('');
      }
      const user = await call<{ role: string; scope: StaffScope }>(auth, 'me').catch(error => {
        if(error instanceof DispatchAccessError)throw new Error('Staff access is unavailable for this account. Contact an administrator.');
        throw new Error('Could not confirm dispatch access. Retry when the service is available.');
      });
      if (user.role !== 'dispatcher') throw new Error('This account does not have dispatch access.');
      onReady(user.scope);
    } catch (failure) {
      if (!factor) await auth.auth.signOut({ scope: 'local' });
      setError(failure instanceof Error ? failure.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="access">
      <main className="ent-auth-shell">
        <section className="ent-showcase">
          <div>
            <Brand />
            <h1>Admin &amp; Dispatch Gateway</h1>
          </div>
          <div className="security-pillars">
            <div className="security-pillar">
              <Glyph name="shield" />
              <div>
                <strong>Two-factor authentication</strong>
                <p>Verify your staff sign-in with a six-digit authenticator code.</p>
              </div>
            </div>
            <div className="security-pillar">
              <Glyph name="users" />
              <div>
                <strong>Staff access</strong>
                <p>Manage dispatch, 3-asset driver KYC approvals, and safety incidents from your staff account.</p>
              </div>
            </div>
            <div className="security-pillar">
              <Glyph name="lock" />
              <div>
                <strong>Trip and settlement records</strong>
                <p>Review ride receipts, commission caps, and driver settlements.</p>
              </div>
            </div>
          </div>
          <footer className="admin-auth-footer">
            <EnvironmentLabel />
          </footer>
        </section>
        <section className="ent-stage">
          <form className="ent-card access-form" onSubmit={submit}>
            {verified ? (
              <h2>Authenticator verified</h2>
            ) : factor ? (
              <>
                <h2>{factor.qr ? 'Set up your authenticator' : 'Verify your sign-in'}</h2>
                {verifiedFactors.length > 1 && !factor.qr && (
                  <label>
                    Authenticator
                    <select
                      value={factor.id}
                      disabled={busy}
                      onChange={event => {
                        const selected = verifiedFactors.find(item => item.id === event.target.value);
                        if (selected) {
                          setFactor(selected);
                          setError('');
                        }
                      }}
                    >
                      {verifiedFactors.map((item, index) => (
                        <option key={item.id} value={item.id}>
                          {item.name || 'Authenticator ' + (index + 1)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {!factor.qr && <p>Use the current code for {factor.name ?? 'Yamu Dispatch ' + environment}.</p>}
                {factor.qr && (
                  <div className="enrollment">
                    <p>
                      In Google Authenticator, tap <strong>+</strong>, choose <strong>Scan a QR code</strong> and scan this image.
                    </p>
                    <img src={factor.qr} alt="QR code for your Yamu Dispatch authenticator" />
                    <details>
                      <summary>Can’t scan? Use a setup key</summary>
                      <p>Choose a time-based key and enter this private key in your authenticator.</p>
                      <code>{factor.secret}</code>
                    </details>
                  </div>
                )}
                <AuthenticatorCode key={factor.id} />
              </>
            ) : (
              <>
                <div className="filters">
                  <button type="button" className="secondary" aria-pressed={!inviteMode} onClick={() => setInviteMode(false)}>
                    Sign in
                  </button>
                  <button type="button" className="secondary" aria-pressed={inviteMode} onClick={() => setInviteMode(true)}>
                    Staff invitation
                  </button>
                </div>
                <h2>{inviteMode ? 'Accept staff invitation' : 'Sign in to Yamu Admin'}</h2>
                {inviteMode && (
                  <label>
                    Invitation code
                    <input value={invite} onChange={e => setInvite(e.target.value)} required minLength={43} maxLength={43} />
                  </label>
                )}
                <p className="sub">Use your invited staff account. New staff access is issued by your administrator.</p>
                {inviteMode && (
                  <p className="sub">Confirm your work email and set your password with your administrator before redeeming an invitation.</p>
                )}
                <label>
                  Work email
                  <input type="email" name="email" autoComplete="username" placeholder="dispatcher@yamu.taxi" required />
                </label>
                <div className="password-field">
                  <label htmlFor="staff-password">Password</label>
                  <div>
                    <input
                      id="staff-password"
                      type={showPassword ? 'text' : 'password'}
                      name="password"
                      autoComplete="current-password"
                      placeholder="Enter your password"
                      required
                    />
                    <button
                      className="secondary password-visibility"
                      type="button"
                      aria-controls="staff-password"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      title={showPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowPassword(visible => !visible)}
                    >
                      <svg
                        aria-hidden="true"
                        width="21"
                        height="21"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M2 12Q6 5 12 5T22 12Q18 19 12 19T2 12Z" />
                        <circle cx="12" cy="12" r="3" />
                        {showPassword && <path d="M3 3L21 21" />}
                      </svg>
                    </button>
                  </div>
                </div>
              </>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="primary" disabled={busy}>
              <Glyph name={factor ? 'shield' : 'lock'} /> {busy ? 'Checking…' : verified ? 'Retry dispatch access' : factor ? 'Verify' : 'Continue'}
            </button>
            {factor && !verified && (
              <p className="sub">Lost your authenticator? Contact your administrator for identity verification and a secure reset.</p>
            )}
            {factor && (
              <button
                className="secondary"
                type="button"
                disabled={busy}
                onClick={async () => {
                  await auth.auth.signOut({ scope: 'local' });
                  setFactor(undefined);
                  setVerifiedFactors([]);
                  setVerified(false);
                  setError('');
                }}
              >
                Back to sign-in
              </button>
            )}
          </form>
        </section>
      </main>
    </div>
  );
}

type MatchingRoute = { id: string; pickup: string; dropoff: string; configured: boolean; enabled: boolean };

type PriorityTier = 'Platinum' | 'Gold' | 'Silver' | 'Standard';
type CategoryRatings = Partial<Record<'vehicle' | 'driving' | 'punctuality' | 'service', number>>;
type AdminDriverPriorityRow = {
  driverId: string;
  name: string;
  plate: string;
  vehicle: string;
  tier: PriorityTier;
  priorityScore: number;
  bestTripEligible: boolean;
  avgRating: number | null;
  totalRatings: number;
  categoryAverages: Record<'vehicle' | 'driving' | 'punctuality' | 'service', number | null>;
  topBadges: Array<{ code: string; count: number }>;
  commissionDueMinor: number;
  commissionLimitMinor: number;
  commissionRatio?: number;
  verifiedSettlements: number;
  breakdown?: { ratingPoints: number; commissionPoints: number; reliabilityPoints: number };
  completedRides?: number;
};
type CategoryReviewItem = {
  id: string;
  tripId: string;
  createdAt: string;
  stars: number;
  comment: string;
  driver: string;
  categories?: string[];
  categoryRatings?: CategoryRatings;
};

const REVIEW_TAG_META: Record<string, { label: string; positive: boolean }> = {
  clean_vehicle: { label: 'Clean Vehicle', positive: true },
  safe_driving: { label: 'Safe Driving', positive: true },
  polite_friendly: { label: 'Polite & Friendly', positive: true },
  on_time: { label: 'On-Time Pickup', positive: true },
  smooth_route: { label: 'Smooth Route', positive: true },
  great_ac: { label: 'Great AC', positive: true },
  late_arrival: { label: 'Late Arrival', positive: false },
  cleanliness_issue: { label: 'Cleanliness Issue', positive: false },
  route_issue: { label: 'Route Issue', positive: false },
  unsafe_driving: { label: 'Driving Safety', positive: false },
  fare_issue: { label: 'Fare Issue', positive: false },
};

function CategoryReviewsPanel({ auth }: { auth: SupabaseClient }) {
  const [items, setItems] = useState<CategoryReviewItem[]>();
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(
    async (before?: string) => {
      setBusy(true);
      setError('');
      try {
        const page = await call<{ items: CategoryReviewItem[]; next: string | null }>(auth, 'admin/feedback', {
          list: 'reviews',
          ...(before ? { before } : {}),
        });
        setItems(prev => (before && prev ? [...prev, ...page.items] : page.items));
        setNextCursor(page.next);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load category reviews.');
      } finally {
        setBusy(false);
      }
    },
    [auth],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="surface matching" style={{ display: 'grid', gap: 16 }}>
      <div className="section-head">
        <div className="title-group">
          <IconBadge name="star" tone="amber" />
          <div>
            <h2>Rider Reviews &amp; Category Ratings</h2>
            <span className="sub">Structured multi-category rider feedback and driver sub-rating scores</span>
          </div>
        </div>
        <button type="button" className="secondary btn-sm" disabled={busy} onClick={() => void load()}>
          <Glyph name="refresh" /> {busy ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {error && (
        <p className="error" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}
      {!items && busy ? (
        <Loading label="Loading category reviews…" />
      ) : items && !items.length ? (
        <p className="empty">No rider reviews recorded yet.</p>
      ) : (
        <div className="grid-2">
          {items?.map(item => {
            const tags = Array.isArray(item.categories) ? item.categories : [];
            const sub = item.categoryRatings ?? {};
            const subEntries = (
              [
                ['vehicle', 'Vehicle'],
                ['driving', 'Driving'],
                ['punctuality', 'Punctuality'],
                ['service', 'Service'],
              ] as const
            ).filter(([k]) => typeof sub[k] === 'number');
            return (
              <article key={item.id} className="soft-tile">
                <div className="section-head">
                  <div>
                    <strong style={{ color: 'var(--brand-primary)', fontSize: 15 }}>{item.driver}</strong>
                    <div className="sub">
                      {receiptTime.format(new Date(item.createdAt))}
                    </div>
                  </div>
                  <span className={'pill ' + (item.stars >= 4 ? 'pill-ok' : item.stars === 3 ? 'pill-warn' : 'pill-danger')}>
                    ★ {item.stars}.0
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 13.5, color: 'var(--ink)' }}>
                  {item.comment ? `“${item.comment}”` : 'Structured category rating submitted without written comment.'}
                </p>
                {subEntries.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {subEntries.map(([key, label]) => (
                      <span key={key} className="pill pill-neutral">
                        {label} ★{sub[key]}
                      </span>
                    ))}
                  </div>
                )}
                {tags.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {tags.map(code => {
                      const meta = REVIEW_TAG_META[code] ?? { label: code.replaceAll('_', ' '), positive: true };
                      return (
                        <span key={code} className={'pill ' + (meta.positive ? 'pill-ok' : 'pill-danger')}>
                          {meta.positive ? '✓ ' : '! '}
                          {meta.label}
                        </span>
                      );
                    })}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
      {nextCursor && (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <button type="button" className="secondary" disabled={busy} onClick={() => void load(nextCursor)}>
            Show Older Reviews
          </button>
        </div>
      )}
    </section>
  );
}

function DriversFleetPanel({ drivers, loading }: { drivers?: Driver[]; loading: boolean }) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'online' | 'available' | 'offline'>('all');
  const [q, setQ] = useState('');

  if (loading && !drivers) {
    return (
      <section className="surface matching">
        <Loading label="Loading live fleet roster…" />
      </section>
    );
  }

  const all = drivers ?? [];
  const onlineCount = all.filter(d => d.online).length;
  const availableCount = all.filter(d => d.online && d.available).length;
  const offlineCount = all.length - onlineCount;
  const needle = q.trim().toLowerCase();

  const visible = all.filter(d => {
    if (statusFilter === 'online' && !d.online) return false;
    if (statusFilter === 'available' && !(d.online && d.available)) return false;
    if (statusFilter === 'offline' && d.online) return false;
    if (needle && ![d.displayName, d.plate ?? '', d.vehicle ?? '', d.categoryCode ?? ''].some(v => v.toLowerCase().includes(needle)))
      return false;
    return true;
  });

  return (
    <section className="surface matching" style={{ display: 'grid', gap: 16 }}>
      <div className="section-head">
        <div className="title-group">
          <IconBadge name="car" tone="emerald" pulse={onlineCount > 0} />
          <div>
            <h2>Live Fleet Roster</h2>
            <span className="sub">
              {onlineCount} online · {availableCount} ready for dispatch · {offlineCount} offline
            </span>
          </div>
        </div>
        <div className="seg-bar" role="group" aria-label="Filter fleet by availability">
          {(
            [
              ['all', `All (${all.length})`],
              ['online', `Online (${onlineCount})`],
              ['available', `Available (${availableCount})`],
              ['offline', `Offline (${offlineCount})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={'seg-btn' + (statusFilter === key ? ' active' : '')}
              aria-pressed={statusFilter === key}
              onClick={() => setStatusFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <label style={{ maxWidth: 420 }}>
        Filter fleet
        <input
          type="search"
          placeholder="Search driver name, registration plate, or vehicle…"
          value={q}
          onChange={e => setQ(e.target.value)}
        />
      </label>

      {!visible.length ? (
        <p className="empty">No drivers match this fleet filter.</p>
      ) : (
        <div className="grid-2">
          {visible.map(d => {
            const paused = Boolean(d.offerResumeAt);
            const stateTone = paused ? 'pill-warn' : d.online && d.available ? 'pill-ok' : d.online ? 'pill-sky' : 'pill-neutral';
            const stateLabel = paused
              ? `Offers paused until ${new Date(d.offerResumeAt!).toLocaleTimeString()}`
              : d.online && d.available
                ? 'Online · Ready'
                : d.online
                  ? 'On Trip / Busy'
                  : d.available
                    ? 'Manual Dispatch'
                    : 'Offline';
            return (
              <article key={d.id} className="soft-tile">
                <div className="section-head">
                  <div className="title-group">
                    <IconBadge
                      name={d.categoryCode === 'tuk' ? 'tuk' : d.categoryCode === 'xl' || d.categoryCode === 'van' ? 'van' : 'car'}
                      tone={d.online && d.available ? 'emerald' : d.online ? 'amber' : 'teal'}
                      size="sm"
                      pulse={Boolean(d.online)}
                    />
                    <div>
                      <strong style={{ color: 'var(--brand-primary)', fontSize: 15 }}>{d.displayName}</strong>
                      <div className="sub">
                        {d.plate ? <code>{d.plate}</code> : 'No plate'}{' '}
                        {d.vehicle ? `· ${d.vehicle}` : d.categoryCode ? `· ${d.categoryCode.toUpperCase()}` : ''}
                      </div>
                    </div>
                  </div>
                  <span className={`pill ${stateTone}`}>{stateLabel}</span>
                </div>
                <div className="section-head" style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                  <span>Class: <strong>{(d.categoryCode ?? 'standard').toUpperCase()}</strong></span>
                  <span>GPS: <strong>{freshnessLabel(d.capturedAt)}</strong></span>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

function DriverPriorityPanel({ auth, showReviews = true }: { auth: SupabaseClient; showReviews?: boolean }) {
  const [rows, setRows] = useState<AdminDriverPriorityRow[]>();
  const [tierFilter, setTierFilter] = useState<'ALL' | PriorityTier>('ALL');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      setRows(await call<AdminDriverPriorityRow[]>(auth, 'admin/driver-priority'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load driver priority rankings.');
    } finally {
      setBusy(false);
    }
  }, [auth]);

  useEffect(() => {
    void load();
  }, [load]);

  const all = rows ?? [];
  const filtered = tierFilter === 'ALL' ? all : all.filter(r => r.tier === tierFilter);
  const bestEligibleCount = all.filter(r => r.bestTripEligible).length;
  const avgScore = all.length ? Math.round(all.reduce((s, r) => s + r.priorityScore, 0) / all.length) : 0;
  const cleanCommissionCount = all.filter(r => {
    const ratio = r.commissionRatio ?? (r.commissionLimitMinor > 0 ? r.commissionDueMinor / r.commissionLimitMinor : 0);
    return ratio < 0.4;
  }).length;
  const totalSettlements = all.reduce((s, r) => s + r.verifiedSettlements, 0);

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <section className="surface matching" style={{ display: 'grid', gap: 16 }}>
        <div className="section-head">
          <div className="title-group">
            <IconBadge name="star" tone="violet" />
            <div>
              <h2>Driver Priority &amp; Best-Trip Dispatch Ranking</h2>
              <span className="sub">
                Platinum &amp; Gold partners with high category ratings and clean commission discipline receive priority on Best Trips
              </span>
            </div>
          </div>
          <button type="button" className="secondary btn-sm" disabled={busy} onClick={() => void load()}>
            <Glyph name="refresh" /> {busy ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        {error && (
          <p className="error" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        )}

        <div className="kpi-grid">
          <article className="kpi-card">
            <div className="kpi-top">
              <IconBadge name="star" tone="violet" size="sm" />
              <span className="pill pill-violet">Platinum &amp; Gold</span>
            </div>
            <div className="kpi-sub">Best-Trip Eligible</div>
            <div className="kpi-value">{rows ? bestEligibleCount : '—'}</div>
          </article>
          <article className="kpi-card">
            <div className="kpi-top">
              <IconBadge name="chart" tone="teal" size="sm" />
              <span className="pill pill-neutral">{all.length} drivers</span>
            </div>
            <div className="kpi-sub">Avg Priority Score</div>
            <div className="kpi-value">{rows ? `${avgScore}/100` : '—'}</div>
          </article>
          <article className="kpi-card">
            <div className="kpi-top">
              <IconBadge name="shield" tone="emerald" size="sm" />
              <span className="pill pill-ok">&lt;40% Cap</span>
            </div>
            <div className="kpi-sub">Clean Commission</div>
            <div className="kpi-value">{rows ? cleanCommissionCount : '—'}</div>
          </article>
          <article className="kpi-card">
            <div className="kpi-top">
              <IconBadge name="cash" tone="amber" size="sm" />
              <span className="pill pill-warn">Verified</span>
            </div>
            <div className="kpi-sub">Paid Settlements</div>
            <div className="kpi-value">{rows ? totalSettlements : '—'}</div>
          </article>
        </div>

        <div className="seg-bar" role="group" aria-label="Filter priority tiers">
          {(['ALL', 'Platinum', 'Gold', 'Silver', 'Standard'] as const).map(tier => (
            <button
              key={tier}
              type="button"
              className={'seg-btn' + (tierFilter === tier ? ' active' : '')}
              aria-pressed={tierFilter === tier}
              onClick={() => setTierFilter(tier)}
            >
              {tier === 'ALL' ? `All (${all.length})` : `${tier} (${all.filter(r => r.tier === tier).length})`}
            </button>
          ))}
        </div>

        {!rows && busy ? (
          <Loading label="Calculating driver priority scores…" />
        ) : !filtered.length ? (
          <p className="empty">No drivers match this priority tier.</p>
        ) : (
          <div className="grid-2">
            {filtered.map((d, index) => {
              const ratio = d.commissionRatio ?? (d.commissionLimitMinor > 0 ? d.commissionDueMinor / d.commissionLimitMinor : 0);
              const ratioPct = Math.min(100, Math.round(ratio * 100));
              const tierPill =
                d.tier === 'Platinum' ? 'pill-violet' : d.tier === 'Gold' ? 'pill-warn' : d.tier === 'Silver' ? 'pill-sky' : 'pill-neutral';
              const capColor = ratioPct >= 100 ? '#DC2626' : ratioPct >= 65 ? '#D97706' : '#047857';
              return (
                <article key={d.driverId} className="soft-tile">
                  <div className="section-head">
                    <div className="title-group">
                      <span className="verification-avatar">#{index + 1}</span>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong style={{ color: 'var(--brand-primary)', fontSize: 15 }}>{d.name}</strong>
                          <span className={`pill ${tierPill}`}>
                            {d.tier} · {d.priorityScore}/100
                          </span>
                        </div>
                        <div className="sub">
                          {d.plate ? <code>{d.plate}</code> : null} {d.vehicle ? `· ${d.vehicle}` : ''}
                        </div>
                      </div>
                    </div>
                    <span className={'pill ' + (d.bestTripEligible ? 'pill-ok' : 'pill-danger')}>
                      {d.bestTripEligible ? '★ Best-Trip Eligible' : 'Hold · Comm Cap'}
                    </span>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-around',
                      background: '#FFFFFF',
                      borderRadius: 16,
                      padding: '12px 10px',
                      border: '1px solid var(--border)',
                      gap: 8,
                    }}
                  >
                    <div style={{ textAlign: 'center' }}>
                      <RingGauge pct={d.priorityScore} size={52} color={d.bestTripEligible ? '#6D28D9' : '#DC2626'} />
                      <div className="sub" style={{ fontSize: 10.5, marginTop: 3 }}>Priority</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                      <RingGauge pct={ratioPct} size={52} color={capColor} />
                      <div className="sub" style={{ fontSize: 10.5, marginTop: 3 }}>Comm Cap</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--brand-primary)', fontFamily: 'var(--font-display)' }}>
                        ★ {d.avgRating != null ? d.avgRating.toFixed(2) : 'New'}
                      </div>
                      <div className="sub" style={{ fontSize: 10.5 }}>{d.totalRatings} ratings</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 14, fontWeight: 800, color: capColor }}>
                        {currency.format(d.commissionDueMinor / 100)}
                      </div>
                      <div className="sub" style={{ fontSize: 10.5 }}>{d.verifiedSettlements} settled</div>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6 }}>
                    {(
                      [
                        ['vehicle', 'Vehicle'],
                        ['driving', 'Driving'],
                        ['punctuality', 'On-Time'],
                        ['service', 'Service'],
                      ] as const
                    ).map(([key, label]) => (
                      <div
                        key={key}
                        style={{
                          background: '#FFFFFF',
                          border: '1px solid var(--border)',
                          borderRadius: 12,
                          padding: '6px 4px',
                          textAlign: 'center',
                        }}
                      >
                        <div style={{ fontSize: 10, color: 'var(--ink-secondary)', fontWeight: 700 }}>{label}</div>
                        <strong style={{ fontSize: 12, color: 'var(--brand-primary)' }}>
                          {d.categoryAverages[key] != null ? `★ ${d.categoryAverages[key]!.toFixed(1)}` : '—'}
                        </strong>
                      </div>
                    ))}
                  </div>

                  {d.breakdown && (
                    <div className="sub" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 11.5 }}>
                      <span>Ratings: <strong>{d.breakdown.ratingPoints}/50</strong></span>
                      <span>Commission: <strong>{d.breakdown.commissionPoints}/35</strong></span>
                      <span>Reliability: <strong>{d.breakdown.reliabilityPoints}/15</strong></span>
                      {typeof d.completedRides === 'number' && <span>Rides: <strong>{d.completedRides}</strong></span>}
                    </div>
                  )}

                  {d.topBadges.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {d.topBadges.map(badge => {
                        const meta = REVIEW_TAG_META[badge.code] ?? { label: badge.code.replaceAll('_', ' '), positive: true };
                        return (
                          <span key={badge.code} className="pill pill-ok" style={{ fontSize: 10.5 }}>
                            ✓ {meta.label} ×{badge.count}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
      {showReviews && <CategoryReviewsPanel auth={auth} />}
    </div>
  );
}

type MapRate = {
  routeChangesEnabled?: boolean;
  id: string;
  pickup: string;
  dropoff: string;
  enabled: boolean;
  baseLkr: number;
  kmLkr: number;
  radiusKm: number;
  geofencePolygon?: [number, number][] | null;
};
type LandmarkRow = {
  id: string;
  routeId: string;
  routeName: string;
  name: string;
  category: string;
  latitude: number;
  longitude: number;
  enabled: boolean;
};

function FareSimulator({ auth }: { auth: SupabaseClient }) {
  const [data, setData] = useState<{ routes: MapRate[]; categories: { code: string; name: string; multiplier: number; enabled: boolean }[] }>();
  const [error, setError] = useState(false);
  const [routeId, setRouteId] = useState('');
  const [distance, setDistance] = useState('5');
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      call<MapRate[]>(auth, 'admin/map-settings', undefined, controller.signal),
      call<{ categories: { code: string; name: string; multiplier: number; enabled: boolean }[] }>(
        auth,
        'admin/categories',
        undefined,
        controller.signal,
      ),
    ])
      .then(([routes, vehicles]) => {
        if (!controller.signal.aborted) setData({ routes, categories: vehicles.categories });
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [auth]);
  if (error) return <p className="error" role="alert">Could not load fares. Reopen the simulator to try again.</p>;
  if (!data) return <Loading label="Loading fares…" />;
  const route = data.routes.find(item => item.id === routeId) ?? data.routes[0];
  if (!route) return <p className="empty">Add a service area to estimate fares.</p>;
  const meters = Math.round(Number(distance) * 1000);
  return (
    <section className="surface matching fare-simulator">
      <div className="simulator-inputs">
        <label>
          Service route
          <select value={route.id} onChange={event => setRouteId(event.target.value)}>
            {data.routes.map(item => (
              <option key={item.id} value={item.id}>
                {item.pickup} → {item.dropoff}
              </option>
            ))}
          </select>
        </label>
        <label>
          Trip distance (km)
          <input type="number" min=".1" max="500" step=".1" value={distance} onChange={event => setDistance(event.target.value)} />
        </label>
      </div>
      <div className="simulator-results">
        {data.categories.map(category => {
          const valid = meters >= 100 && meters <= 500000;
          const base = Math.round(route.baseLkr * category.multiplier);
          const perKm = Math.round(route.kmLkr * category.multiplier);
          const icon = category.code === 'tuk' ? 'tuk' : category.code === 'xl' || category.code === 'van' ? 'van' : 'car';
          return (
            <article className="receipt" key={category.code}>
              <strong>
                <Glyph name={icon} /> {category.name}
              </strong>
              <span>{category.enabled ? 'Available for quotes' : 'Currently unavailable'}</span>
              <strong style={{ fontSize: 18, color: 'var(--brand-primary)', fontFamily: 'var(--font-display)' }}>
                {valid ? currencyExact.format((base + Math.round((meters * perKm) / 1000)) / 100) : 'Enter a valid distance'}
              </strong>
            </article>
          );
        })}
      </div>
      <p className="sub">Estimate from configured route fares and the entered distance.</p>
    </section>
  );
}

function MapRates({ auth }: { auth: SupabaseClient }) {
  const [usage, setUsage] = useState<{
    today: number;
    month: number;
    enabled: boolean;
    dailyLimit: number;
    monthlyLimit: number;
    traffic: { today: number; month: number; dailyLimit: number; monthlyLimit: number };
    geocoding: { today: number; month: number; enabled: boolean; dailyLimit: number; monthlyLimit: number };
  }>();
  const [rates, setRates] = useState<MapRate[]>();
  const [landmarks, setLandmarks] = useState<LandmarkRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function load(change?: object) {
    setBusy(true);
    setMessage('');
    try {
      setUsage(await call(auth, 'admin/google-maps-usage'));
      setRates(await call<MapRate[]>(auth, 'admin/map-settings', change));
      setLandmarks(await call<LandmarkRow[]>(auth, 'admin/landmarks'));
      if (change) setMessage('Saved. New quotes use these settings.');
    } catch {
      setMessage('Unable to confirm map settings. Refresh before editing.');
      setRates(undefined);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="surface matching"
      onToggle={e => {
        if (e.currentTarget.open && !busy) void load();
      }}
    >
      <summary>Map bookings and fares</summary>
      <p className="sub" style={{ marginTop: 6 }}>
        Both pins must be inside the radius around the pickup. Road-distance fares apply when Google Routes is enabled. Preset fares stay unchanged.
      </p>
      {usage && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          <span className="pill pill-neutral">
            Google Routes {usage.enabled ? 'ON' : 'OFF'} · {usage.today}/{usage.dailyLimit} today
          </span>
          {usage.traffic && (
            <span className="pill pill-sky">
              Traffic ETA · {usage.traffic.today}/{usage.traffic.dailyLimit} today
            </span>
          )}
          <span className="pill pill-neutral">
            Geocoding {usage.geocoding.enabled ? 'ON' : 'OFF'} · {usage.geocoding.today}/{usage.geocoding.dailyLimit} today
          </span>
        </div>
      )}
      {message && (
        <p className="feedback" role="status">
          {message}
        </p>
      )}
      {!rates && (
        <button className="secondary" disabled={busy} onClick={() => void load()} style={{ marginTop: 10 }}>
          Refresh settings
        </button>
      )}
      {rates?.length === 0 && <p className="empty">Configure pickup coordinates to add a service area.</p>}
      {rates?.map(rate => {
        const surge = (rate as MapRate & { surgePercent?: number }).surgePercent ?? 100;
        return (
          <form
            className="map-rate"
            key={JSON.stringify(rate)}
            onSubmit={event => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              const polyRaw = String(fields.get('polygon') || '').trim();
              let geofencePolygon: [number, number][] | null | undefined = undefined;
              if (polyRaw === '') geofencePolygon = null;
              else {
                try {
                  const parsed = JSON.parse(polyRaw);
                  if (!Array.isArray(parsed) || parsed.length < 3) throw new Error('Polygon needs at least 3 [lat, lng] pairs.');
                  geofencePolygon = parsed;
                } catch (err) {
                  setMessage(err instanceof Error ? err.message : 'Invalid polygon JSON.');
                  return;
                }
              }
              void load({
                routeId: rate.id,
                enabled: fields.has('enabled'),
                routeChangesEnabled: fields.has('routeChangesEnabled'),
                baseLkr: Number(fields.get('base')),
                kmLkr: Number(fields.get('km')),
                radiusKm: Number(fields.get('radius')),
                surgePercent: Number(fields.get('surge') || 100),
                geofencePolygon,
              });
            }}
          >
            <div className="category-card-head" style={{ gridColumn: '1 / -1' }}>
              <strong>
                {rate.pickup} → {rate.dropoff}
              </strong>
              <span className={surge > 100 ? 'pill pill-warn' : 'pill pill-ok'}>
                {(surge / 100).toFixed(2)}x {surge > 100 ? 'Peak' : 'Normal'}
              </span>
            </div>
            <label>
              <input type="checkbox" name="enabled" defaultChecked={rate.enabled} /> Allow map bookings
            </label>
            <label>
              <input type="checkbox" name="routeChangesEnabled" defaultChecked={rate.routeChangesEnabled ?? true} /> Allow active route changes
            </label>
            <label>
              Radius (km)
              <input type="number" required min="1" max="100" name="radius" defaultValue={rate.radiusKm} />
            </label>
            <label>
              Base (LKR)
              <input type="number" required min="0" max="10000" name="base" defaultValue={rate.baseLkr} />
            </label>
            <label>
              Per km (LKR)
              <input type="number" required min="1" max="10000" name="km" defaultValue={rate.kmLkr} />
            </label>
            <label>
              Surge % (100–200)
              <input type="number" required min="100" max="200" step="5" name="surge" defaultValue={surge} />
            </label>
            <label>
              Custom polygon geofence JSON (optional `[[lat,lng],...]`)
              <input
                name="polygon"
                defaultValue={rate.geofencePolygon ? JSON.stringify(rate.geofencePolygon) : ''}
                placeholder="[[6.98,81.04],[7.00,81.04],[7.00,81.07]]"
              />
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button disabled={busy} className="primary">
                Save map fares
              </button>
              {surge > 100 && (
                <button
                  type="button"
                  disabled={busy}
                  className="secondary"
                  onClick={() =>
                    void load({
                      routeId: rate.id,
                      enabled: rate.enabled,
                      routeChangesEnabled: rate.routeChangesEnabled ?? true,
                      baseLkr: rate.baseLkr,
                      kmLkr: rate.kmLkr,
                      radiusKm: rate.radiusKm,
                      surgePercent: 100,
                    })
                  }
                >
                  Reset to 1.00x
                </button>
              )}
            </div>
          </form>
        );
      })}
      {rates && rates.length > 0 && (
        <div className="map-rate">
          <div className="category-card-head" style={{ gridColumn: '1 / -1' }}>
            <strong>Quick pickup landmarks &amp; entrances</strong>
            <span className="pill pill-neutral">{landmarks.length} saved</span>
          </div>
          <form
            style={{ display: 'grid', gap: 10, gridColumn: '1 / -1', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 165px), 1fr))', alignItems: 'end' }}
            onSubmit={async event => {
              event.preventDefault();
              const form = event.currentTarget;
              const fields = new FormData(form);
              setBusy(true);
              setMessage('');
              try {
                setLandmarks(
                  await call<LandmarkRow[]>(auth, 'admin/landmarks', {
                    routeId: String(fields.get('routeId')),
                    name: String(fields.get('name') || '').trim(),
                    category: String(fields.get('category') || 'landmark').trim(),
                    latitude: Number(fields.get('latitude')),
                    longitude: Number(fields.get('longitude')),
                  }),
                );
                form.reset();
                setMessage('Pickup landmark added.');
              } catch (e) {
                setMessage(e instanceof Error ? e.message : 'Could not add landmark.');
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              Service zone
              <select name="routeId" required>
                {rates.map(r => (
                  <option key={r.id} value={r.id}>
                    {r.pickup} → {r.dropoff}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Landmark / Entrance name
              <input name="name" placeholder="Badulla Bus Stand Gate 1" required maxLength={80} />
            </label>
            <label>
              Category
              <input name="category" defaultValue="gate" placeholder="gate / station / hotel" maxLength={30} />
            </label>
            <label>
              Latitude
              <input name="latitude" type="number" step="0.0001" required placeholder="6.9896" />
            </label>
            <label>
              Longitude
              <input name="longitude" type="number" step="0.0001" required placeholder="81.0558" />
            </label>
            <button disabled={busy} className="primary">
              Add landmark
            </button>
          </form>
          {landmarks.length > 0 && (
            <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'grid', gap: 6, gridColumn: '1 / -1' }}>
              {landmarks.map(l => (
                <li
                  key={l.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 12px',
                    borderRadius: 12,
                    background: 'var(--bg-surface-2)',
                  }}
                >
                  <span>
                    <strong>{l.name}</strong> <small className="sub">({l.routeName} · {l.category})</small>
                  </span>
                  <button
                    type="button"
                    className="secondary btn-sm"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        setLandmarks(await call<LandmarkRow[]>(auth, 'admin/landmarks', { id: l.id, enabled: !l.enabled }));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {l.enabled ? 'Disable' : 'Enable'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <form
        className="map-rate"
        onSubmit={async event => {
          event.preventDefault();
          const form = event.currentTarget;
          const fields = new FormData(form);
          setBusy(true);
          setMessage('');
          try {
            await call(auth, 'admin/pricing-plans', {
              pickup: String(fields.get('pickup') || '').trim(),
              dropoff: String(fields.get('dropoff') || '').trim(),
              latitude: Number(fields.get('latitude')),
              longitude: Number(fields.get('longitude')),
              baseLkr: Number(fields.get('base')),
              kmLkr: Number(fields.get('km')),
              radiusKm: Number(fields.get('radius')),
              surgePercent: Number(fields.get('surge') || 100),
            });
            form.reset();
            await load();
            setMessage('New pricing plan created and enabled.');
          } catch (e) {
            setMessage(e instanceof Error ? e.message : 'Could not create pricing plan.');
            setBusy(false);
          }
        }}
      >
        <div className="category-card-head" style={{ gridColumn: '1 / -1' }}>
          <strong>Create pricing plan / service zone</strong>
          <span className="pill pill-warn">New plan</span>
        </div>
        <label>
          Zone / Pickup hub
          <input name="pickup" placeholder="Galle Fort" required maxLength={80} />
        </label>
        <label>
          Default destination
          <input name="dropoff" placeholder="Unawatuna" required maxLength={80} />
        </label>
        <label>
          Center latitude
          <input name="latitude" type="number" step="0.0001" defaultValue="6.9271" required />
        </label>
        <label>
          Center longitude
          <input name="longitude" type="number" step="0.0001" defaultValue="79.8612" required />
        </label>
        <label>
          Radius (km)
          <input name="radius" type="number" min="1" max="100" defaultValue="25" required />
        </label>
        <label>
          Base fare (LKR)
          <input name="base" type="number" min="0" max="10000" defaultValue="250" required />
        </label>
        <label>
          Per km (LKR)
          <input name="km" type="number" min="1" max="10000" defaultValue="110" required />
        </label>
        <label>
          Surge % (100–200)
          <input name="surge" type="number" min="100" max="200" step="5" defaultValue="100" required />
        </label>
        <button disabled={busy} className="primary">
          Create pricing plan
        </button>
      </form>
    </details>
  );
}

function Matching({ auth }: { auth: SupabaseClient }) {
  const [routes, setRoutes] = useState<MatchingRoute[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function load(route?: MatchingRoute) {
    setBusy(true);
    setError('');
    try {
      const change = route ? { routeId: route.id, enabled: !route.enabled } : undefined;
      setRoutes(await call<MatchingRoute[]>(auth, 'admin/matching', change));
    } catch {
      setError('Could not confirm automatic offers. Refresh settings.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="surface matching"
      onToggle={event => {
        if (event.currentTarget.open && !busy) void load();
      }}
    >
      <summary>Automatic driver offers</summary>
      <p className="sub" style={{ marginTop: 6 }}>
        Offer rides to available drivers within 5 km. For the first 5 minutes, fresh location updates can trigger another offer if none is pending.
        Drivers have 45 seconds to accept. You can still dispatch manually.
      </p>
      <button className="secondary btn-sm" disabled={busy} onClick={() => void load()} style={{ marginTop: 10 }}>
        Refresh settings
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {routes.map(route => (
        <div key={route.id} className="soft-tile" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>
            {route.pickup} → {route.dropoff}
          </strong>
          <button
            className={route.enabled ? 'secondary btn-sm' : 'primary btn-sm'}
            disabled={busy || !!error || !route.configured}
            onClick={() => void load(route)}
          >
            {!route.configured ? 'Pickup coordinates required' : route.enabled ? 'Pause automatic offers' : 'Enable automatic offers'}
          </button>
        </div>
      ))}
    </details>
  );
}

function SectionTabs({
  id,
  label,
  tabs,
  forcedTab,
}: {
  id: string;
  label: string;
  tabs: { key?: string; label: string; icon: keyof typeof icons; badge?: string; content: ReactNode }[];
  forcedTab?: { key: string; seq: number };
}) {
  const [selected, setSelected] = useState(0);
  useEffect(() => {
    if (!forcedTab) return;
    const idx = tabs.findIndex(t => t.key === forcedTab.key);
    if (idx >= 0) setSelected(idx);
  }, [forcedTab]);
  const openPanel = useCallback((panel: HTMLDivElement | null) => {
    const disclosure = panel?.querySelector<HTMLDetailsElement>(':scope > details');
    if (disclosure) disclosure.open = true;
  }, []);
  const safeIndex = Math.min(selected, tabs.length - 1);
  useEffect(() => {
    const tab=document.getElementById(id+'-tab-'+safeIndex);
    if(!tab?.parentElement)return;
    const bar=tab.parentElement;
    const centerTab=()=>bar.scrollLeft=tab.offsetLeft-bar.offsetLeft-(bar.clientWidth-tab.offsetWidth)/2;
    centerTab();
    window.addEventListener('resize',centerTab);
    return ()=>window.removeEventListener('resize',centerTab);
  },[id,safeIndex]);
  return (
    <>
      <div className="section-tabs" role="tablist" aria-label={label}>
        {tabs.map((tab, index) => (
          <button
            key={tab.label}
            type="button"
            id={id + '-tab-' + index}
            role="tab"
            aria-selected={safeIndex === index}
            aria-controls={id + '-panel'}
            tabIndex={safeIndex === index ? 0 : -1}
            onClick={() => setSelected(index)}
            onKeyDown={event => {
              const target =
                event.key === 'ArrowRight'
                  ? (index + 1) % tabs.length
                  : event.key === 'ArrowLeft'
                    ? (index + tabs.length - 1) % tabs.length
                    : event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? tabs.length - 1
                        : null;
              if (target === null) return;
              event.preventDefault();
              setSelected(target);
              document.getElementById(id + '-tab-' + target)?.focus();
            }}
          >
            <Glyph name={tab.icon} />
            <span>{tab.label}</span>
            {tab.badge && <span className="section-tab-badge">{tab.badge}</span>}
          </button>
        ))}
      </div>
      <div id={id + '-panel'} role="tabpanel" aria-labelledby={id + '-tab-' + safeIndex} key={safeIndex} className="section-tab-panel" ref={openPanel}>
        {tabs[safeIndex].content}
      </div>
    </>
  );
}

function CancellationFee({ trip, waive }: { trip: Trip; waive: (reason: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (reason.length < 3) {
      setFeedback('Enter a waiver reason.');
      return;
    }
    setBusy(true);
    setFeedback('');
    try {
      await waive(reason);
      setFeedback('Fee waived.');
    } catch {
      setFeedback('Could not waive the fee. Refresh the ride and try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="receipt">
      <strong>Uncollected cancellation fee · {currencyExact.format((trip.cancellationMinor ?? 0) / 100)}</strong>
      <details>
        <summary>Waive fee</summary>
        <form onSubmit={submit} style={{ marginTop: 10 }}>
          <label>
            Waiver reason
            <input name="reason" required minLength={3} maxLength={200} />
          </label>
          <button className="secondary" disabled={busy}>
            {busy ? 'Saving…' : 'Confirm waiver'}
          </button>
        </form>
      </details>
      {feedback && <p role="status">{feedback}</p>}
    </section>
  );
}

const dispatchPages = [
  'overview',
  'analytics',
  'rides',
  'drivers',
  'riders',
  'scheduled',
  'pricing',
  'finance',
  'policies',
  'safety',
  'staff',
  'operations',
  'audit',
  'security',
] as const;
type DispatchPage = (typeof dispatchPages)[number];

const dispatchMeta: Record<
  DispatchPage,
  { title: string; subtitle: string; icon: keyof typeof icons; tone: 'teal' | 'amber' | 'emerald' | 'sky' | 'violet' | 'coral' }
> = {
  overview: { title: 'Live Radar & Ops', subtitle: 'Sri Lanka Real-Time Fleet Command · Live Dispatch', icon: 'dashboard', tone: 'teal' },
  analytics: { title: 'Executive Analytics', subtitle: '7-Day Revenue, Completion & Vehicle Category Breakdown', icon: 'chart', tone: 'violet' },
  rides: { title: 'Ride Dispatch Queue', subtitle: 'Live Trips, Manual Driver Offers & Receipts', icon: 'route', tone: 'amber' },
  drivers: { title: 'Drivers, KYC & Priority', subtitle: 'Live Fleet, 3-Asset KYC Gate, Priority Tiers & Reviews', icon: 'car', tone: 'emerald' },
  riders: { title: 'Riders CRM', subtitle: 'Passenger Accounts, Trip History & Wallet Credits', icon: 'users', tone: 'sky' },
  scheduled: { title: 'Scheduled Bookings', subtitle: 'Pre-Booked Airport, Outstation & City Rides', icon: 'calendar', tone: 'sky' },
  pricing: { title: 'Pricing & Promotions', subtitle: 'Vehicle Categories, Fare Simulator, Zones & Promo Campaigns', icon: 'cash', tone: 'amber' },
  finance: { title: 'Finance & Payouts', subtitle: 'Cash Commission Caps, Auto-Offset & Bank Payouts', icon: 'receipt', tone: 'emerald' },
  policies: { title: 'Zones, Surge & Rules', subtitle: 'Platform Settings, Matching, Waiting & Concurrency Policies', icon: 'settings', tone: 'amber' },
  safety: { title: 'Safety, SOS & Support', subtitle: 'Live SOS War Room, Rider Tickets & Privacy Requests', icon: 'shield', tone: 'coral' },
  staff: { title: 'Staff Access & Roles', subtitle: 'RBAC Permission Matrix & 24h Single-Use Invitations', icon: 'users', tone: 'teal' },
  operations: { title:'Service Health', subtitle:'API performance and incident response', icon:'chart', tone:'teal' },
  audit: { title: 'Audit Log', subtitle: 'Privileged Operations & Compliance Trail', icon: 'fileCheck', tone: 'teal' },
  security: { title: 'Account Security', subtitle: 'Authenticator MFA & Backup Recovery Controls', icon: 'lock', tone: 'teal' },
};

function dispatchPage(): DispatchPage {
  const page = window.location.hash.slice(1);
  return dispatchPages.find(item => item === page) ?? 'overview';
}

function Loading({ label }: { label: string }) {
  return (
    <div className="dashboard-loading" role="status" aria-live="polite">
      <div className="yamu-loader-emblem" aria-hidden="true">
        <div className="yamu-loader-ring" />
        <div className="yamu-loader-logo" dangerouslySetInnerHTML={{ __html: logo }} />
      </div>
      <p>{label}</p>
    </div>
  );
}

function receiptLabel(trip:Trip){
  return {cash:'Cash received',paid:'Paid online',pending:'Payment pending',failed:'Payment failed',
    refunded:'Refunded',unconfirmed:'Payment unconfirmed'}[receiptState(trip)];
}
function exportTrips(trips: Trip[]) {
  const rows = [
    ['Pickup', 'Destination', 'Status', 'Vehicle category', 'Payment method', 'Payment status', 'Fare (LKR)', 'Driver tip (LKR)', 'Updated at'],
    ...trips.map(trip => [
      locationLabel(trip.pickup, 'Pickup pin'),
      locationLabel(trip.dropoff, 'Destination pin'),
      statuses[trip.status],
      trip.categoryName ?? 'Standard taxi',
      (trip.paymentMethod ?? 'Unknown').toUpperCase(),
      trip.status==='completed'?receiptLabel(trip):trip.paymentStatus??'',
      (trip.fareMinor / 100).toFixed(2),
      ((trip.tipMinor ?? 0) / 100).toFixed(2),
      receiptTime.format(new Date(trip.updatedAt)),
    ]),
  ];
  const csv = rows
    .map(row => row.map(value => '"' + (/^[\s]*[=+@-]/.test(value) ? "'" + value : value).replaceAll('"', '""') + '"').join(','))
    .join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'yamu-recent-rides.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function OverviewRevenueBars({ trips }: { trips: Trip[] }) {
  const [selectedDay, setSelectedDay] = useState(6);
  const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit' });
  const shortDay = new Intl.DateTimeFormat('en-LK', { weekday: 'short', timeZone: 'UTC' });
  const fullLabel = new Intl.DateTimeFormat('en-LK', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const today = dayFormat.format(new Date());
  const end = Date.parse(today + 'T00:00:00Z');

  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(end - (6 - i) * 86400000);
    const key = date.toISOString().slice(0, 10);
    const dayTrips = trips.filter(t => dayFormat.format(new Date(t.updatedAt)) === key);
    const completed = dayTrips.filter(t => t.status === 'completed');
    const gmvMinor = completed.reduce((s, t) => s + t.fareMinor, 0);
    const cashMinor = completed.filter(t => receiptState(t)==='cash').reduce((s, t) => s + t.fareMinor, 0);
    return {
      key,
      short: shortDay.format(date),
      label: fullLabel.format(date),
      rides: dayTrips.length,
      completed: completed.length,
      gmvMinor,
      cashMinor,
    };
  });

  const maxGmv = Math.max(10000, ...days.map(d => d.gmvMinor));
  const active = days[selectedDay] ?? days[6];

  return (
    <section className="surface overview-bars-card">
      <div className="section-head">
        <div className="title-group">
          <IconBadge name="cash" tone="amber" />
          <div>
            <h3>7-Day GMV &amp; Rides</h3>
            <div className="sub">
              {active.label}: <strong>{currency.format(active.gmvMinor / 100)}</strong> ({active.completed}/{active.rides} done)
            </div>
          </div>
        </div>
      </div>

      <div className="revenue-bars-wrap" role="group" aria-label="7-day completed GMV trend">
        {days.map((d, idx) => {
          const heightPct = d.gmvMinor > 0 ? Math.max(14, Math.round((d.gmvMinor / maxGmv) * 100)) : d.rides > 0 ? 12 : 7;
          const cashPct = d.gmvMinor > 0 ? Math.min(100, Math.round((d.cashMinor / d.gmvMinor) * 100)) : 0;
          const isSel = idx === selectedDay;
          return (
            <button
              key={d.key}
              type="button"
              className={'revenue-bar-col' + (isSel ? ' selected' : '')}
              onMouseEnter={() => setSelectedDay(idx)}
              onClick={() => setSelectedDay(idx)}
              title={`${d.label}: ${currency.format(d.gmvMinor / 100)} · ${d.rides} rides`}
            >
              <div className="revenue-bar-track">
                <div className={'revenue-bar-pill' + (isSel ? ' selected' : '')} style={{ height: `${heightPct}%` }}>
                  {cashPct > 0 && <div className="revenue-bar-inner" style={{ height: `${cashPct}%` }} />}
                </div>
              </div>
              <span className="revenue-bar-day">{d.short}</span>
            </button>
          );
        })}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <a className="btn btn-primary btn-sm" href="#pricing" style={{ textDecoration: 'none' }}>
          Pricing Studio →
        </a>
        <a className="btn btn-teal btn-sm" href="#finance" style={{ textDecoration: 'none' }}>
          Net Settlement →
        </a>
      </div>
    </section>
  );
}

function RideTrends({ trips }: { trips: Trip[] }) {
  const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit' });
  const labelFormat = new Intl.DateTimeFormat('en-LK', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const today = dayFormat.format(new Date());
  const end = Date.parse(today + 'T00:00:00Z');
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(end - (6 - index) * 86400000);
    const key = date.toISOString().slice(0, 10);
    const matches = trips.filter(trip => dayFormat.format(new Date(trip.updatedAt)) === key);
    const cash = trips.filter(trip => receiptState(trip)==='cash' && trip.cashRecordedAt && dayFormat.format(new Date(trip.cashRecordedAt)) === key);
    return {
      key,
      label: labelFormat.format(date),
      rides: matches.length,
      fare: cash.reduce((sum, t) => sum + t.fareMinor, 0) / 100,
    };
  });
  return (
    <div className="analytics-trends">
      {[
        { title: 'Recent ride activity', values: days.map(d => d.rides), format: (n: number) => String(n), color: 'var(--brand-primary)' },
        {
          title: 'Recorded cash fares (LKR)',
          values: days.map(d => d.fare),
          format: (n: number) => n.toLocaleString('en-LK', { maximumFractionDigits: 0 }),
          color: 'var(--vivid-emerald)',
        },
      ].map(chart => {
        const peak = Math.max(1, ...chart.values);
        return (
          <section className="surface trend-card" key={chart.title}>
            <h2>{chart.title}</h2>
            <p>Last 7 days · recent dispatch records</p>
            <div className="trend-columns" role="group" aria-label={chart.title}>
              {days.map((day, index) => (
                <div className="trend-column" key={day.key} title={day.label + ' · ' + chart.format(chart.values[index])}>
                  <div className="trend-bar-area">
                    <span aria-hidden="true" style={{ height: Math.max(4, (chart.values[index] / peak) * 100) + '%', background: chart.color }} />
                  </div>
                  <span className="trend-value">{chart.format(chart.values[index])}</span>
                  <span className="trend-label">{day.label}</span>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function InteractiveRevenueCharts({ trips }: { trips: Trip[] }) {
  const [selectedIdx, setSelectedIdx] = useState<number>(6);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(Date.now() - (6 - i) * 86400000);
    const key = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString('en-LK', { weekday: 'short', day: 'numeric' });
    let revenue = 0,
      completed = 0,
      cancelled = 0;
    for (const t of trips) {
      if ((t.updatedAt || '').slice(0, 10) === key) {
        if (t.status === 'completed') {
          completed++;
          revenue += t.fareMinor;
        } else if (t.status === 'cancelled') {
          cancelled++;
        }
      }
    }
    return { key, label, revenue, completed, cancelled };
  });
  const maxRev = Math.max(10000, ...days.map(d => d.revenue));
  const maxCnt = Math.max(1, ...days.map(d => d.completed + d.cancelled));
  const active = days[selectedIdx] ?? days[6];
  return (
    <div className="grid-2">
      <section className="surface matching" style={{ padding: 20, margin: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>7-day revenue trend</h2>
            <small className="sub">
              {active.label}: <strong>{currencyExact.format(active.revenue / 100)}</strong> ({active.completed} rides)
            </small>
          </div>
        </div>
        <svg viewBox="0 0 350 130" style={{ width: '100%', height: 140, display: 'block' }} role="img" aria-label="7 day revenue bar chart">
          {days.map((d, i) => {
            const h = Math.max(6, Math.round((d.revenue / maxRev) * 88));
            const x = i * 48 + 12;
            const isSel = i === selectedIdx;
            return (
              <g key={d.key} style={{ cursor: 'pointer' }} onMouseEnter={() => setSelectedIdx(i)} onClick={() => setSelectedIdx(i)}>
                <rect x={x} y={100 - h} width={30} height={h} rx={12} fill={isSel ? '#E8A838' : '#0B3F36'} opacity={isSel ? 1 : 0.85} />
                <text x={x + 15} y={118} textAnchor="middle" fontSize="10" fill="#526765" fontWeight={isSel ? '700' : '500'}>
                  {d.label.split(' ')[0]}
                </text>
              </g>
            );
          })}
        </svg>
      </section>
      <section className="surface matching" style={{ padding: 20, margin: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>Daily completion vs cancellations</h2>
            <small className="sub">
              {active.label}: <strong style={{ color: '#047857' }}>{active.completed} done</strong> ·{' '}
              <strong style={{ color: '#DC2626' }}>{active.cancelled} cancelled</strong>
            </small>
          </div>
        </div>
        <svg viewBox="0 0 350 130" style={{ width: '100%', height: 140, display: 'block' }} role="img" aria-label="7 day completion vs cancellation chart">
          {days.map((d, i) => {
            const compH = Math.round((d.completed / maxCnt) * 88);
            const cancH = Math.round((d.cancelled / maxCnt) * 88);
            const x = i * 48 + 12;
            const isSel = i === selectedIdx;
            return (
              <g key={d.key} style={{ cursor: 'pointer' }} onMouseEnter={() => setSelectedIdx(i)} onClick={() => setSelectedIdx(i)}>
                {cancH > 0 && <rect x={x} y={100 - compH - cancH} width={30} height={cancH} rx={6} fill="#DC2626" opacity={isSel ? 1 : 0.8} />}
                {compH > 0 && <rect x={x} y={100 - compH} width={30} height={compH} rx={6} fill="#0F766E" opacity={isSel ? 1 : 0.86} />}
                {compH === 0 && cancH === 0 && <rect x={x} y={95} width={30} height={5} rx={3} fill="#E7E0D3" />}
                <text x={x + 15} y={118} textAnchor="middle" fontSize="10" fill="#526765" fontWeight={isSel ? '700' : '500'}>
                  {d.label.split(' ')[0]}
                </text>
              </g>
            );
          })}
        </svg>
      </section>
    </div>
  );
}

function Analytics({ trips }: { trips: Trip[] }) {
  const completed = trips.filter(trip => trip.status === 'completed');
  const cancelled = trips.filter(trip => trip.status === 'cancelled');
  const active = trips.length - completed.length - cancelled.length;
  const totalRevenueMinor = completed.reduce((sum, t) => sum + t.fareMinor, 0);
  const cashRevenueMinor = completed.filter(t => receiptState(t)==='cash').reduce((sum, t) => sum + t.fareMinor, 0);
  const cardRevenueMinor = completed
    .filter(t => receiptState(t)==='paid')
    .reduce((sum, t) => sum + t.fareMinor, 0);
  const totalTipsMinor = completed.reduce((sum, t) => sum + (t.tipMinor ?? 0), 0);
  const totalDiscountsMinor = completed.reduce((sum, t) => sum + (t.discountMinor ?? 0), 0);
  const completionRate = trips.length ? Math.round((completed.length / trips.length) * 100) : 0;
  const avgFareMinor = completed.length ? Math.round(totalRevenueMinor / completed.length) : 0;
  const groups = [
    { label: 'Completed', count: completed.length, color: 'var(--vivid-emerald)' },
    { label: 'In progress or waiting', count: active, color: 'var(--vivid-sky)' },
    { label: 'Cancelled', count: cancelled.length, color: 'var(--vivid-coral)' },
  ];
  const categories = new Map<string, { count: number; revenue: number }>();
  for (const trip of trips) {
    const category = trip.categoryName ?? 'Standard taxi';
    const cur = categories.get(category) ?? { count: 0, revenue: 0 };
    categories.set(category, { count: cur.count + 1, revenue: cur.revenue + (trip.status === 'completed' ? trip.fareMinor : 0) });
  }
  const reasons = new Map<string, number>();
  for (const trip of cancelled) {
    const r = trip.cancellationReason || 'Unspecified';
    reasons.set(r, (reasons.get(r) ?? 0) + 1);
  }
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="section-head">
        <p className="sub">Executive analytics across the latest {trips.length} rides.</p>
        {!!trips.length && (
          <button type="button" className="secondary btn-sm" onClick={() => exportTrips(trips)}>
            <Glyph name="download" /> Export analytics CSV
          </button>
        )}
      </div>
      <div className="kpi-grid">
        <article className="kpi-card">
          <div className="kpi-top">
            <IconBadge name="check" tone="emerald" size="sm" />
            <span className="pill pill-ok">
              {completed.length}/{trips.length}
            </span>
          </div>
          <div className="kpi-sub">Completion rate</div>
          <div className="kpi-value">{completionRate}%</div>
        </article>
        <article className="kpi-card">
          <div className="kpi-top">
            <IconBadge name="cash" tone="amber" size="sm" />
            <span className="pill pill-warn">Avg {currency.format(avgFareMinor / 100)}</span>
          </div>
          <div className="kpi-sub">Completed fare volume</div>
          <div className="kpi-value">{currency.format(totalRevenueMinor / 100)}</div>
        </article>
        <article className="kpi-card">
          <div className="kpi-top">
            <IconBadge name="card" tone="sky" size="sm" />
            <span className="pill pill-sky">Paid online {currency.format(cardRevenueMinor / 100)}</span>
          </div>
          <div className="kpi-sub">Cash revenue</div>
          <div className="kpi-value">{currency.format(cashRevenueMinor / 100)}</div>
        </article>
        <article className="kpi-card">
          <div className="kpi-top">
            <IconBadge name="star" tone="violet" size="sm" />
            <span className="pill pill-violet">Promos {currency.format(totalDiscountsMinor / 100)}</span>
          </div>
          <div className="kpi-sub">Driver tips</div>
          <div className="kpi-value">{currency.format(totalTipsMinor / 100)}</div>
        </article>
      </div>
      <InteractiveRevenueCharts trips={trips} />
      <RideTrends trips={trips} />
      {!!trips.length && (
        <SectionTabs
          id="analytics-views"
          label="Analytics views"
          tabs={[
            {
              label: 'Ride outcomes',
              icon: 'chart',
              content: (
                <section className="surface matching analytics-chart">
                  <h2>Ride outcomes</h2>
                  {groups.map(group => (
                    <div key={group.label}>
                      <div>
                        <strong>{group.label}</strong>
                        <span>{group.count}</span>
                      </div>
                      <div className="analytics-bar" aria-hidden="true">
                        <span style={{ width: (group.count / trips.length) * 100 + '%', background: group.color }} />
                      </div>
                    </div>
                  ))}
                </section>
              ),
            },
            {
              label: 'Vehicle categories',
              icon: 'car',
              content: (
                <section className="surface matching analytics-chart">
                  <h2>Rides &amp; revenue by vehicle category</h2>
                  {[...categories]
                    .sort((a, b) => b[1].count - a[1].count)
                    .map(([name, stat]) => (
                      <div key={name}>
                        <div>
                          <strong>{name}</strong>
                          <span>
                            {stat.count} rides · {currency.format(stat.revenue / 100)}
                          </span>
                        </div>
                        <div className="analytics-bar" aria-hidden="true">
                          <span style={{ width: (stat.count / trips.length) * 100 + '%', background: 'var(--vivid-violet)' }} />
                        </div>
                      </div>
                    ))}
                </section>
              ),
            },
            {
              label: 'Cancellations',
              icon: 'x',
              content: (
                <section className="surface matching analytics-chart">
                  <h2>Cancellation breakdown</h2>
                  {reasons.size ? (
                    [...reasons]
                      .sort((a, b) => b[1] - a[1])
                      .map(([reason, count]) => (
                        <div key={reason}>
                          <div>
                            <strong>{reason}</strong>
                            <span>{count}</span>
                          </div>
                          <div className="analytics-bar" aria-hidden="true">
                            <span style={{ width: (count / Math.max(1, cancelled.length)) * 100 + '%', background: 'var(--vivid-coral)' }} />
                          </div>
                        </div>
                      ))
                  ) : (
                    <p className="empty">No cancelled rides in this window.</p>
                  )}
                </section>
              ),
            },
          ]}
        />
      )}
    </div>
  );
}

function Dispatch({ auth, onSignOut, scope }: { auth: SupabaseClient; onSignOut: () => void; scope: StaffScope }) {
  const [data, setData] = useState<{ trips: Trip[]; drivers: Driver[]; checkedAt: Date }>();
  const [opsSummary, setOpsSummary] = useState<OpsSummary>({
    pendingKyc: 0,
    incompleteKyc: 0,
    activeSos: 0,
    commissionLocked: 0,
    commissionLimitMinor: 150000,
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [driverTabIntent, setDriverTabIntent] = useState<{ key: string; seq: number }>();

  const operations=useOperations(scope==='admin',(path,body,signal)=>call(auth,path,body,signal));
  const pages: ReadonlyArray<DispatchPage> =
    scope === 'admin'
      ? dispatchPages
      : scope === 'dispatch'
        ? ['overview', 'analytics', 'rides', 'scheduled', 'security']
        : scope === 'finance'
          ? ['finance', 'security']
          : scope === 'verification'
            ? ['drivers', 'security']
            : ['safety', 'riders', 'security'];
  const allowedPage = () => (pages.includes(dispatchPage()) ? dispatchPage() : pages[0]);
  const [section, setSection] = useState(allowedPage);

  useEffect(() => {
    function navigate() {
      setSection(allowedPage());
      setMobileNavOpen(false);
      window.scrollTo(0, 0);
    }
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);

  const [connectionError, setConnectionError] = useState('');
  const [partial,setPartial]=useState(false);
  const [feedback, setFeedback] = useState<{ tripId: string; message: string; expiresAt?: number }>();
  const [selectedId, setSelectedId] = useState('');
  const rideDialog = useRef<HTMLDialogElement>(null);
  const [driverId, setDriverId] = useState('');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [cmdOpen, setCmdOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen(v => !v);
      }
      if (e.key === 'Escape') {
        setMobileNavOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const [filter, setFilter] = useState<'all' | 'waiting'>('all');
  const [refresh, setRefresh] = useState(0);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const loop=recoveryLoop(async signal=>{
        try {
          if (scope === 'admin' || scope === 'dispatch') {
            const [trips, drivers] = await Promise.all([
              call<Trip[]>(auth, 'admin/trips', undefined, signal),
              call<Driver[]>(auth, 'admin/drivers', undefined, signal),
            ]);
            if (!signal.aborted) {
              setData({ trips, drivers, checkedAt: new Date() });
              setConnectionError('');

            }
          }

          // Lightweight secondary telemetry for Overview quick-action cards & sidebar badges
          const [kycRows, safetyRes, financeRes] = await Promise.all([
            scope === 'admin' || scope === 'verification'
              ? call<{ status: string; hasProfilePhoto?: boolean; hasVehiclePhoto?: boolean; hasCard?: boolean }[]>(
                  auth,
                  'admin/verifications',
                  undefined,
                  signal,
                ).catch(() => null)
              : Promise.resolve(null),
            scope === 'admin' || scope === 'support'
              ? call<{ incidents: { id: string; category: string; reporter: string; createdAt: string; resolvedAt?: string }[] }>(
                  auth,
                  'admin/safety',
                  undefined,
                  signal,
                ).catch(() => null)
              : Promise.resolve(null),
            scope === 'admin' || scope === 'finance'
              ? call<{ commissionLimitMinor?: number; balances: { balanceMinor: number }[] }>(
                  auth,
                  'admin/finance',
                  undefined,
                  signal,
                ).catch(() => null)
              : Promise.resolve(null),
          ]);

          if (!signal.aborted) {
            const incomplete = ((scope==='admin'||scope==='verification')&&!kycRows)
              || ((scope==='admin'||scope==='support')&&!safetyRes)
              || ((scope==='admin'||scope==='finance')&&!financeRes);
            setPartial(incomplete);
            if (scope !== 'admin' && scope !== 'dispatch') setConnectionError('');
            setOpsSummary(prev => {
              const pendingList = kycRows ? kycRows.filter(r => r.status === 'pending') : null;
              const pendingKyc = pendingList ? pendingList.length : prev.pendingKyc;
              const incompleteKyc = pendingList
                ? pendingList.filter(r => !(r.hasProfilePhoto && r.hasVehiclePhoto && r.hasCard)).length
                : prev.incompleteKyc;
              const openIncidents = safetyRes ? safetyRes.incidents.filter(i => !i.resolvedAt) : null;
              const activeSos = openIncidents ? openIncidents.length : prev.activeSos;
              const latestSos = openIncidents ? openIncidents[0] : prev.latestSos;
              const limitMinor = financeRes?.commissionLimitMinor ?? prev.commissionLimitMinor;
              const commissionLocked = financeRes
                ? financeRes.balances.filter(b => limitMinor > 0 && b.balanceMinor >= limitMinor).length
                : prev.commissionLocked;
              return { pendingKyc, incompleteKyc, activeSos, latestSos, commissionLocked, commissionLimitMinor: limitMinor };
            });
            return !incomplete;
          }
        } catch (failure) {
          if (!signal.aborted) setConnectionError(failure instanceof Error ? failure.message : 'Dispatch is unavailable.');
          return false;
        }
    },()=>document.visibilityState==='visible' && navigator.onLine);
    function availability(){
      if(!navigator.onLine){
        loop.pause();
        setConnectionError('Offline. Reconnecting automatically…');
      } else if(document.visibilityState==='visible') void loop.refresh();
      else loop.pause();
    }
    const channel=auth.channel('yamu:sync:dispatch')
      .on('broadcast',{event:'sync'},()=>{void loop.refresh();})
      .subscribe(status=>loop.connection(status==='SUBSCRIBED'));
    document.addEventListener('visibilitychange',availability);
    window.addEventListener('online',availability);
    window.addEventListener('offline',availability);
    availability();
    return ()=>{
      loop.stop();
      document.removeEventListener('visibilitychange',availability);
      window.removeEventListener('online',availability);
      window.removeEventListener('offline',availability);
      void auth.removeChannel(channel);
    };
  }, [auth, refresh, scope]);

  const trips = data?.trips ?? [];
  const waiting = trips.filter(trip => trip.status === 'requested').length;
  const active = trips.filter(trip => ['assigned', 'arrived', 'in_progress'].includes(trip.status)).length;
  const totalDrivers = data?.drivers.length ?? 0;
  const onlineDrivers = data?.drivers.filter(driver => driver.online).length ?? 0;
  const availableDrivers = data?.drivers.filter(driver => driver.online && driver.available).length ?? 0;

  const term = search.trim().toLocaleLowerCase();
  const shown = trips.filter(
    trip =>
      (filter === 'all' || trip.status === 'requested') &&
      (!term ||
        [trip.id, trip.pickup, trip.dropoff, trip.guestName, trip.categoryName, trip.pickupIdentity?.name, trip.pickupIdentity?.plate].some(value =>
          value?.toLocaleLowerCase().includes(term),
        )),
  );
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(shown.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const first = (currentPage - 1) * pageSize;
  const visibleRides = shown.slice(first, first + pageSize);
  const selected = trips.find(trip => trip.id === selectedId);
  const showRideDetails = section === 'rides' && !!selected;

  useEffect(() => {
    const dialog = rideDialog.current;
    if (showRideDetails && !dialog?.open) dialog?.showModal();
    if (!showRideDetails && dialog?.open) dialog.close();
  }, [showRideDetails]);

  function changePage(next: number) {
    setPage(next);
    setSelectedId('');
    setDriverId('');
    setFeedback(undefined);
  }

  const drivers = (data?.drivers ?? []).filter(driver => driver.available);
  const candidates = drivers.filter(
    driver =>
      !selected?.releases?.some(r => r.id === driver.id) &&
      !driver.offerResumeAt &&
      (!selected?.categoryCode || driver.categoryCode === selected.categoryCode) &&
      !selected?.declinedDrivers?.some(d => d.id === driver.id),
  );
  const declined = selected?.declinedDrivers ?? [];
  const canSend = candidates.some(driver => driver.id === driverId);

  useEffect(() => {
    if (!feedback?.expiresAt) return;
    const timer = setTimeout(() => setFeedback(undefined), Math.max(0, feedback.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [feedback]);

  async function sendOffer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !canSend || sending || connectionError || !navigator.onLine) return;
    setSending(true);
    setFeedback(undefined);
    try {
      const sent = await call<{ expiresAt: string }>(auth, 'admin/trips/' + selected.id + '/offers', { driverId });
      void auth
        .channel('yamu:sync:dispatch')
        .send({ type: 'broadcast', event: 'sync', payload: { ts: Date.now() } })
        .catch(() => {});
      setFeedback({
        tripId: selected.id,
        expiresAt: Date.parse(sent.expiresAt),
        message: 'Offer sent. It expires at ' + time.format(new Date(sent.expiresAt)) + '.',
      });
      setRefresh(value => value + 1);
    } catch (failure) {
      setFeedback({ tripId: selected.id, message: failure instanceof Error ? failure.message : 'Could not send the offer.' });
    } finally {
      setSending(false);
    }
  }

  const activeMeta = dispatchMeta[section];
  const openRidesCount = active + waiting;

  const goDriversTab = (key: 'fleet' | 'kyc' | 'priority' | 'reviews') => {
    setDriverTabIntent({ key, seq: Date.now() });
    window.location.hash = 'drivers';
  };

  return (
    <div className="workspace">
      <div className={'admin-shell' + (sidebarCollapsed ? ' sidebar-collapsed' : '')}>
        <div
          className={'sidebar-backdrop' + (mobileNavOpen ? ' open' : '')}
          aria-hidden="true"
          onClick={() => setMobileNavOpen(false)}
        />
        <aside className={'admin-sidebar' + (mobileNavOpen ? ' open' : '')} aria-label="Primary navigation">
          <div className="admin-sidebar-head">
            <div className="brand-lockup">
              <span className="brand-logo-slot" aria-hidden="true" dangerouslySetInnerHTML={{ __html: logo }} />
              <div className="brand-wordmark">
                <strong>yamu.taxi</strong>
                <span>
                  <i className="live-dot" style={{ width: 6, height: 6 }} /> Admin Ops
                </span>
              </div>
            </div>
            <button
              type="button"
              className="sidebar-collapse-btn"
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              onClick={() => setSidebarCollapsed(v => !v)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                {sidebarCollapsed ? <polyline points="9 18 15 12 9 6" /> : <polyline points="15 18 9 12 15 6" />}
              </svg>
            </button>
            <button
              type="button"
              className="sidebar-close-btn"
              aria-label="Close navigation menu"
              onClick={() => setMobileNavOpen(false)}
            >
              <Glyph name="x" />
            </button>
          </div>

          <nav className="admin-nav-group" aria-label="Dispatch sections">
            {[
              {
                label: 'Command Center',
                links: [
                  ['overview', 'Live Radar & Ops', 'dashboard'],
                  ['rides', 'Ride Dispatch', 'route'],
                  ['scheduled', 'Schedules', 'calendar'],
                  ['analytics', 'Analytics', 'chart'],
                ],
              },
              {
                label: 'Fleet & Customers',
                links: [
                  ['drivers', 'Drivers & KYC', 'car'],
                  ['riders', 'Riders CRM', 'users'],
                ],
              },
              {
                label: 'Pricing & Finance',
                links: [
                  ['pricing', 'Pricing & Promos', 'cash'],
                  ['finance', 'Finance & Payouts', 'receipt'],
                  ['policies', 'Zones & Rules', 'settings'],
                ],
              },
              {
                label: 'Safety & Governance',
                links: [
                  ['safety', 'SOS & Support', 'shield'],
                  ['staff', 'Staff & Roles', 'users'],
                  ['operations','Service Health','chart'],
                  ['audit', 'Audit Log', 'fileCheck'],
                  ['security', 'Security (MFA)', 'lock'],
                ],
              },
            ].map(group => {
              const visibleLinks = group.links.filter(([id]) => pages.includes(id as DispatchPage));
              if (!visibleLinks.length) return null;
              return (
                <div className="admin-nav-group" key={group.label}>
                  <span className="admin-nav-label">{group.label}</span>
                  {visibleLinks.map(([id, label, icon]) => {
                    const countBadge = id==='operations' && operations.count ? {text:String(operations.count),tone:'alert'} :
                      id === 'rides' && openRidesCount > 0
                        ? { text: String(openRidesCount), tone: '' }
                        : id === 'drivers' && opsSummary.pendingKyc > 0
                          ? { text: `${opsSummary.pendingKyc} KYC`, tone: 'warn' }
                          : id === 'finance' && opsSummary.commissionLocked > 0
                            ? { text: `${opsSummary.commissionLocked} Lock`, tone: 'warn' }
                            : id === 'safety' && opsSummary.activeSos > 0
                              ? { text: `${opsSummary.activeSos} SOS`, tone: 'alert' }
                              : null;
                    return (
                      <a
                        className={'admin-nav-btn' + (section === id ? ' active' : '')}
                        href={'#' + id}
                        key={id}
                        title={sidebarCollapsed ? label : undefined}
                        aria-current={section === id ? 'page' : undefined}
                        onClick={() => setMobileNavOpen(false)}
                      >
                        <span className="nav-left">
                          <span className="nav-ico">
                            <Glyph name={icon as keyof typeof icons} />
                          </span>
                          <span className="admin-nav-text">{label}</span>
                        </span>
                        {countBadge && (
                          <span className={'admin-nav-count' + (countBadge.tone ? ' ' + countBadge.tone : '')}>{countBadge.text}</span>
                        )}
                      </a>
                    );
                  })}
                </div>
              );
            })}
          </nav>

          <footer className="admin-sidebar-footer">
            <div className="admin-staff-status">
              <EnvironmentLabel />
              <span className="admin-mfa-status">
                <Glyph name="shield" /> AAL2 MFA
              </span>
            </div>
            <button type="button" className="sidebar-signout-btn" onClick={onSignOut} title="Sign out">
              <Glyph name="lock" />
              <span className="sidebar-signout-label">Sign out</span>
            </button>
          </footer>
        </aside>

        <div className="admin-main">
          <header className="admin-topbar">
            <div className="admin-topbar-left">
              <button
                type="button"
                className="mobile-menu-btn"
                aria-label="Open navigation menu"
                aria-expanded={mobileNavOpen}
                onClick={() => setMobileNavOpen(true)}
              >
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round">
                  <line x1="3" y1="6" x2="21" y2="6" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <line x1="3" y1="18" x2="21" y2="18" />
                </svg>
              </button>
              <IconBadge
                name={activeMeta.icon}
                tone={activeMeta.tone}
                size="sm"
                pulse={section === 'overview' || (section === 'safety' && opsSummary.activeSos > 0)}
                pulseTone={section === 'safety' && opsSummary.activeSos > 0 ? 'coral' : ''}
              />
              <div className="admin-topbar-title">
                <h1 id="dispatch-page-title">{activeMeta.title}</h1>
                <p>{activeMeta.subtitle}</p>
              </div>
            </div>

            <div className="admin-topbar-right">
              {pages.includes('rides') && <div className="topbar-search-box">
                <svg
                  aria-hidden="true"
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                <input
                  type="search"
                  aria-label="Global quick search"
                  placeholder="Jump to rides, drivers, plates…"
                  value={search}
                  onChange={e => {
                    setSearch(e.target.value);
                    if (e.target.value.trim() && section !== 'rides') {
                      setFilter('all');
                      changePage(1);
                    }
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && search.trim()) {
                      const q = search.trim().toLowerCase();
                      const hitDriver = data?.drivers.some(
                        d => d.displayName.toLowerCase().includes(q) || (d.plate ?? '').toLowerCase().includes(q),
                      );
                      const hitTrip = trips.some(
                        t => t.id.toLowerCase().includes(q) || t.pickup.toLowerCase().includes(q) || t.dropoff.toLowerCase().includes(q),
                      );
                      if (hitTrip) {
                        setFilter('all');
                        changePage(1);
                        window.location.hash = 'rides';
                      } else if (hitDriver && pages.includes('drivers')) {
                        window.location.hash = 'drivers';
                      } else {
                        window.location.hash = pages.includes('riders')?'riders':'rides';
                      }
                    }
                  }}
                />
                {search ? (
                  <button type="button" className="topbar-clear-btn" aria-label="Clear search" onClick={() => setSearch('')}>
                    ×
                  </button>
                ) : (
                  <button type="button" className="cmd-kbd-btn" aria-label="Open command palette" onClick={() => setCmdOpen(true)}>
                    ⌘K
                  </button>
                )}
              </div>}

              {(scope === 'admin' || scope === 'dispatch') && (
                connectionError ? <span role="status" className="pill pill-warn">{navigator.onLine ? 'Reconnecting…' : 'Offline'}</span> : <span className="live-pill" title="Live online drivers">
                  <span className="live-dot" />
                  <span>{data ? `${onlineDrivers} Online` : 'Connecting…'}</span>
                </span>
              )}

              {(section === 'overview' || section === 'rides') && (
                <div className="refresh">
                  {partial && <span role="status">Some counts unavailable. Retrying…</span>}
                  {section === 'overview' && <span>{data ? 'Updated ' + time.format(data.checkedAt) : 'Syncing…'}</span>}
                  <button
                    type="button"
                    className="secondary admin-icon-button"
                    aria-label="Refresh dispatch data"
                    title="Refresh dispatch data"
                    onClick={() => setRefresh(value => value + 1)}
                  >
                    <Glyph name="refresh" />
                  </button>
                </div>
              )}

              <CommandPalette
                open={cmdOpen}
                onClose={() => setCmdOpen(false)}
                items={[
                  ...pages.map(
                    (p): CommandItem => ({
                      id: 'nav-' + p,
                      group: 'Navigation',
                      title: dispatchMeta[p].title,
                      subtitle: dispatchMeta[p].subtitle,
                      onSelect: () => {
                        window.location.hash = p;
                      },
                    }),
                  ),
                  ...(pages.includes('drivers') ? data?.drivers ?? [] : []).slice(0, 8).map(
                    (d): CommandItem => ({
                      id: 'drv-' + d.id,
                      group: 'Drivers',
                      title: d.displayName,
                      subtitle: `${d.plate || 'No plate'} · ${d.online ? 'Online' : 'Offline'}`,
                      badge: d.available ? 'Available' : undefined,
                      onSelect: () => {
                        setSearch(d.displayName);
                        goDriversTab('fleet');
                      },
                    }),
                  ),
                  ...trips.slice(0, 6).map(
                    (t): CommandItem => ({
                      id: 'trip-' + t.id,
                      group: 'Live Rides',
                      title: `${locationLabel(t.pickup, 'Pickup')} → ${locationLabel(t.dropoff, 'Dropoff')}`,
                      subtitle: `${statuses[t.status]} · ${currency.format(t.fareMinor / 100)}`,
                      badge: t.categoryName ?? 'Standard',
                      onSelect: () => {
                        setSelectedId(t.id);
                        window.location.hash = 'rides';
                      },
                    }),
                  ),
                  ...(pages.includes('drivers')?[{
                    id: 'act-kyc',
                    group: 'Quick Actions',
                    title: 'Open Driver KYC Queue',
                    subtitle: `${opsSummary.pendingKyc} pending verification`,
                    onSelect: () => goDriversTab('kyc'),
                  } as CommandItem]:[]),
                  ...(pages.includes('rides')?[{
                    id: 'act-refresh',
                    group: 'Quick Actions',
                    title: 'Refresh all live dispatch data',
                    subtitle: 'Sync latest trips, drivers, and KPIs',
                    onSelect: () => setRefresh(v => v + 1),
                  },
                  {
                    id: 'act-export',
                    group: 'Quick Actions',
                    title: 'Export rides report (CSV)',
                    subtitle: 'Download current trips table as CSV',
                    onSelect: () => exportTrips(trips),
                  }] as CommandItem[]:[]),
                ]}
              />
            </div>
          </header>

          <main className="admin-content" id="dispatch-content">
            {section === 'overview' && (
              <section aria-labelledby="dispatch-page-title">
                {connectionError && (
                  <p className="error" role="alert">
                    {connectionError} {data && 'Showing the last update.'}
                  </p>
                )}

                {opsSummary.activeSos > 0 && (
                  <div className="sos-banner" role="alert">
                    <div className="title-group">
                      <IconBadge name="alert" tone="coral" pulse pulseTone="coral" />
                      <div>
                        <strong style={{ fontSize: 15 }}>
                          LIVE SOS ALERT · {opsSummary.activeSos} Active {opsSummary.activeSos === 1 ? 'Incident' : 'Incidents'}
                        </strong>
                        <div style={{ fontSize: 12.5, opacity: 0.9 }}>
                          {opsSummary.latestSos
                            ? `${opsSummary.latestSos.category} · Reported by ${opsSummary.latestSos.reporter} · ${receiptTime.format(new Date(opsSummary.latestSos.createdAt))}`
                            : 'Immediate dispatcher acknowledgement required.'}
                        </div>
                      </div>
                    </div>
                    <a className="btn btn-primary btn-sm" href="#safety" style={{ textDecoration: 'none' }}>
                      Open SOS War Room →
                    </a>
                  </div>
                )}

                {/* 4 Executive KPI Cards */}
                {(() => {
                  const days = Array.from({ length: 7 }, (_, i) => {
                    const d = new Date(Date.now() - (6 - i) * 864e5);
                    return d.toISOString().slice(0, 10);
                  });
                  const ridesByDay = days.map(day => trips.filter(t => t.updatedAt.slice(0, 10) === day).length);
                  const gmvByDay = days.map(day =>
                    trips.filter(t => t.status === 'completed' && t.updatedAt.slice(0, 10) === day).reduce((s, t) => s + t.fareMinor, 0),
                  );
                  const completedTrips = trips.filter(t => t.status === 'completed');
                  const totalGmvMinor = completedTrips.reduce((s, t) => s + t.fareMinor, 0);
                  const cashTrips = completedTrips.filter(t => receiptState(t)==='cash');
                  const cashMinor = cashTrips.reduce((s, t) => s + t.fareMinor, 0);
                  const fleetPct = totalDrivers > 0 ? Math.round((onlineDrivers / totalDrivers) * 100) : 0;
                  const completionPct = trips.length > 0 ? Math.round((completedTrips.length / trips.length) * 100) : 0;

                  return (
                    <dl className="kpi-grid overview-metrics">
                      <div className="kpi-card">
                        <dt className="kpi-top">
                          <IconBadge name="route" tone="teal" pulse={active > 0} />
                          <span className={'pill ' + (waiting > 0 ? 'pill-warn' : 'pill-ok')}>
                            {waiting > 0 ? `${waiting} waiting` : 'All assigned'}
                          </span>
                        </dt>
                        <div className="kpi-main-row">
                          <div>
                            <div className="kpi-sub">Active Live Trips</div>
                            <dd className="kpi-value">{data ? active : '—'}</dd>
                          </div>
                          {data && <Sparkline values={ridesByDay} stroke="#0F766E" />}
                        </div>
                      </div>

                      <div className="kpi-card">
                        <dt className="kpi-top">
                          <IconBadge name="cash" tone="amber" />
                          <span className="pill pill-warn">{completedTrips.length} completed</span>
                        </dt>
                        <div className="kpi-main-row">
                          <div>
                            <div className="kpi-sub">Completed Ride GMV</div>
                            <dd className="kpi-value">{data ? currency.format(totalGmvMinor / 100) : '—'}</dd>
                          </div>
                          {data && <Sparkline values={gmvByDay} stroke="#D97706" />}
                        </div>
                      </div>

                      <div className="kpi-card">
                        <dt className="kpi-top">
                          <IconBadge name="car" tone="emerald" pulse={onlineDrivers > 0} />
                          <span className="pill pill-sky">{availableDrivers} ready</span>
                        </dt>
                        <div className="kpi-main-row">
                          <div>
                            <div className="kpi-sub">Online Fleet Now</div>
                            <dd className="kpi-value">{data ? `${onlineDrivers} / ${totalDrivers}` : '—'}</dd>
                          </div>
                          {data && <RingGauge pct={fleetPct} size={50} color="#0F766E" />}
                        </div>
                      </div>

                      <div className="kpi-card">
                        <dt className="kpi-top">
                          <IconBadge name="receipt" tone="violet" />
                          <span className="pill pill-violet">{cashTrips.length} cash {cashTrips.length===1?"receipt":"receipts"}</span>
                        </dt>
                        <div className="kpi-main-row">
                          <div>
                            <div className="kpi-sub">Cash Fares Recorded</div>
                            <dd className="kpi-value">{data ? currency.format(cashMinor / 100) : '—'}</dd>
                          </div>
                          {data && <RingGauge pct={completionPct} size={50} color="#6D28D9" />}
                        </div>
                      </div>
                    </dl>
                  );
                })()}

                {/* 4 Quick-Action Ops Cards */}
                <div className="quick-actions-grid" aria-label="Quick operational actions">
                  {scope==='admin' && <button
                    type="button"
                    className="quick-action-card"
                    onClick={() => (scope === 'admin' ? goDriversTab('kyc') : (window.location.hash = 'drivers'))}
                  >
                    <IconBadge name="fileCheck" tone={opsSummary.pendingKyc > 0 ? 'amber' : 'emerald'} size="sm" pulse={opsSummary.pendingKyc > 0} />
                    <span className="quick-action-meta">
                      <strong>Pending KYC Queue</strong>
                      <small>
                        {opsSummary.pendingKyc > 0
                          ? `${opsSummary.pendingKyc} awaiting · ${opsSummary.incompleteKyc} missing assets`
                          : 'All applications reviewed'}
                      </small>
                    </span>
                    <span className={'pill ' + (opsSummary.pendingKyc > 0 ? 'pill-warn' : 'pill-ok')}>
                      {opsSummary.pendingKyc}
                    </span>
                  </button>}

                  <button
                    type="button"
                    className="quick-action-card"
                    onClick={() => (scope === 'admin' ? goDriversTab('fleet') : (window.location.hash = 'rides'))}
                  >
                    <IconBadge name="car" tone="emerald" size="sm" pulse={onlineDrivers > 0} />
                    <span className="quick-action-meta">
                      <strong>Live Fleet Status</strong>
                      <small>
                        {onlineDrivers} online · {availableDrivers} free for offers
                      </small>
                    </span>
                    <span className="pill pill-ok">Live</span>
                  </button>

                  {scope==='admin' && <button
                    type="button"
                    className={'quick-action-card' + (opsSummary.commissionLocked > 0 ? ' alert' : '')}
                    onClick={() => (window.location.hash = 'finance')}
                  >
                    <IconBadge name="cash" tone={opsSummary.commissionLocked > 0 ? 'coral' : 'teal'} size="sm" />
                    <span className="quick-action-meta">
                      <strong>Commission Alerts</strong>
                      <small>
                        {opsSummary.commissionLocked > 0
                          ? `${opsSummary.commissionLocked} at ${currency.format(opsSummary.commissionLimitMinor / 100)} cap`
                          : `All below ${currency.format(opsSummary.commissionLimitMinor / 100)} cap`}
                      </small>
                    </span>
                    <span className={'pill ' + (opsSummary.commissionLocked > 0 ? 'pill-danger' : 'pill-ok')}>
                      {opsSummary.commissionLocked > 0 ? `${opsSummary.commissionLocked} Lock` : 'Clear'}
                    </span>
                  </button>}

                  {scope==='admin' && <button
                    type="button"
                    className={'quick-action-card' + (opsSummary.activeSos > 0 ? ' alert' : '')}
                    onClick={() => (window.location.hash = 'safety')}
                  >
                    <IconBadge
                      name="alert"
                      tone={opsSummary.activeSos > 0 ? 'coral' : 'sky'}
                      size="sm"
                      pulse={opsSummary.activeSos > 0}
                      pulseTone="coral"
                    />
                    <span className="quick-action-meta">
                      <strong>SOS &amp; Safety Alerts</strong>
                      <small>{opsSummary.activeSos > 0 ? 'Immediate response needed' : 'No active SOS alerts'}</small>
                    </span>
                    <span className={'pill ' + (opsSummary.activeSos > 0 ? 'pill-danger' : 'pill-ok')}>
                      {opsSummary.activeSos > 0 ? `${opsSummary.activeSos} SOS` : 'Safe'}
                    </span>
                  </button>}
                </div>

                {/* Live Fleet Radar + 7-Day GMV Bars */}
                {data ? (
                  <div className="grid-asymmetric">
                    <FleetMap drivers={data.drivers} trips={trips} />
                    <OverviewRevenueBars trips={trips} />
                  </div>
                ) : (
                  <section className="surface">
                    <Loading label="Connecting to Yamu Sri Lanka live dispatch telemetry…" />
                  </section>
                )}

                {data && (scope === 'admin' || scope === 'dispatch') && <Broadcast request={(path, body) => call(auth, path, body)} />}

                {data && <RideTrends trips={trips} />}

                <section className="surface overview-recent">
                  <div className="panel-head">
                    <div className="title-group">
                      <IconBadge name="route" tone="teal" size="sm" />
                      <div>
                        <h2>Recent Dispatch Activity</h2>
                        <span className="sub">Latest live trips — click any ride to inspect or dispatch</span>
                      </div>
                    </div>
                    <a className="summary-link" href="#rides">
                      View all <Glyph name="route" />
                    </a>
                  </div>
                  {!data ? (
                    <Loading label="Loading recent rides…" />
                  ) : trips.length === 0 ? (
                    <p className="empty">No rides recorded yet.</p>
                  ) : (
                    <ul className="overview-ride-list">
                      {trips.slice(0, 6).map(trip => (
                        <li key={trip.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedId(trip.id);
                              setFilter('all');
                              setSearch('');
                              window.location.hash = 'rides';
                            }}
                          >
                            <span className="overview-ride-icon">
                              <Glyph name="route" />
                            </span>
                            <span style={{ minWidth: 0 }}>
                              <strong>
                                {locationLabel(trip.pickup, 'Pickup pin')} → {locationLabel(trip.dropoff, 'Destination pin')}
                              </strong>
                              <small>
                                {trip.categoryName ?? 'Standard'} ·{' '}
                                {(trip.paymentMethod ?? 'Unknown').toUpperCase()} · {receiptTime.format(new Date(trip.updatedAt))}
                              </small>
                            </span>
                            <strong style={{ color: 'var(--brand-primary)', fontFamily: 'var(--font-display)', fontSize: 15 }}>
                              {currency.format(trip.fareMinor / 100)}
                            </strong>
                            <span className={'status ' + trip.status}>{statuses[trip.status]}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </section>
            )}

            {section === 'analytics' && (
              <section className="dispatch-group" aria-labelledby="dispatch-page-title">
                {connectionError && (
                  <p className="error" role="alert">
                    {connectionError}
                  </p>
                )}
                {data ? <Analytics trips={trips} /> : !connectionError && <Loading label="Loading analytics…" />}
              </section>
            )}

            {section === 'rides' && (
              <section aria-labelledby="dispatch-page-title">
                <div className="ride-actions">
                  <button type="button" className="secondary btn-sm" disabled={!shown.length} onClick={() => exportTrips(shown)}>
                    <Glyph name="download" /> Export CSV
                  </button>
                </div>
                {connectionError && (
                  <p className="error" role="alert">
                    {connectionError}
                  </p>
                )}
                <div className="ride-queue-layout">
                  <section className="surface queue" aria-labelledby="queue-heading">
                    <div className="panel-head">
                      <div>
                        <h2 id="queue-heading">Recent rides</h2>
                        {!!shown.length && (
                          <small className="queue-subtotal">
                            {shown.length} {shown.length === 1 ? 'ride' : 'rides'} ·{' '}
                            {currencyExact.format(shown.reduce((sum, t) => sum + t.fareMinor, 0) / 100)}
                          </small>
                        )}
                      </div>
                      <div className="seg-bar" aria-label="Ride filter">
                        <button
                          type="button"
                          className={'seg-btn' + (filter === 'all' ? ' active' : '')}
                          aria-pressed={filter === 'all'}
                          onClick={() => {
                            setFilter('all');
                            changePage(1);
                          }}
                        >
                          All rides ({trips.length})
                        </button>
                        <button
                          type="button"
                          className={'seg-btn' + (filter === 'waiting' ? ' active' : '')}
                          aria-pressed={filter === 'waiting'}
                          onClick={() => {
                            setFilter('waiting');
                            changePage(1);
                          }}
                        >
                          Waiting ({waiting})
                        </button>
                      </div>
                    </div>
                    <label className="ride-search">
                      <span>
                        <Glyph name="search" /> Search recent rides
                      </span>
                      <input
                        value={search}
                        type="search"
                        placeholder="Pickup, destination, passenger, driver, or plate"
                        onChange={event => {
                          setSearch(event.target.value);
                          changePage(1);
                        }}
                      />
                    </label>
                    {visibleRides.length ? (
                      <div className="rides-table-wrap">
                        <div className="rides-table-head" aria-hidden="true">
                          <span>Payment</span>
                          <span>Route</span>
                          <span>Category</span>
                          <span>Updated</span>
                          <span>Fare</span>
                          <span>Status</span>
                        </div>
                        <ul className="trip-list rides-table-body">
                          {visibleRides.map(trip => (
                            <li key={trip.id}>
                              <button
                                className="rides-table-row"
                                aria-haspopup="dialog"
                                onClick={() => {
                                  setSelectedId(trip.id);
                                  setFeedback(undefined);
                                  setDriverId('');
                                }}
                              >
                                <span className="ride-id-cell">{trip.paymentMethod==='lankaqr'?'LankaQR':trip.paymentMethod??'—'}</span>
                                <span className="ride-route-cell">
                                  <strong>
                                    {locationLabel(trip.pickup, 'Pickup pin')} → {locationLabel(trip.dropoff, 'Destination pin')}
                                  </strong>
                                  {trip.pickupAt && <small>Scheduled · {receiptTime.format(new Date(trip.pickupAt))}</small>}
                                </span>
                                <span className="ride-cat-cell">{trip.categoryName ?? 'Standard'}</span>
                                <span className="ride-time-cell">{time.format(new Date(trip.updatedAt))}</span>
                                <span className="ride-fare-cell">
                                  {currencyExact.format(trip.fareMinor / 100)}
                                  {!!trip.tipMinor && (
                                    <small style={{ display: 'block', fontSize: '0.75rem', color: 'var(--teal)' }}>
                                      +{currencyExact.format(trip.tipMinor / 100)} tip
                                    </small>
                                  )}
                                </span>
                                <span className={'status ' + trip.status}>{statuses[trip.status]}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <>
                        {data || connectionError ? (
                          <p className="empty" style={{ margin: '0 1.25rem 1.25rem' }}>
                            {data ? 'No rides in this view.' : 'Refresh to try again.'}
                          </p>
                        ) : (
                          <Loading label="Loading rides…" />
                        )}
                      </>
                    )}
                    {!!shown.length && (
                      <nav className="queue-pages" aria-label="Recent rides pages">
                        <p role="status">
                          {first + 1}–{first + visibleRides.length} of {shown.length} recent {shown.length === 1 ? 'ride' : 'rides'}
                        </p>
                        <div>
                          <button
                            type="button"
                            className="secondary admin-icon-button page-previous"
                            aria-label="Previous page"
                            title="Previous page"
                            disabled={currentPage === 1}
                            onClick={() => changePage(currentPage - 1)}
                          >
                            <Glyph name="navigation" />
                          </button>
                          <span>
                            Page {currentPage} of {pageCount}
                          </span>
                          <button
                            type="button"
                            className="secondary admin-icon-button page-next"
                            aria-label="Next page"
                            title="Next page"
                            disabled={currentPage === pageCount}
                            onClick={() => changePage(currentPage + 1)}
                          >
                            <Glyph name="navigation" />
                          </button>
                        </div>
                      </nav>
                    )}
                  </section>

                  <dialog
                    ref={rideDialog}
                    className="surface ride-dialog"
                    aria-labelledby="details-heading"
                    onCancel={event => {
                      if (sending) event.preventDefault();
                    }}
                    onClose={() => {
                      if (section === 'rides') setSelectedId('');
                    }}
                  >
                    <div className="ride-dialog-heading">
                      <h2 id="details-heading">Ride details</h2>
                      <button
                        type="button"
                        className="secondary admin-icon-button"
                        aria-label="Close ride details"
                        disabled={sending}
                        onClick={() => rideDialog.current?.close()}
                      >
                        <Glyph name="x" />
                      </button>
                    </div>
                    {selected && (
                      <div className="details">
                        {connectionError && (
                          <p role="alert" className="error">
                            {navigator.onLine ? 'Reconnecting…' : 'Offline.'} Showing the last ride update{data ? ' from ' + time.format(data.checkedAt) : ''}.
                          </p>
                        )}
                        <span className={'status ' + selected.status}>{statuses[selected.status]}</span>
                        <dl className="route">
                          <div>
                            <dt>Pickup</dt>
                            <dd>{locationLabel(selected.pickup, 'Pickup pin')}</dd>
                          </div>
                          <div>
                            <dt>Drop-off</dt>
                            <dd>{locationLabel(selected.dropoff, 'Destination pin')}</dd>
                          </div>
                          <div>
                            <dt>
                              {(selected.paymentMethod ?? 'Unknown').toUpperCase()} fare {selected.categoryName && `· ${selected.categoryName}`}
                            </dt>
                            <dd>
                              {currencyExact.format(selected.fareMinor / 100)}
                              {!!selected.tipMinor && ` (+ ${currencyExact.format(selected.tipMinor / 100)} tip)`}
                              {selected.paymentStatus && ` · ${selected.paymentStatus.toUpperCase()}`}
                            </dd>
                          </div>
                        </dl>
                        {selected.paymentStatus === 'paid' && !selected.refundSupported && ['card', 'lankaqr'].includes(selected.paymentMethod ?? '') && (
                          <p className="sub">Process refunds through the original payment provider.</p>
                        )}
                        {scope === 'admin' && selected.refundSupported && selected.paymentStatus === 'paid' && (
                          <button
                            type="button"
                            className="secondary"
                            disabled={sending}
                            onClick={async () => {
                              setSending(true);
                              setFeedback(undefined);
                              try {
                                await call(auth, `admin/payments/trips/${selected.id}/refund`, {});
                                setFeedback({ tripId: selected.id, message: 'Online payment refunded.' });
                                setRefresh(value => value + 1);
                              } catch (e) {
                                setFeedback({
                                  tripId: selected.id,
                                  message: e instanceof Error ? e.message : 'Could not refund online payment.',
                                });
                              } finally {
                                setSending(false);
                              }
                            }}
                          >
                            Refund online payment
                          </button>
                        )}
                        {!!selected.discountMinor && (
                          <p className="sub">
                            Original {currencyExact.format((selected.originalFareMinor ?? selected.fareMinor) / 100)} · Discount{' '}
                            {currencyExact.format(selected.discountMinor / 100)}
                          </p>
                        )}
                        {selected.cancellationReason && <p className="sub">Cancellation reason · {selected.cancellationReason}</p>}
                        {!!selected.releases?.length && (
                          <section className="receipt">
                            <strong>Driver changes</strong>
                            {selected.releases.map(r => (
                              <p key={r.id}>
                                {r.name} ·{' '}
                                {{ vehicle: 'Vehicle problem', pickup: 'Could not reach pickup', personal: 'Personal emergency' }[r.reason]} ·{' '}
                                {new Date(r.releasedAt).toLocaleTimeString()}
                              </p>
                            ))}
                            {selected.status === 'requested' && <small>Waiting for a replacement driver</small>}
                          </section>
                        )}
                        {declined.length > 0 && <p className="sub">Declined · {declined.map(d => d.name).join(', ')}</p>}
                        {selected.searchUntil && <p className="sub">Searching until {time.format(new Date(selected.searchUntil))}</p>}
                        {selected.arrivedAt && <p className="sub">Driver arrived · {time.format(new Date(selected.arrivedAt))}</p>}
                        {!!selected.waitingMinor && <p className="sub">Waiting fee · {currencyExact.format(selected.waitingMinor / 100)}</p>}
                        {scope === 'admin' && !!selected.cancellationMinor && (
                          <CancellationFee
                            key={selected.id}
                            trip={selected}
                            waive={async reason => {
                              await call(auth, 'admin/pickup-policy', { action: 'waive', tripId: selected.id, reason });
                              setRefresh(value => value + 1);
                            }}
                          />
                        )}
                        {selected.guestName && <p className="sub">Guest passenger · {selected.guestName}</p>}
                        {selected.pickupIdentity && (
                          <dl className="route">
                            <div>
                              <dt>Driver at assignment</dt>
                              <dd>{selected.pickupIdentity.name}</dd>
                            </div>
                            <div>
                              <dt>Vehicle</dt>
                              <dd>
                                {selected.pickupIdentity.colour} {selected.pickupIdentity.vehicle}
                              </dd>
                            </div>
                            <div>
                              <dt>Registration plate</dt>
                              <dd>
                                <strong>{selected.pickupIdentity.plate}</strong>
                              </dd>
                            </div>
                          </dl>
                        )}
                        {selected.mapDetails?.pickup && selected.mapDetails.dropoff && (
                          <a
                            target="_blank"
                            rel="noreferrer"
                            href={
                              'https://www.google.com/maps/dir/?api=1&origin=' +
                              selected.mapDetails.pickup.latitude +
                              ',' +
                              selected.mapDetails.pickup.longitude +
                              '&destination=' +
                              selected.mapDetails.dropoff.latitude +
                              ',' +
                              selected.mapDetails.dropoff.longitude +
                              (selected.mapDetails.stops?.length
                                ? '&waypoints=' + encodeURIComponent(selected.mapDetails.stops.map(p => p.latitude + ',' + p.longitude).join('|'))
                                : '')
                            }
                          >
                            View route in Google Maps
                          </a>
                        )}
                        {selected.mapDetails?.pickup && selected.mapDetails.dropoff && import.meta.env.VITE_GOOGLE_EMBED_KEY && (
                          <iframe
                            title="Google Maps ride route"
                            loading="lazy"
                            referrerPolicy="strict-origin-when-cross-origin"
                            style={{ width: '100%', height: 260, border: 0, borderRadius: 14 }}
                            src={
                              'https://www.google.com/maps/embed/v1/directions?key=' +
                              encodeURIComponent(import.meta.env.VITE_GOOGLE_EMBED_KEY) +
                              '&origin=' +
                              selected.mapDetails.pickup.latitude +
                              ',' +
                              selected.mapDetails.pickup.longitude +
                              '&destination=' +
                              selected.mapDetails.dropoff.latitude +
                              ',' +
                              selected.mapDetails.dropoff.longitude +
                              (selected.mapDetails.stops?.length
                                ? '&waypoints=' + encodeURIComponent(selected.mapDetails.stops.map(p => p.latitude + ',' + p.longitude).join('|'))
                                : '')
                            }
                          />
                        )}
                        {selected.mapDetails?.stops?.map((_, i) => (
                          <p key={i} className="sub">
                            Stop {i + 1}
                            {i < (selected.completedStops ?? 0) ? ' · Completed' : ''}
                          </p>
                        ))}
                        {selected.mapDetails?.ridePackage ? (
                          <p className="sub">
                            {(selected.mapDetails.meters / 1000).toFixed(2)} km by road · {currencyExact.format(selected.mapDetails.baseMinor / 100)} for{' '}
                            {selected.mapDetails.ridePackage.hours} h including {selected.mapDetails.ridePackage.includedKm} km ·{' '}
                            {currencyExact.format(selected.mapDetails.perKmMinor / 100)} per extra km
                          </p>
                        ) : (
                          selected.mapDetails && (
                            <p className="sub">
                              {(selected.mapDetails.meters / 1000).toFixed(3)} km{' '}
                              {selected.mapDetails.distanceSource === 'road' ? 'by road' : 'straight-line'} ·{' '}
                              {currencyExact.format(selected.mapDetails.baseMinor / 100)} base +{' '}
                              {currencyExact.format(selected.mapDetails.perKmMinor / 100)} per km
                            </p>
                          )
                        )}
                        {['assigned', 'arrived', 'in_progress'].includes(selected.status) && (
                          <TripSharing key={selected.id} id={selected.id} request={(path, body) => call(auth, path, body)} />
                        )}
                        {selected.status === 'completed' &&
                          (selected.cashRecordedAt ? (
                            <section className="receipt">
                              <strong>{receiptLabel(selected)}</strong>
                              <time dateTime={selected.cashRecordedAt}>{receiptTime.format(new Date(selected.cashRecordedAt))}</time>

                            </section>
                          ) : (
                            <p className="error">No receipt recorded.</p>
                          ))}
                        {selected.status === 'requested' && (
                          <form onSubmit={sendOffer}>
                            <label>
                              Eligible driver
                              <select
                                value={canSend ? driverId : ''}
                                onChange={event => setDriverId(event.target.value)}
                                required
                                disabled={sending || !!connectionError}
                              >
                                <option value="">{candidates.length ? 'Choose a driver' : 'No drivers available'}</option>
                                {candidates.map(driver => (
                                  <option key={driver.id} value={driver.id}>
                                    {driver.displayName}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <button className="primary" disabled={!canSend || sending || !!connectionError}>
                              {sending ? 'Sending…' : 'Send offer'}
                            </button>
                          </form>
                        )}
                        {selected.status === 'requested' && !declined.some(d => d.id === driverId) && feedback?.tripId === selected.id && (
                          <p className="feedback" role="status">
                            {feedback.message}
                          </p>
                        )}
                      </div>
                    )}
                  </dialog>
                </div>
              </section>
            )}

            {section === 'drivers' && scope === 'verification' && (
              <Verification request={(path, body) => call(auth, path, body)} onChange={() => setRefresh(v => v + 1)} embedded />
            )}

            {section === 'drivers' && scope === 'admin' && (
              <section className="dispatch-group" aria-labelledby="dispatch-page-title">
                <SectionTabs
                  id="driver-views"
                  label="Driver management views"
                  forcedTab={driverTabIntent}
                  tabs={[
                    {
                      key: 'fleet',
                      label: 'Fleet',
                      icon: 'car',
                      badge: data ? String(onlineDrivers) : undefined,
                      content: <DriversFleetPanel drivers={data?.drivers} loading={!data} />,
                    },
                    {
                      key: 'kyc',
                      label: 'KYC Queue',
                      icon: 'fileCheck',
                      badge: opsSummary.pendingKyc > 0 ? String(opsSummary.pendingKyc) : undefined,
                      content: <Verification request={(path, body) => call(auth, path, body)} onChange={() => setRefresh(value => value + 1)} embedded />,
                    },
                    {
                      key: 'priority',
                      label: 'Priority & Ratings',
                      icon: 'star',
                      content: <DriverPriorityPanel auth={auth} showReviews={false} />,
                    },
                    {
                      key: 'reviews',
                      label: 'Reviews',
                      icon: 'chat',
                      content: <CategoryReviewsPanel auth={auth} />,
                    },
                  ]}
                />
              </section>
            )}

            {section === 'security' && <BackupAuthenticator auth={auth} />}
            {section === 'staff' && scope === 'admin' && <Staff request={(path, body) => call(auth, path, body)} />}
            {section === 'riders' && (scope === 'admin' || scope === 'support') && (
              <Riders request={(path, body) => call(auth, path, body)} canManage={scope === 'admin'} />
            )}
            {section==='operations' && scope==='admin' && <Operations model={operations}/>}
            {section === 'audit' && scope === 'admin' && <AuditLog request={(path, body) => call(auth, path, body)} />}

            {section === 'scheduled' && (
              <section className="dispatch-group" aria-labelledby="dispatch-page-title">
                <Schedules request={(path, body) => call(auth, path, body)} />
              </section>
            )}

            {section === 'pricing' && (
              <section className="dispatch-group" aria-labelledby="dispatch-page-title">
                <SectionTabs
                  id="pricing-views"
                  label="Pricing views"
                  tabs={[
                    { label: 'Vehicle categories', icon: 'car', content: <Categories request={(path, body) => call(auth, path, body)} /> },
                    { label: 'Map fares', icon: 'mapPin', content: <MapRates auth={auth} /> },
                    { label: 'Fare simulator', icon: 'car', content: <FareSimulator auth={auth} /> },
                    { label: 'Promotions and referrals', icon: 'cash', content: <Promotions request={(path, body) => call(auth, path, body)} /> },
                  ]}
                />
              </section>
            )}

            {section === 'finance' && (
              <section className="dispatch-group" aria-labelledby="dispatch-page-title">
                <SectionTabs
                  id="finance-views"
                  label="Finance views"
                  tabs={[
                    { label: 'Cash commissions & settlements', icon: 'cash', content: <Finance request={(path, body) => call(auth, path, body)} /> },
                    { label: 'Driver online-ride payouts', icon: 'chart', content: <Payouts request={(path, body) => call(auth, path, body)} /> },
                    { label: 'Reconciliation', icon: 'chart', content: <Reports request={(path, body) => call(auth, path, body)} /> },
                    { label: 'Statements', icon: 'cash', content: <Statements request={(path, body) => call(auth, path, body)} /> },
                  ]}
                />
              </section>
            )}

            {section === 'policies' && (
              <section className="dispatch-group" aria-labelledby="dispatch-page-title">
                <SectionTabs
                  id="policy-views"
                  label="Dispatch policy views"
                  tabs={[
                    { label: 'Platform settings', icon: 'settings', content: <PlatformSettings request={(path, body) => call(auth, path, body)} /> },
                    ...(scope==='admin'?[{label:'Driver cancellations',icon:'shield' as const,content:<ReleasePolicy request={(path,body)=>call(auth,path,body)}/> }]:[]),
                    { label: 'Driver offers', icon: 'zap', content: <Matching auth={auth} /> },
                    { label: 'Waiting and cancellation', icon: 'clock', content: <PickupPolicy request={(path, body) => call(auth, path, body)} /> },
                    {
                      label: 'Simultaneous rides',
                      icon: 'route',
                      content: (
                        <ConcurrentRides
                          request={(path, body) => call(auth, path, body)}
                          select={id => {
                            const position = trips.findIndex(trip => trip.id === id);
                            setSearch('');
                            setFilter('all');
                            changePage(position < 0 ? 1 : Math.floor(position / pageSize) + 1);
                            setSelectedId(id);
                            window.location.hash = 'rides';
                          }}
                        />
                      ),
                    },
                    { label: 'Saved places', icon: 'mapPin', content: <PlaceSettings request={(path, body) => call(auth, path, body)} /> },
                  ]}
                />
              </section>
            )}

            {section === 'safety' && (
              <section className="dispatch-group" aria-labelledby="dispatch-page-title">
                <SectionTabs
                  id="safety-views"
                  label="Safety and support views"
                  tabs={[
                    {
                      label: 'Safety and SOS',
                      icon: 'shield',
                      badge: opsSummary.activeSos > 0 ? String(opsSummary.activeSos) : undefined,
                      content: <Safety request={(path, body) => call(auth, path, body)} />,
                    },
                    ...(scope==='admin'?[{label:'Trip safeguards',icon:'shield' as const,content:<SafetyPolicy request={(path,body)=>call(auth,path,body)}/> }]:[]),
                    { label: 'Support and reviews', icon: 'support', content: <Support request={(path, body) => call(auth, path, body)} embedded /> },
                    { label: 'Category reviews', icon: 'star', content: <CategoryReviewsPanel auth={auth} /> },
                    { label: 'Privacy requests', icon: 'lock', content: <Privacy request={(path, body) => call(auth, path, body)} /> },
                  ]}
                />
              </section>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}

const idleLimit = 30 * 60 * 1000;
const activityKey = 'yamu-dispatch-activity-' + environment;

function App({ auth }: { auth: SupabaseClient }) {
  const [scope, setScope] = useState<StaffScope>('admin');
  const [state, setState] = useState<'checking' | 'signed-in' | 'signed-out'>('checking');
  const [recoveryError, setRecoveryError] = useState('');
  const signingOut=useRef(false);
  const signOut = useCallback(() => {
    if(signingOut.current)return;
    signingOut.current=true;
    sessionStorage.removeItem(activityKey);
    setState('checking');
    void auth.auth.signOut({scope:'local'}).finally(()=>{
      signingOut.current=false;
      setState('signed-out');
    });
  }, [auth]);
  const recover = useCallback(async () => {
    setRecoveryError('');
    const last = Number(sessionStorage.getItem(activityKey));
    if (!last || Date.now() - last >= idleLimit || last > Date.now()) {
      signOut();
      return;
    }
    try {
      const { data, error } = await auth.auth.getSession();
      if (error || !data.session) {
        signOut();
        return;
      }
      const assurance = await auth.auth.mfa.getAuthenticatorAssuranceLevel();
      if (assurance.error || assurance.data.currentLevel !== 'aal2') {
        signOut();
        return;
      }
      const user = await call<{ role: string; scope: StaffScope }>(auth, 'me');
      if (user.role !== 'dispatcher') {
        signOut();
        return;
      }
      if (Date.now() - Number(sessionStorage.getItem(activityKey)) >= idleLimit) {
        signOut();
        return;
      }
      setScope(user.scope);
      setState('signed-in');
    } catch (error) {
      if (error instanceof DispatchAccessError) {
        signOut();
        return;
      }
      setRecoveryError('Could not restore dispatch access. Retry when the connection is available.');
    }
  }, [auth, signOut]);
  useEffect(() => {
    void recover();
  }, [recover]);
  useEffect(()=>{
    if(state!=='checking'||!recoveryError||signingOut.current)return;
    const retry=()=>{if(!signingOut.current && navigator.onLine)void recover();};
    const timer=setTimeout(retry,10000);
    window.addEventListener('online',retry);
    return ()=>{clearTimeout(timer);window.removeEventListener('online',retry);};
  },[state,recoveryError,recover]);
  useEffect(() => {
    const {
      data: { subscription },
    } = auth.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT') {
        sessionStorage.removeItem(activityKey);
        setState('signed-out');
      }
    });
    return () => subscription.unsubscribe();
  }, [auth]);
  useEffect(() => {
    if (state !== 'signed-in') return;
    const controller=new AbortController();
    let checking=false;
    const checkAccess=async()=>{
      if(checking||document.visibilityState!=='visible'||signingOut.current)return;
      checking=true;
      try{
        const user=await call<{role:string;scope:StaffScope}>(auth,'me',undefined,controller.signal);
        if(controller.signal.aborted||signingOut.current)return;
        if(user.role!=='dispatcher'||!user.scope)signOut();
        else setScope(user.scope);
      }catch(error){
        if(error instanceof DispatchAccessError&&!controller.signal.aborted)signOut();
      }finally{checking=false;}
    };
    const interval=setInterval(checkAccess,30000);
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const remaining=idleLimit-(Date.now()-Number(sessionStorage.getItem(activityKey)));
      if (!Number.isFinite(remaining)||remaining>idleLimit||remaining<=0) {
        signOut();
        return;
      }
      timer = setTimeout(check, remaining);
    };
    const activity = (event: Event) => {
      if (!event.isTrusted) return;
      const elapsed = Date.now() - Number(sessionStorage.getItem(activityKey));
      if (!Number.isFinite(elapsed)||elapsed<0||elapsed>=idleLimit) {
        signOut();
        return;
      }
      sessionStorage.setItem(activityKey, String(Date.now()));
      check();
    };
    const denied = () => signOut();
    window.addEventListener('yamu-dispatch-denied', denied);
    for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(event, activity, { passive: true });
    const resume=()=>{check();void checkAccess();};
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('pageshow',resume);
    window.addEventListener('yamu-permission-changed',checkAccess);
    check();
    return () => {
      clearTimeout(timer);
      window.removeEventListener('yamu-dispatch-denied', denied);
      for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.removeEventListener(event, activity);
      controller.abort();
      clearInterval(interval);
      document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('pageshow',resume);
      window.removeEventListener('yamu-permission-changed',checkAccess);
    };
  }, [state, signOut]);
  if (state === 'checking') {
    return (
      <main className="session-loading-shell">
        <div className="surface session-loading-card">
          {!recoveryError ? (
            <Loading label="Restoring Yamu Dispatch session…" />
          ) : (
            <>
              <span className="brand-logo-slot" aria-hidden="true" dangerouslySetInnerHTML={{ __html: logo }} />
              <h2>Session check interrupted</h2>
              <p className="error" role="alert" style={{ width: '100%' }}>
                {recoveryError}
              </p>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                <button type="button" className="primary" onClick={() => void recover()}>
                  Retry
                </button>
                <button type="button" className="secondary" onClick={signOut}>
                  Sign out
                </button>
              </div>
            </>
          )}
        </div>
      </main>
    );
  }
  return state === 'signed-in' ? (
    <Dispatch key={scope} auth={auth} onSignOut={signOut} scope={scope} />
  ) : (
    <SignIn
      auth={auth}
      onReady={role => {
        setScope(role);
        sessionStorage.setItem(activityKey, String(Date.now()));
        setState('signed-in');
      }}
    />
  );
}

const root = createRoot(document.getElementById('root')!);
if (apiUrl && supabaseUrl && supabaseKey) {
  const auth = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: true, storage: window.sessionStorage, detectSessionInUrl: false } });
  root.render(<App auth={auth} />);
} else {
  root.render(
    <>
      <header>
        <Brand />
      </header>
      <main className="main">
        <h1>Dispatch setup</h1>
        <p>Connect this console to its API and Supabase project to sign in.</p>
      </main>
    </>,
  );
}
