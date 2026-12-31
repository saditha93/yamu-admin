import { useEffect, useState, type FormEvent } from 'react';

type Category = {
  code: string;
  name: string;
  seats: number;
  multiplier: number;
  enabled: boolean;
  firstKmIncluded: number;
  firstKmMinor: number;
  extraKmMinor: number;
  perMinMinor: number;
  minFareMinor: number;
  promoBadge: string | null;
  imageUrl: string | null;
  sortOrder: number;
};

type Driver = {
  driverId: string;
  name: string;
  vehicle: string;
  plate: string;
  categoryCode: string;
  status: string;
};

type Data = { categories: Category[]; drivers: Driver[] };
type Request = <T>(path: string, body?: object) => Promise<T>;

const money = (minor: number) =>
  new Intl.NumberFormat('en-LK', {
    style: 'currency',
    currency: 'LKR',
    maximumFractionDigits: 0,
  }).format(minor / 100);

const accentFor = (code: string) =>
  code === 'tuk'
    ? '#0F766E'
    : code === 'flex' || code === 'economy'
      ? '#0284C7'
      : code === 'van' || code === 'xl'
        ? '#6D28D9'
        : code === 'intercity'
          ? '#0B3F36'
          : '#B45309';

function VehicleThumb({ code, imageUrl, size = 'md' }: { code: string; imageUrl: string | null; size?: 'sm' | 'md' }) {
  const w = size === 'sm' ? 58 : 68;
  const h = size === 'sm' ? 38 : 46;
  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt={code}
        style={{
          width: w,
          height: h,
          objectFit: 'cover',
          borderRadius: 14,
          border: '1px solid rgba(15,61,62,0.12)',
          background: '#FBF8F3',
          flexShrink: 0,
        }}
      />
    );
  }
  const color = accentFor(code);
  if (code === 'tuk') {
    return (
      <svg width={w} height={h} viewBox="0 0 68 46" style={{ borderRadius: 14, background: 'linear-gradient(135deg,#E0F2F1,#CCFBF1)', padding: 2, flexShrink: 0 }}>
        <path d="M12 32 L16 14 Q19 9 28 9 L46 9 Q53 9 55 17 L57 32 Z" fill={color} />
        <rect x="21" y="13" width="14" height="9" rx="3" fill="#FBF8F3" />
        <rect x="37" y="13" width="12" height="9" rx="3" fill="#FCD34D" />
        <circle cx="19" cy="34" r="5.5" fill="#132222" />
        <circle cx="19" cy="34" r="2" fill="#E8A838" />
        <circle cx="50" cy="34" r="5.5" fill="#132222" />
        <circle cx="50" cy="34" r="2" fill="#E8A838" />
      </svg>
    );
  }
  if (code === 'xl' || code === 'van') {
    return (
      <svg width={w} height={h} viewBox="0 0 68 46" style={{ borderRadius: 14, background: 'linear-gradient(135deg,#EDE9FE,#DDD6FE)', padding: 2, flexShrink: 0 }}>
        <path d="M8 32 L10 14 Q12 9 18 9 L50 9 Q57 9 59 18 L60 32 Z" fill={color} />
        <rect x="14" y="13" width="11" height="9" rx="2.5" fill="#FBF8F3" />
        <rect x="28" y="13" width="11" height="9" rx="2.5" fill="#FBF8F3" />
        <rect x="42" y="13" width="12" height="9" rx="2.5" fill="#FDE68A" />
        <circle cx="19" cy="34" r="5.5" fill="#132222" />
        <circle cx="19" cy="34" r="2" fill="#E8A838" />
        <circle cx="50" cy="34" r="5.5" fill="#132222" />
        <circle cx="50" cy="34" r="2" fill="#E8A838" />
      </svg>
    );
  }
  return (
    <svg width={w} height={h} viewBox="0 0 68 46" style={{ borderRadius: 14, background: 'linear-gradient(135deg,#FEF3C7,#FDE68A)', padding: 2, flexShrink: 0 }}>
      <path d="M9 31 L14 21 L23 12 L45 12 L54 21 L60 31 Z" fill={color} />
      <path d="M24 15 L33 15 L33 21 L18 21 Z" fill="#FBF8F3" />
      <path d="M35 15 L44 15 L50 21 L35 21 Z" fill="#FBF8F3" />
      <circle cx="20" cy="33" r="5.5" fill="#132222" />
      <circle cx="20" cy="33" r="2" fill="#E8A838" />
      <circle cx="49" cy="33" r="5.5" fill="#132222" />
      <circle cx="49" cy="33" r="2" fill="#E8A838" />
    </svg>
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

function estimateCategoryFare(c: Category, km: number, mins: number, waitMins: number, surgePct: number, night: boolean) {
  const mult = (surgePct / 100) * (night ? 1.2 : 1.0);
  const waitRateMinor = c.perMinMinor > 0 ? Math.max(c.perMinMinor, 1000) : 1500;
  const waitingMinor = Math.round(waitMins * waitRateMinor);
  if (c.firstKmMinor > 0 || c.extraKmMinor > 0) {
    const extraKm = Math.max(0, km - c.firstKmIncluded);
    const raw = Math.round((c.firstKmMinor + extraKm * c.extraKmMinor + mins * c.perMinMinor) * mult) + waitingMinor;
    return { total: Math.max(c.minFareMinor, raw), waitingMinor, custom: true };
  }
  const raw = Math.round((20000 + km * 10000) * (c.multiplier / 100) * mult) + waitingMinor;
  return { total: raw, waitingMinor, custom: false };
}

const PRESETS = [
  { label: 'Tuk', code: 'tuk', name: 'Yamu Tuk', seats: 3, multiplier: 75, firstKmIncluded: 1, firstKmLkr: 120, extraKmLkr: 85, perMinLkr: 2, minFareLkr: 120, promoBadge: 'Fastest', sortOrder: 10 },
  { label: 'Flex', code: 'flex', name: 'Yamu Flex', seats: 3, multiplier: 88, firstKmIncluded: 1, firstKmLkr: 175, extraKmLkr: 108, perMinLkr: 3, minFareLkr: 180, promoBadge: 'A/C Value', sortOrder: 20 },
  { label: 'Standard', code: 'standard', name: 'Yamu Standard', seats: 4, multiplier: 100, firstKmIncluded: 1, firstKmLkr: 240, extraKmLkr: 138, perMinLkr: 4, minFareLkr: 250, promoBadge: 'Popular', sortOrder: 30 },
  { label: 'XL Van', code: 'xl', name: 'Yamu XL Van', seats: 6, multiplier: 150, firstKmIncluded: 1, firstKmLkr: 390, extraKmLkr: 190, perMinLkr: 5, minFareLkr: 400, promoBadge: 'Group', sortOrder: 40 },
  { label: 'Intercity', code: 'intercity', name: 'Intercity Express', seats: 4, multiplier: 135, firstKmIncluded: 5, firstKmLkr: 950, extraKmLkr: 132, perMinLkr: 3, minFareLkr: 950, promoBadge: 'Highway', sortOrder: 50 },
];

export function Categories({ request }: { request: Request }) {
  const [data, setData] = useState<Data>();
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // Interactive Fare Simulator state
  const [simKm, setSimKm] = useState(6.0);
  const [simMin, setSimMin] = useState(15);
  const [simWait, setSimWait] = useState(0);
  const [simSurge, setSimSurge] = useState(100);
  const [simNight, setSimNight] = useState(false);

  // Side-by-side / collapsible editor state
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [preset, setPreset] = useState(PRESETS[0]);
  const [driverQuery, setDriverQuery] = useState('');
  const [showDrivers, setShowDrivers] = useState(false);

  async function load(body?: object, msg?: string) {
    setBusy(true);
    setError('');
    setSavedNotice('');
    try {
      const next = await request<Data>('admin/categories', body);
      setData(next);
      if (msg) setSavedNotice(msg);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load vehicle categories.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function save(e: FormEvent<HTMLFormElement>, isNew = false) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const code = String(form.get('code') ?? '').trim().toLowerCase();
    const name = String(form.get('name') ?? '').trim();
    const ok = await load(
      {
        action: 'save',
        code,
        name,
        seats: Number(form.get('seats')),
        multiplier: Number(form.get('multiplier') || 100),
        enabled: form.has('enabled'),
        firstKmIncluded: Number(form.get('firstKmIncluded') || 1),
        firstKmMinor: Math.round(Number(form.get('firstKmLkr') || 0) * 100),
        extraKmMinor: Math.round(Number(form.get('extraKmLkr') || 0) * 100),
        perMinMinor: Math.round(Number(form.get('perMinLkr') || 0) * 100),
        minFareMinor: Math.round(Number(form.get('minFareLkr') || 0) * 100),
        promoBadge: String(form.get('promoBadge') ?? '').trim() || null,
        imageUrl: String(form.get('imageUrl') ?? '').trim() || null,
        sortOrder: Number(form.get('sortOrder') || 10),
      },
      `Saved tiered pricing for ${name}.`,
    );
    if (ok) {
      if (isNew) setCreating(false);
      else setEditingCode(null);
    }
  }

  function quickToggle(c: Category) {
    void load(
      {
        action: 'save',
        code: c.code,
        name: c.name,
        seats: c.seats,
        multiplier: c.multiplier,
        enabled: !c.enabled,
        firstKmIncluded: c.firstKmIncluded,
        firstKmMinor: c.firstKmMinor,
        extraKmMinor: c.extraKmMinor,
        perMinMinor: c.perMinMinor,
        minFareMinor: c.minFareMinor,
        promoBadge: c.promoBadge,
        imageUrl: c.imageUrl,
        sortOrder: c.sortOrder,
      },
      `${c.name} ${!c.enabled ? 'is now live for riders' : 'hidden from rider quotes'}.`,
    );
  }

  const categories = data?.categories ?? [];
  const activeCount = categories.filter(c => c.enabled).length;
  const tieredCount = categories.filter(c => c.firstKmMinor > 0 || c.extraKmMinor > 0).length;
  const lowestFirstKm = categories.reduce<number | null>(
    (min, c) => (c.firstKmMinor > 0 && (min === null || c.firstKmMinor < min) ? c.firstKmMinor : min),
    null,
  );
  const editingCategory = categories.find(c => c.code === editingCode) ?? null;
  const filteredDrivers = (data?.drivers ?? []).filter(d => {
    const q = driverQuery.trim().toLowerCase();
    return !q || d.name.toLowerCase().includes(q) || d.plate.toLowerCase().includes(q) || d.vehicle.toLowerCase().includes(q);
  });

  return (
    <section className="surface matching" style={{ display: 'grid', gap: 18, padding: 20, borderRadius: 22 }}>
      {/* Header */}
      <div className="panel-head" style={{ padding: 0, alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ width: 44, height: 44, borderRadius: 15, background: 'linear-gradient(135deg,#FEF3C7,#FDE68A)', color: '#92400E', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 17H3a1 1 0 0 1-1-1v-4l2.5-5.5A2 2 0 0 1 6.3 5h11.4a2 2 0 0 1 1.8 1.5L22 12v4a1 1 0 0 1-1 1h-2" />
              <circle cx="7" cy="17" r="2" />
              <circle cx="17" cy="17" r="2" />
            </svg>
          </span>
          <div>
            <h2 style={{ margin: '0 0 3px', color: '#0B3F36', fontSize: 19 }}>Vehicle Categories &amp; Tiered Pricing Studio</h2>
            <small className="queue-subtotal" style={{ margin: 0 }}>
              Independent First-km price, per-km rate, per-minute rate, minimum fare &amp; live fare simulator
            </small>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => {
              setEditingCode(null);
              setCreating(v => !v);
            }}
          >
            {creating ? 'Close New Tier' : '+ Add Vehicle Category'}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void load()}>
            {busy ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,170px),1fr))', gap: 12 }}>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Active Categories</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0B3F36', marginTop: 4 }}>{data ? `${activeCount} / ${categories.length}` : '—'}</div>
          <div style={{ fontSize: 11.5, color: '#047857', fontWeight: 700 }}>Visible in rider carousel</div>
        </div>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Custom Tiered Pricing</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0B3F36', marginTop: 4 }}>{data ? tieredCount : '—'}</div>
          <div style={{ fontSize: 11.5, color: '#566B6B' }}>First-km + per-km configured</div>
        </div>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Starting Entry Fare</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#B45309', marginTop: 4 }}>{lowestFirstKm != null ? money(lowestFirstKm) : '—'}</div>
          <div style={{ fontSize: 11.5, color: '#566B6B' }}>Lowest 1st-km price</div>
        </div>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Assigned Drivers</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0F766E', marginTop: 4 }}>{data ? data.drivers.length : '—'}</div>
          <div style={{ fontSize: 11.5, color: '#566B6B' }}>Mapped to vehicle tiers</div>
        </div>
      </div>

      {error && <p role="alert" className="error" style={{ margin: 0 }}>{error}</p>}
      {savedNotice && (
        <p role="status" style={{ margin: 0, padding: '11px 16px', borderRadius: 14, background: '#E4F3EB', color: '#0B3F36', fontWeight: 700, border: '1px solid #A7DFC2' }}>
          {savedNotice}
        </p>
      )}

      {!data && !error ? (
        <div
          className="dashboard-loading"
          role="status"
          style={{ width: '100%', minHeight: '16rem', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, textAlign: 'center' }}
        >
          <span aria-hidden="true" />
          <p>Loading vehicle categories &amp; pricing…</p>
        </div>
      ) : (
        <>
          {/* Deep Ceylon Teal Interactive Fare Estimator / Simulator */}
          <div
            style={{
              background: 'linear-gradient(135deg, #0B3F36 0%, #145C4F 100%)',
              color: '#FFFFFF',
              borderRadius: 22,
              padding: 18,
              display: 'grid',
              gap: 14,
              boxShadow: '0 10px 26px rgba(11, 63, 54, 0.16)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <strong style={{ fontSize: 15.5, color: '#FFFFFF' }}>Interactive Fare Estimator &amp; Live Simulator</strong>
                <div style={{ fontSize: 12.2, color: 'rgba(255,255,255,0.78)' }}>
                  Slide distance, duration, waiting time &amp; surge to preview real calculated LKR fares per vehicle tier
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12.2, fontWeight: 700, color: '#FDE68A' }}>Night +20%</span>
                <ToggleSwitch checked={simNight} label="Toggle night +20% simulation" onChange={() => setSimNight(v => !v)} />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,180px),1fr))', gap: 12 }}>
              <label style={{ display: 'grid', gap: 6, color: 'rgba(255,255,255,0.88)', fontSize: 12.5 }}>
                <span>Distance: <strong style={{ color: '#FFB82E' }}>{simKm.toFixed(1)} km</strong></span>
                <input type="range" min={0.5} max={50} step={0.5} value={simKm} onChange={e => setSimKm(Number(e.target.value))} style={{ accentColor: '#FFB82E', minHeight: 22, padding: 0, border: 'none', background: 'transparent' }} />
              </label>
              <label style={{ display: 'grid', gap: 6, color: 'rgba(255,255,255,0.88)', fontSize: 12.5 }}>
                <span>Duration: <strong style={{ color: '#FFB82E' }}>{simMin} min</strong></span>
                <input type="range" min={0} max={120} step={1} value={simMin} onChange={e => setSimMin(Number(e.target.value))} style={{ accentColor: '#FFB82E', minHeight: 22, padding: 0, border: 'none', background: 'transparent' }} />
              </label>
              <label style={{ display: 'grid', gap: 6, color: 'rgba(255,255,255,0.88)', fontSize: 12.5 }}>
                <span>Waiting: <strong style={{ color: '#FFB82E' }}>{simWait} min</strong></span>
                <input type="range" min={0} max={30} step={1} value={simWait} onChange={e => setSimWait(Number(e.target.value))} style={{ accentColor: '#FFB82E', minHeight: 22, padding: 0, border: 'none', background: 'transparent' }} />
              </label>
              <label style={{ display: 'grid', gap: 6, color: 'rgba(255,255,255,0.88)', fontSize: 12.5 }}>
                <span>Surge: <strong style={{ color: '#FFB82E' }}>{(simSurge / 100).toFixed(2)}x</strong></span>
                <input type="range" min={100} max={200} step={5} value={simSurge} onChange={e => setSimSurge(Number(e.target.value))} style={{ accentColor: '#FFB82E', minHeight: 22, padding: 0, border: 'none', background: 'transparent' }} />
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,200px),1fr))', gap: 10 }}>
              {categories.map(c => {
                const est = estimateCategoryFare(c, simKm, simMin, simWait, simSurge, simNight);
                return (
                  <div
                    key={'sim-' + c.code}
                    style={{
                      background: 'rgba(255,255,255,0.96)',
                      color: '#132222',
                      borderRadius: 18,
                      padding: '12px 14px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 11,
                      borderTop: `3px solid ${accentFor(c.code)}`,
                    }}
                  >
                    <VehicleThumb code={c.code} imageUrl={c.imageUrl} size="sm" />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: 12.5, color: '#0B3F36', display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                        <span>{c.name}</span>
                        {!c.enabled && <span style={{ color: '#991B1B', fontSize: 10.5 }}>(Hidden)</span>}
                      </div>
                      <div style={{ fontWeight: 800, fontSize: 18, color: '#082425', lineHeight: 1.15 }}>{money(est.total)}</div>
                      <div style={{ fontSize: 11, color: '#566B6B' }}>
                        {est.custom
                          ? `1st ${c.firstKmIncluded}km ${money(c.firstKmMinor)} + ${money(c.extraKmMinor)}/km`
                          : `Route × ${c.multiplier}%`}
                        {est.waitingMinor > 0 ? ` · +${money(est.waitingMinor)} wait` : ''}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Add New Category Studio (Collapsible) */}
          {creating && (
            <form
              key={'new-' + preset.code}
              className="receipt"
              style={{
                background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)',
                border: '1.5px solid #E8A838',
                borderRadius: 20,
                padding: 18,
                display: 'grid',
                gap: 12,
                color: '#132222',
              }}
              onSubmit={e => void save(e, true)}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <strong style={{ fontSize: 16, color: '#0B3F36' }}>+ Add New Vehicle Category</strong>
                  <div style={{ fontSize: 12.5, color: '#566B6B' }}>Pick a Sri Lanka preset or define custom tiered rates</div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {PRESETS.map(p => (
                    <button key={p.code} type="button" className={preset.code === p.code ? 'primary' : 'secondary'} style={{ padding: '5px 11px', minHeight: 34, fontSize: 12 }} onClick={() => setPreset(p)}>
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,180px),1fr))', gap: 10 }}>
                <label>Category Code<input name="code" defaultValue={preset.code} required pattern="[a-z][a-z0-9-]{1,23}" /></label>
                <label>Display Name<input name="name" defaultValue={preset.name} required minLength={2} maxLength={50} /></label>
                <label>Seats<input name="seats" type="number" min={1} max={12} defaultValue={preset.seats} required /></label>
                <label>First km Included<input name="firstKmIncluded" type="number" min={0} max={50} step="0.5" defaultValue={preset.firstKmIncluded} /></label>
                <label>First km Price (LKR)<input name="firstKmLkr" type="number" min={0} max={100000} step="5" defaultValue={preset.firstKmLkr} /></label>
                <label>Extra km Rate (LKR/km)<input name="extraKmLkr" type="number" min={0} max={50000} step="5" defaultValue={preset.extraKmLkr} /></label>
                <label>Per-Min / Wait Rate (LKR/min)<input name="perMinLkr" type="number" min={0} max={5000} step="1" defaultValue={preset.perMinLkr} /></label>
                <label>Minimum Fare (LKR)<input name="minFareLkr" type="number" min={0} max={100000} step="10" defaultValue={preset.minFareLkr} /></label>
                <label>Fallback Multiplier (%)<input name="multiplier" type="number" min={50} max={400} defaultValue={preset.multiplier} required /></label>
                <label>Promo Badge (optional)<input name="promoBadge" defaultValue={preset.promoBadge} maxLength={32} /></label>
              </div>
              <label>Vehicle Image URL (optional HTTPS — leave blank for built-in vector art)<input name="imageUrl" placeholder="https://..." /></label>
              <input type="hidden" name="sortOrder" value={preset.sortOrder} />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <input name="enabled" type="checkbox" defaultChecked /> Enable immediately for riders
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="secondary" onClick={() => setCreating(false)}>Cancel</button>
                  <button className="primary" disabled={busy}>Create Category</button>
                </div>
              </div>
            </form>
          )}

          {/* Side-by-Side Visual Category Cards + Focused Edit Panel */}
          <div style={{ display: 'grid', gridTemplateColumns: editingCategory ? 'repeat(auto-fit,minmax(min(100%,340px),1fr))' : '1fr', gap: 16, alignItems: 'start' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,290px),1fr))', gap: 14 }}>
              {categories.map(c => {
                const isSelected = editingCode === c.code;
                const custom = c.firstKmMinor > 0 || c.extraKmMinor > 0;
                return (
                  <article
                    key={c.code}
                    style={{
                      background: isSelected ? '#FFFFFF' : 'linear-gradient(180deg,#FCFBF8,#F6F1E7)',
                      border: isSelected ? `2px solid ${accentFor(c.code)}` : '1px solid rgba(15,61,62,0.1)',
                      borderTop: `4px solid ${accentFor(c.code)}`,
                      borderRadius: 20,
                      padding: 16,
                      display: 'grid',
                      gap: 12,
                      boxShadow: isSelected ? '0 12px 26px rgba(11,63,54,0.11)' : 'none',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                        <VehicleThumb code={c.code} imageUrl={c.imageUrl} />
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ fontSize: 15.5, color: '#0B3F36', display: 'block' }}>{c.name}</strong>
                          <div style={{ fontSize: 12, color: '#566B6B', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>
                            <code>{c.code}</code>
                            <span>{c.seats} seats</span>
                            {c.promoBadge && (
                              <span style={{ background: '#FEF3C7', color: '#92400E', padding: '1px 8px', borderRadius: 99, fontSize: 11, fontWeight: 700 }}>
                                {c.promoBadge}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <ToggleSwitch
                        checked={c.enabled}
                        disabled={busy}
                        label={`Toggle ${c.name} availability`}
                        onChange={() => quickToggle(c)}
                      />
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 8 }}>
                      <div style={{ background: '#FFFFFF', border: '1px solid rgba(15,61,62,0.08)', borderRadius: 12, padding: '8px 10px' }}>
                        <div style={{ fontSize: 10.5, color: '#566B6B', fontWeight: 700 }}>First {c.firstKmIncluded} km</div>
                        <div style={{ fontSize: 15, fontWeight: 800, color: '#0B3F36' }}>{custom ? money(c.firstKmMinor) : `×${c.multiplier}%`}</div>
                      </div>
                      <div style={{ background: '#FFFFFF', border: '1px solid rgba(15,61,62,0.08)', borderRadius: 12, padding: '8px 10px' }}>
                        <div style={{ fontSize: 10.5, color: '#566B6B', fontWeight: 700 }}>Extra km</div>
                        <div style={{ fontSize: 15, fontWeight: 800, color: '#0B3F36' }}>{custom ? `${money(c.extraKmMinor)}/km` : 'Route rate'}</div>
                      </div>
                      <div style={{ background: '#FFFFFF', border: '1px solid rgba(15,61,62,0.08)', borderRadius: 12, padding: '8px 10px' }}>
                        <div style={{ fontSize: 10.5, color: '#566B6B', fontWeight: 700 }}>Per Min / Wait</div>
                        <div style={{ fontSize: 14, fontWeight: 700, color: '#145C4F' }}>{money(c.perMinMinor)}/min</div>
                      </div>
                      <div style={{ background: '#FFFFFF', border: '1px solid rgba(15,61,62,0.08)', borderRadius: 12, padding: '8px 10px' }}>
                        <div style={{ fontSize: 10.5, color: '#566B6B', fontWeight: 700 }}>Min Fare</div>
                        <div style={{ fontSize: 14, fontWeight: 700, color: '#B45309' }}>{c.minFareMinor > 0 ? money(c.minFareMinor) : 'None'}</div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span style={{ padding: '3px 10px', borderRadius: 99, fontSize: 11.5, fontWeight: 700, background: c.enabled ? '#D1FAE5' : '#FEE2E2', color: c.enabled ? '#065F46' : '#991B1B' }}>
                        {c.enabled ? 'Live on Rider App' : 'Hidden'}
                      </span>
                      <button
                        type="button"
                        className={isSelected ? 'primary' : 'secondary'}
                        style={{ padding: '6px 14px', minHeight: 36, fontSize: 12.5 }}
                        onClick={() => {
                          setCreating(false);
                          setEditingCode(isSelected ? null : c.code);
                        }}
                      >
                        {isSelected ? 'Editing…' : 'Edit Pricing'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Side-by-Side Focused Category Editor */}
            {editingCategory && (
              <form
                key={editingCategory.code + JSON.stringify(editingCategory)}
                className="receipt"
                style={{
                  background: '#FFFFFF',
                  border: `1.5px solid ${accentFor(editingCategory.code)}`,
                  borderRadius: 22,
                  padding: 18,
                  display: 'grid',
                  gap: 12,
                  color: '#132222',
                  position: 'sticky',
                  top: 84,
                  boxShadow: '0 14px 34px rgba(11,63,54,0.1)',
                }}
                onSubmit={e => void save(e, false)}
              >
                <input type="hidden" name="code" value={editingCategory.code} />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <VehicleThumb code={editingCategory.code} imageUrl={editingCategory.imageUrl} size="sm" />
                    <div>
                      <strong style={{ fontSize: 16, color: '#0B3F36' }}>Edit {editingCategory.name}</strong>
                      <div style={{ fontSize: 12, color: '#566B6B' }}>Code: <code>{editingCategory.code}</code> · Set 1st &amp; extra km to 0 to use route %</div>
                    </div>
                  </div>
                  <button type="button" className="secondary" style={{ minHeight: 34, padding: '4px 10px' }} onClick={() => setEditingCode(null)}>✕</button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 10 }}>
                  <label>Display Name<input name="name" defaultValue={editingCategory.name} required minLength={2} maxLength={50} /></label>
                  <label>Seats<input name="seats" type="number" min={1} max={12} defaultValue={editingCategory.seats} required /></label>
                  <label>First km Included<input name="firstKmIncluded" type="number" min={0} max={50} step="0.5" defaultValue={editingCategory.firstKmIncluded ?? 1} /></label>
                  <label>First km Price (LKR)<input name="firstKmLkr" type="number" min={0} max={100000} step="5" defaultValue={(editingCategory.firstKmMinor ?? 0) / 100} /></label>
                  <label>Extra km Rate (LKR/km)<input name="extraKmLkr" type="number" min={0} max={50000} step="5" defaultValue={(editingCategory.extraKmMinor ?? 0) / 100} /></label>
                  <label>Per-Min / Wait (LKR/min)<input name="perMinLkr" type="number" min={0} max={5000} step="1" defaultValue={(editingCategory.perMinMinor ?? 0) / 100} /></label>
                  <label>Minimum Fare (LKR)<input name="minFareLkr" type="number" min={0} max={100000} step="10" defaultValue={(editingCategory.minFareMinor ?? 0) / 100} /></label>
                  <label>Fallback Multiplier (%)<input name="multiplier" type="number" min={50} max={400} defaultValue={editingCategory.multiplier} required /></label>
                  <label>Promo Badge<input name="promoBadge" placeholder="Popular / A/C Value" maxLength={32} defaultValue={editingCategory.promoBadge ?? ''} /></label>
                  <label>Sort Order<input name="sortOrder" type="number" min={0} max={999} defaultValue={editingCategory.sortOrder ?? 10} /></label>
                </div>
                <label>Vehicle Image URL (optional HTTPS)<input name="imageUrl" placeholder="https://..." defaultValue={editingCategory.imageUrl ?? ''} /></label>
                <div style={{ fontSize: 11.5, color: '#566B6B', background: '#FBF8F3', borderRadius: 10, padding: '8px 10px' }}>
                  Pickup waiting grace minutes &amp; cancellation fees are managed under <strong>Zones, Surge &amp; Rules → Waiting and cancellation</strong>.
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <input name="enabled" type="checkbox" defaultChecked={editingCategory.enabled} /> Available to riders
                  </label>
                  <button disabled={busy} className="primary">Save {editingCategory.name}</button>
                </div>
              </form>
            )}
          </div>

          {/* Collapsible Driver Category Assignments */}
          <div style={{ borderTop: '1px solid rgba(15,61,62,0.1)', paddingTop: 14, display: 'grid', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <h3 style={{ margin: 0, color: '#0B3F36', fontSize: 15.5 }}>Driver Category Assignments ({data?.drivers.length ?? 0})</h3>
                <small style={{ color: '#566B6B' }}>Reassign approved idle drivers across vehicle tiers</small>
              </div>
              <button type="button" className="secondary" onClick={() => setShowDrivers(v => !v)}>
                {showDrivers ? 'Hide Driver Assignments' : 'Manage Driver Assignments'}
              </button>
            </div>
            {showDrivers && (
              <>
                <input
                  type="search"
                  placeholder="Filter drivers by name, vehicle or plate…"
                  value={driverQuery}
                  onChange={e => setDriverQuery(e.target.value)}
                  style={{ maxWidth: 340, borderRadius: 12 }}
                />
                {!filteredDrivers.length ? (
                  <p className="empty">No matching drivers.</p>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,280px),1fr))', gap: 12 }}>
                    {filteredDrivers.map(d => (
                      <form
                        className="receipt"
                        style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 16, padding: 14, display: 'grid', gap: 8, color: '#132222' }}
                        key={d.driverId + d.categoryCode}
                        onSubmit={e => {
                          e.preventDefault();
                          void load({ action: 'assign', driverId: d.driverId, code: new FormData(e.currentTarget).get('category') }, `Assigned ${d.name} to selected vehicle category.`);
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <strong style={{ color: '#0B3F36' }}>{d.name}</strong>
                          <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 99, background: d.status === 'approved' ? '#D1FAE5' : '#FEF3C7', color: d.status === 'approved' ? '#065F46' : '#92400E' }}>
                            {d.status}
                          </span>
                        </div>
                        <div style={{ fontSize: 12.5, color: '#566B6B' }}>{d.vehicle} · <code>{d.plate}</code></div>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <select name="category" defaultValue={d.categoryCode} disabled={d.status !== 'approved'} style={{ flex: 1 }}>
                            {categories.map(c => (
                              <option key={c.code} value={c.code}>{c.name}</option>
                            ))}
                          </select>
                          <button className="secondary" disabled={busy || d.status !== 'approved'}>Assign</button>
                        </div>
                      </form>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
