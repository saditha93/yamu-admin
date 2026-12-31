import { useEffect, useState, type FormEvent } from 'react';

type Campaign = {
  code: string;
  enabled: boolean;
  percent: number;
  fixed_minor: number;
  expires_at: string;
  max_uses: number;
  per_rider: number;
  budget_minor: string;
  first_ride: boolean;
  category_code: string | null;
  route_id: string | null;
  uses: number;
  reserved: number;
  completed: number;
};

type Data = {
  campaigns: Campaign[];
  referralPolicy: { enabled: boolean; reward_minor: number; budget_minor: string };
  referralStats: { total: number; awarded: number; reserved: number };
  rewardCodes: { code: string; enabled: boolean; fixed_minor: number; expires_at: string }[];
};

type Preset = {
  label: string;
  code: string;
  mode: 'percent' | 'fixed';
  percent: number;
  fixedLkr: number;
  maxUses: number;
  perRider: number;
  budgetLkr: number;
  firstRide: boolean;
  category: string;
};

const money = (n: number) =>
  new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 0 }).format(n / 100);

const PROMO_PRESETS: Preset[] = [
  { label: 'Welcome 20%', code: 'WELCOME20', mode: 'percent', percent: 20, fixedLkr: 0, maxUses: 500, perRider: 1, budgetLkr: 50000, firstRide: true, category: '' },
  { label: 'Tuk LKR 100 Off', code: 'TUK100', mode: 'fixed', percent: 0, fixedLkr: 100, maxUses: 300, perRider: 3, budgetLkr: 30000, firstRide: false, category: 'tuk' },
  { label: 'Weekend 15%', code: 'WEEKEND15', mode: 'percent', percent: 15, fixedLkr: 0, maxUses: 400, perRider: 2, budgetLkr: 40000, firstRide: false, category: '' },
  { label: 'Airport LKR 500', code: 'BIA500', mode: 'fixed', percent: 0, fixedLkr: 500, maxUses: 200, perRider: 2, budgetLkr: 100000, firstRide: false, category: '' },
];

function MiniRing({ pct, color, caption }: { pct: number; color: string; caption: string }) {
  const size = 54;
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div style={{ display: 'grid', justifyItems: 'center', gap: 3 }}>
      <div style={{ position: 'relative', width: size, height: size, display: 'inline-grid', placeItems: 'center' }}>
        <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }} aria-hidden="true">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#EAE3D5" strokeWidth="5.5" />
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth="5.5" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c - (clamped / 100) * c} />
        </svg>
        <span style={{ position: 'absolute', fontSize: 11.5, fontWeight: 800, color: '#0B3F36' }}>{Math.round(clamped)}%</span>
      </div>
      <span style={{ fontSize: 10.5, fontWeight: 700, color: '#566B6B' }}>{caption}</span>
    </div>
  );
}

function ToggleSwitch({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      style={{
        width: 44,
        height: 24,
        minHeight: 24,
        borderRadius: 999,
        border: 'none',
        padding: 0,
        position: 'relative',
        background: checked ? '#0F766E' : '#D5CEC0',
        transition: 'background 180ms ease',
        flexShrink: 0,
        cursor: disabled ? 'default' : 'pointer',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          position: 'absolute',
          top: 3,
          left: 3,
          width: 18,
          height: 18,
          borderRadius: '50%',
          background: '#FFFFFF',
          boxShadow: '0 2px 5px rgba(0,0,0,0.22)',
          transform: checked ? 'translateX(20px)' : 'translateX(0)',
          transition: 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      />
    </button>
  );
}

function localDatetimeValue(iso?: string) {
  const target = iso ? Date.parse(iso) : Date.now() + 14 * 86400000;
  return new Date(target - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function Promotions({ request }: { request: <T>(path: string, body?: object) => Promise<T> }) {
  const [choices, setChoices] = useState<{ categories: { code: string; name: string }[]; routes: { id: string; pickup: string; dropoff: string }[] }>();
  const [choicesError, setChoicesError] = useState(false);
  const [data, setData] = useState<Data>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [view, setView] = useState<'campaigns' | 'referrals'>('campaigns');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused' | 'expired'>('all');

  // Create / Edit Promotion form state
  const [showCreator, setShowCreator] = useState(false);
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState(PROMO_PRESETS[0].code);
  const [discountMode, setDiscountMode] = useState<'percent' | 'fixed'>(PROMO_PRESETS[0].mode);
  const [discountValue, setDiscountValue] = useState(String(PROMO_PRESETS[0].percent));
  const [expiryInput, setExpiryInput] = useState(localDatetimeValue());
  const [maxUsesInput, setMaxUsesInput] = useState(String(PROMO_PRESETS[0].maxUses));
  const [perRiderInput, setPerRiderInput] = useState(String(PROMO_PRESETS[0].perRider));
  const [budgetInput, setBudgetInput] = useState(String(PROMO_PRESETS[0].budgetLkr));
  const [categoryInput, setCategoryInput] = useState(PROMO_PRESETS[0].category);
  const [routeInput, setRouteInput] = useState('');
  const [firstRideInput, setFirstRideInput] = useState(PROMO_PRESETS[0].firstRide);
  const [enabledInput, setEnabledInput] = useState(true);

  async function load(body?: object, msg?: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setData(await request<Data>('admin/promotions', body));
      if (msg) setNotice(msg);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Campaigns unavailable');
      return false;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let current = true;
    void load();
    void Promise.all([
      request<{ categories: { code: string; name: string }[] }>('admin/categories'),
      request<{ id: string; pickup: string; dropoff: string }[]>('admin/map-settings'),
    ])
      .then(([vehicles, routes]) => {
        if (current) setChoices({ categories: vehicles.categories, routes });
      })
      .catch(() => {
        if (current) setChoicesError(true);
      });
    return () => {
      current = false;
    };
  }, []);

  function applyPreset(pr: Preset) {
    setEditingCode(null);
    setCodeInput(pr.code);
    setDiscountMode(pr.mode);
    setDiscountValue(String(pr.mode === 'percent' ? pr.percent : pr.fixedLkr));
    setExpiryInput(localDatetimeValue());
    setMaxUsesInput(String(pr.maxUses));
    setPerRiderInput(String(pr.perRider));
    setBudgetInput(String(pr.budgetLkr));
    setCategoryInput(pr.category);
    setRouteInput('');
    setFirstRideInput(pr.firstRide);
    setEnabledInput(true);
    setShowCreator(true);
    setError('');
  }

  function startEdit(p: Campaign) {
    setEditingCode(p.code);
    setCodeInput(p.code);
    const isFixed = p.fixed_minor > 0;
    setDiscountMode(isFixed ? 'fixed' : 'percent');
    setDiscountValue(String(isFixed ? p.fixed_minor / 100 : p.percent));
    setExpiryInput(localDatetimeValue(p.expires_at));
    setMaxUsesInput(String(p.max_uses));
    setPerRiderInput(String(p.per_rider));
    setBudgetInput(String(Number(p.budget_minor) / 100));
    setCategoryInput(p.category_code ?? '');
    setRouteInput(p.route_id ?? '');
    setFirstRideInput(p.first_ride);
    setEnabledInput(p.enabled);
    setShowCreator(true);
    setError('');
  }

  async function saveCampaign(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const cleanCode = codeInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleanCode.length < 3 || cleanCode.length > 24) {
      setError('Promo code must be 3–24 alphanumeric characters (A–Z, 0–9).');
      return;
    }
    if (cleanCode.startsWith('R') && cleanCode.length === 24) {
      setError('24-character codes starting with R are reserved for referral rewards.');
      return;
    }
    const rawVal = Number(discountValue);
    if (!Number.isFinite(rawVal) || rawVal <= 0) {
      setError(discountMode === 'percent' ? 'Enter a discount percentage between 1 and 100.' : 'Enter a fixed LKR discount greater than 0.');
      return;
    }
    const percent = discountMode === 'percent' ? Math.min(100, Math.round(rawVal)) : 0;
    const fixedMinor = discountMode === 'fixed' ? Math.round(rawVal * 100) : 0;
    const parsedExpiry = new Date(expiryInput);
    if (Number.isNaN(parsedExpiry.getTime())) {
      setError('Choose a valid campaign expiry date and time.');
      return;
    }

    const ok = await load(
      {
        code: cleanCode,
        enabled: enabledInput,
        percent,
        fixedMinor,
        expiresAt: parsedExpiry.toISOString(),
        maxUses: Math.max(1, Math.round(Number(maxUsesInput) || 1)),
        perRider: Math.max(1, Math.round(Number(perRiderInput) || 1)),
        budgetMinor: Math.max(100, Math.round((Number(budgetInput) || 1) * 100)),
        firstRide: firstRideInput,
        categoryCode: categoryInput || null,
        routeId: routeInput || null,
      },
      editingCode ? `Updated campaign ${cleanCode}.` : `Launched campaign ${cleanCode}.`,
    );
    if (ok) {
      setShowCreator(false);
      setEditingCode(null);
    }
  }

  function quickToggle(p: Campaign) {
    void load(
      {
        code: p.code,
        enabled: !p.enabled,
        percent: p.percent,
        fixedMinor: p.fixed_minor,
        expiresAt: p.expires_at,
        maxUses: p.max_uses,
        perRider: p.per_rider,
        budgetMinor: Number(p.budget_minor),
        firstRide: p.first_ride,
        categoryCode: p.category_code,
        routeId: p.route_id,
      },
      `${p.code} ${!p.enabled ? 'activated' : 'paused'}.`,
    );
  }

  const allCampaigns = data?.campaigns ?? [];
  const activeCount = allCampaigns.filter(c => c.enabled && Date.parse(c.expires_at) > Date.now()).length;
  const totalUses = allCampaigns.reduce((s, c) => s + c.uses, 0);
  const totalSpend = allCampaigns.reduce((s, c) => s + c.completed, 0);

  const visibleCampaigns = allCampaigns.filter(c => {
    const expired = Date.parse(c.expires_at) <= Date.now();
    if (statusFilter === 'active') return c.enabled && !expired;
    if (statusFilter === 'paused') return !c.enabled && !expired;
    if (statusFilter === 'expired') return expired;
    return true;
  });

  return (
    <section className="surface matching" style={{ display: 'grid', gap: 18, padding: 20, borderRadius: 22 }}>
      {/* Header */}
      <div className="panel-head" style={{ padding: 0, alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ width: 44, height: 44, borderRadius: 15, background: 'linear-gradient(135deg,#EDE9FE,#DDD6FE)', color: '#5B21B6', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
            </svg>
          </span>
          <div>
            <h2 style={{ margin: '0 0 3px', color: '#0B3F36', fontSize: 19 }}>Promotions, Coupon Campaigns &amp; Referrals</h2>
            <small className="queue-subtotal" style={{ margin: 0 }}>
              Launch % or fixed LKR promo codes with redemption rings, budget caps &amp; automatic referral wallet bonuses
            </small>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="primary"
            disabled={busy || !choices}
            onClick={() => {
              if (showCreator && !editingCode) setShowCreator(false);
              else applyPreset(PROMO_PRESETS[0]);
            }}
          >
            {showCreator && !editingCode ? 'Close Form' : '+ Create Promotion'}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void load()}>
            {busy ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,170px),1fr))', gap: 12 }}>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Active Campaigns</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0B3F36', marginTop: 4 }}>{data ? activeCount : '—'}</div>
          <div style={{ fontSize: 11.5, color: '#047857', fontWeight: 700 }}>{allCampaigns.length} total configured</div>
        </div>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Total Redemptions</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0B3F36', marginTop: 4 }}>{data ? totalUses : '—'}</div>
          <div style={{ fontSize: 11.5, color: '#566B6B' }}>Applied across completed rides</div>
        </div>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Discount Funded</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#B45309', marginTop: 4 }}>{data ? money(totalSpend) : '—'}</div>
          <div style={{ fontSize: 11.5, color: '#566B6B' }}>Subsidized by platform</div>
        </div>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Referrals Awarded</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0F766E', marginTop: 4 }}>
            {data ? `${data.referralStats.awarded} / ${data.referralStats.total}` : '—'}
          </div>
          <div style={{ fontSize: 11.5, color: '#566B6B' }}>Auto Yamu Wallet credits</div>
        </div>
      </div>

      {/* Segmented View Tabs */}
      <div style={{ display: 'inline-flex', gap: 4, padding: 4, borderRadius: 999, background: '#EFE9DE', width: 'fit-content' }}>
        <button
          type="button"
          onClick={() => setView('campaigns')}
          style={{
            padding: '7px 15px',
            minHeight: 36,
            borderRadius: 999,
            border: 'none',
            fontWeight: 700,
            fontSize: 12.8,
            background: view === 'campaigns' ? '#0B3F36' : 'transparent',
            color: view === 'campaigns' ? '#FFFFFF' : '#566B6B',
          }}
        >
          Promo Coupons ({allCampaigns.length})
        </button>
        <button
          type="button"
          onClick={() => setView('referrals')}
          style={{
            padding: '7px 15px',
            minHeight: 36,
            borderRadius: 999,
            border: 'none',
            fontWeight: 700,
            fontSize: 12.8,
            background: view === 'referrals' ? '#0B3F36' : 'transparent',
            color: view === 'referrals' ? '#FFFFFF' : '#566B6B',
          }}
        >
          Referral Rewards ({data?.referralStats.awarded ?? 0})
        </button>
      </div>

      {choicesError && <p className="error" role="alert" style={{ margin: 0 }}>Could not load vehicle categories or routes. Refresh before creating campaigns.</p>}
      {error && <p className="error" role="alert" style={{ margin: 0 }}>{error}</p>}
      {notice && (
        <p role="status" style={{ margin: 0, padding: '11px 16px', borderRadius: 14, background: '#E4F3EB', color: '#0B3F36', fontWeight: 700, border: '1px solid #A7DFC2' }}>
          {notice}
        </p>
      )}

      {!data && !error ? (
        <div
          className="dashboard-loading"
          role="status"
          style={{ width: '100%', minHeight: '16rem', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, textAlign: 'center' }}
        >
          <span aria-hidden="true" />
          <p>Loading promotions &amp; referral policy…</p>
        </div>
      ) : view === 'campaigns' ? (
        <>
          {/* Create / Edit Promotion Studio */}
          {showCreator && (
            <form
              className="receipt"
              style={{
                background: '#FFFFFF',
                border: '1.5px solid #E8A838',
                borderRadius: 20,
                padding: 18,
                display: 'grid',
                gap: 14,
                color: '#132222',
                boxShadow: '0 12px 28px rgba(11,63,54,0.08)',
              }}
              onSubmit={e => void saveCampaign(e)}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <strong style={{ fontSize: 16, color: '#0B3F36' }}>
                    {editingCode ? `Edit Campaign · ${editingCode}` : '+ Create New Promotion Campaign'}
                  </strong>
                  <div style={{ fontSize: 12.2, color: '#566B6B' }}>Choose either % off or fixed LKR discount, usage limits &amp; target scope</div>
                </div>
                {!editingCode && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {PROMO_PRESETS.map(pr => (
                      <button key={pr.code} type="button" className="secondary" style={{ padding: '4px 11px', minHeight: 32, fontSize: 12 }} onClick={() => applyPreset(pr)}>
                        {pr.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,190px),1fr))', gap: 10 }}>
                <label>
                  Promo Code (A–Z, 0–9)
                  <input
                    value={codeInput}
                    readOnly={!!editingCode}
                    onChange={e => setCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24))}
                    placeholder="WELCOME20"
                    required
                    minLength={3}
                    maxLength={24}
                  />
                </label>

                <div style={{ display: 'grid', gap: 5 }}>
                  <span style={{ fontSize: '0.84rem', fontWeight: 600, color: '#566B6B' }}>Discount Type</span>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, padding: 3, background: '#EFE9DE', borderRadius: 12 }}>
                    <button
                      type="button"
                      onClick={() => {
                        setDiscountMode('percent');
                        if (Number(discountValue) > 100 || Number(discountValue) <= 0) setDiscountValue('15');
                      }}
                      style={{
                        border: 'none',
                        borderRadius: 9,
                        minHeight: 34,
                        fontWeight: 700,
                        fontSize: 12.5,
                        background: discountMode === 'percent' ? '#0B3F36' : 'transparent',
                        color: discountMode === 'percent' ? '#FFFFFF' : '#566B6B',
                      }}
                    >
                      % Percent
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDiscountMode('fixed');
                        if (Number(discountValue) <= 0) setDiscountValue('100');
                      }}
                      style={{
                        border: 'none',
                        borderRadius: 9,
                        minHeight: 34,
                        fontWeight: 700,
                        fontSize: 12.5,
                        background: discountMode === 'fixed' ? '#0B3F36' : 'transparent',
                        color: discountMode === 'fixed' ? '#FFFFFF' : '#566B6B',
                      }}
                    >
                      Fixed LKR
                    </button>
                  </div>
                </div>

                <label>
                  {discountMode === 'percent' ? 'Discount Percentage (%)' : 'Fixed Discount (LKR)'}
                  <input
                    type="number"
                    min={1}
                    max={discountMode === 'percent' ? 100 : 100000}
                    step={discountMode === 'percent' ? 1 : 10}
                    value={discountValue}
                    onChange={e => setDiscountValue(e.target.value)}
                    required
                  />
                </label>

                <label>
                  Expiry (Local Time)
                  <input type="datetime-local" value={expiryInput} onChange={e => setExpiryInput(e.target.value)} required />
                </label>
                <label>
                  Total Uses Cap
                  <input type="number" min={1} max={100000} value={maxUsesInput} onChange={e => setMaxUsesInput(e.target.value)} required />
                </label>
                <label>
                  Uses Per Rider
                  <input type="number" min={1} max={100} value={perRiderInput} onChange={e => setPerRiderInput(e.target.value)} required />
                </label>
                <label>
                  Total Budget (LKR)
                  <input type="number" min={1} step={10} value={budgetInput} onChange={e => setBudgetInput(e.target.value)} required />
                </label>
                <label>
                  Vehicle Category
                  <select value={categoryInput} onChange={e => setCategoryInput(e.target.value)}>
                    <option value="">All categories</option>
                    {categoryInput && !choices?.categories.some(c => c.code === categoryInput) && <option value={categoryInput}>{categoryInput}</option>}
                    {choices?.categories.map(c => (
                      <option key={c.code} value={c.code}>{c.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Service Area / Route
                  <select value={routeInput} onChange={e => setRouteInput(e.target.value)}>
                    <option value="">All service areas</option>
                    {routeInput && !choices?.routes.some(r => r.id === routeInput) && <option value={routeInput}>Current route</option>}
                    {choices?.routes.map(r => (
                      <option key={r.id} value={r.id}>{r.pickup} → {r.dropoff}</option>
                    ))}
                  </select>
                </label>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <input type="checkbox" checked={firstRideInput} onChange={e => setFirstRideInput(e.target.checked)} /> First ride only
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <input type="checkbox" checked={enabledInput} onChange={e => setEnabledInput(e.target.checked)} /> Active immediately
                  </label>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setShowCreator(false);
                      setEditingCode(null);
                    }}
                  >
                    Cancel
                  </button>
                  <button className="primary" disabled={busy || !choices}>
                    {editingCode ? 'Save Campaign' : 'Launch Campaign'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Filter Pills */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(
              [
                ['all', `All (${allCampaigns.length})`],
                ['active', `Active (${activeCount})`],
                ['paused', `Paused (${allCampaigns.filter(c => !c.enabled && Date.parse(c.expires_at) > Date.now()).length})`],
                ['expired', `Expired (${allCampaigns.filter(c => Date.parse(c.expires_at) <= Date.now()).length})`],
              ] as const
            ).map(([key, label]) => {
              const active = statusFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  style={{
                    padding: '6px 13px',
                    minHeight: 34,
                    borderRadius: 999,
                    fontWeight: 700,
                    fontSize: 12.2,
                    border: active ? '1.5px solid #0B3F36' : '1px solid #E5DFD3',
                    background: active ? '#0B3F36' : '#FBF8F3',
                    color: active ? '#FFFFFF' : '#0B3F36',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Visual Coupon Cards Grid */}
          {!visibleCampaigns.length ? (
            <p className="empty">No promotion coupons in this filter. Click "+ Create Promotion" to launch one.</p>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,300px),1fr))', gap: 14 }}>
              {visibleCampaigns.map(p => {
                const expired = Date.parse(p.expires_at) <= Date.now();
                const usePct = Math.min(100, Math.round((p.uses / Math.max(1, p.max_uses)) * 100));
                const budPct = Math.min(100, Math.round((p.completed / Math.max(1, Number(p.budget_minor))) * 100));
                const statusLabel = expired ? 'Expired' : p.enabled ? 'Active' : 'Paused';
                const statusStyle = expired
                  ? { bg: '#FEE2E2', fg: '#991B1B' }
                  : p.enabled
                    ? { bg: '#D1FAE5', fg: '#065F46' }
                    : { bg: '#F3F4F6', fg: '#4B5563' };
                const catName = p.category_code ? choices?.categories.find(c => c.code === p.category_code)?.name ?? p.category_code : 'All vehicles';

                return (
                  <article
                    key={p.code}
                    style={{
                      background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)',
                      border: '1px solid rgba(15,61,62,0.1)',
                      borderTop: `4px solid ${p.enabled && !expired ? '#0F766E' : expired ? '#DC2626' : '#9CA3AF'}`,
                      borderRadius: 20,
                      padding: 16,
                      display: 'grid',
                      gap: 12,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 17, color: '#0B3F36', letterSpacing: '0.02em' }}>{p.code}</strong>
                          <span style={{ background: statusStyle.bg, color: statusStyle.fg, padding: '2px 9px', borderRadius: 99, fontSize: 11, fontWeight: 800 }}>
                            {statusLabel}
                          </span>
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                          <span style={{ background: '#FEF3C7', color: '#92400E', padding: '2px 10px', borderRadius: 99, fontSize: 12, fontWeight: 800 }}>
                            {p.fixed_minor > 0 ? `${money(p.fixed_minor)} OFF` : `${p.percent}% OFF`}
                          </span>
                          <span style={{ background: '#E4F3EB', color: '#0B3F36', padding: '2px 9px', borderRadius: 99, fontSize: 11.5, fontWeight: 700 }}>
                            {catName}
                          </span>
                          {p.first_ride && (
                            <span style={{ background: '#EDE9FE', color: '#5B21B6', padding: '2px 9px', borderRadius: 99, fontSize: 11.5, fontWeight: 700 }}>
                              First ride
                            </span>
                          )}
                        </div>
                      </div>
                      {!expired && (
                        <ToggleSwitch
                          checked={p.enabled}
                          disabled={busy}
                          label={`Toggle ${p.code} active state`}
                          onChange={() => quickToggle(p)}
                        />
                      )}
                    </div>

                    {/* Dual Ring + Bar Telemetry */}
                    <div style={{ display: 'flex', justifyContent: 'space-around', alignItems: 'center', background: '#FFFFFF', borderRadius: 16, padding: '12px 10px', border: '1px solid rgba(15,61,62,0.08)' }}>
                      <MiniRing pct={usePct} color="#0F766E" caption={`${p.uses} / ${p.max_uses} uses`} />
                      <MiniRing pct={budPct} color="#E8A838" caption={`${money(p.completed)} / ${money(Number(p.budget_minor))}`} />
                    </div>

                    <div style={{ display: 'grid', gap: 5, fontSize: 12, color: '#566B6B' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <span>Per rider cap: <strong>{p.per_rider}×</strong></span>
                        <span>Reserved: <strong>{money(p.reserved)}</strong></span>
                      </div>
                      <div style={{ height: 6, borderRadius: 99, background: '#E5DFD3', overflow: 'hidden' }}>
                        <div style={{ width: `${usePct}%`, height: '100%', background: 'linear-gradient(90deg,#0F766E,#E8A838)', borderRadius: 99 }} />
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 2 }}>
                        <span>Expires {new Date(p.expires_at).toLocaleDateString('en-LK', { dateStyle: 'medium' })}</span>
                        <button type="button" className="secondary" style={{ minHeight: 34, padding: '4px 12px', fontSize: 12 }} onClick={() => startEdit(p)}>
                          Edit Coupon
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      ) : (
        /* Referrals View */
        data && (
          <div style={{ display: 'grid', gap: 16 }}>
            <form
              className="receipt"
              style={{
                maxWidth: 580,
                background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)',
                border: '1px solid rgba(15,61,62,0.12)',
                borderTop: '4px solid #0B3F36',
                borderRadius: 20,
                padding: 18,
                display: 'grid',
                gap: 12,
                color: '#132222',
              }}
              key={JSON.stringify(data.referralPolicy)}
              onSubmit={e => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void load(
                  {
                    action: 'referral',
                    enabled: f.has('enabled'),
                    rewardMinor: Math.round(Number(f.get('reward')) * 100),
                    budgetMinor: Math.round(Number(f.get('budget')) * 100),
                  },
                  'Saved referral reward policy.',
                );
              }}
            >
              <div>
                <strong style={{ fontSize: 16, color: '#0B3F36' }}>Automatic Referral Wallet Credits</strong>
                <div style={{ fontSize: 12.5, color: '#566B6B' }}>Credits both referrer and referred rider automatically after the first completed ride</div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,180px),1fr))', gap: 10 }}>
                <label>Reward per Referral (LKR)<input name="reward" type="number" min="1" max="1000" step="10" defaultValue={data.referralPolicy.reward_minor / 100} required /></label>
                <label>Total Referral Budget (LKR)<input name="budget" type="number" min="1" step="100" defaultValue={Number(data.referralPolicy.budget_minor) / 100} required /></label>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <input type="checkbox" name="enabled" defaultChecked={data.referralPolicy.enabled} /> Enable automatic referral credits
                </label>
                <button className="primary" disabled={busy}>Save Referral Policy</button>
              </div>
              <p style={{ margin: 0, fontSize: 13, color: '#566B6B' }}>
                {data.referralStats.total} registered · <strong>{data.referralStats.awarded} awarded</strong> · Reserved {money(data.referralStats.reserved)}
              </p>
            </form>

            {data.rewardCodes.length > 0 && (
              <div style={{ display: 'grid', gap: 8 }}>
                <h3 style={{ margin: 0, color: '#0B3F36', fontSize: 15 }}>Issued Referral Reward Vouchers ({data.rewardCodes.length})</h3>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {data.rewardCodes.map(r => (
                    <span
                      key={r.code}
                      style={{
                        background: '#FBF8F3',
                        border: '1px solid #E5DFD3',
                        borderRadius: 12,
                        padding: '7px 12px',
                        fontSize: 12,
                        color: '#0B3F36',
                      }}
                    >
                      <code>{r.code}</code> · <strong>{money(r.fixed_minor)}</strong> · exp {new Date(r.expires_at).toLocaleDateString()}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )
      )}
    </section>
  );
}
