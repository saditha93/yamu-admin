import { useEffect, useState, type FormEvent } from 'react';

type PlatformConfig = {
  dailyQuestTargetRides: number;
  dailyQuestBonusLkr: number;
  docExpiryWarningDays: number;
  tipPresetsLkr: number[];
  nearbyRadiusKm: number;
  freeMapsFallbackEnabled: boolean;
  paypalLkrPerUsdOverride: number;
  supportPhone: string;
  supportEmail: string;
  emergencyPoliceNumber?: string;
  emergencyAmbulanceNumber?: string;
  offerExpirySeconds?: number;
  searchTimeoutMinutes?: number;
  driverCommissionLimitLkr?: number;
  announcementBanner: string;
};

export function PlatformSettings({ request }: { request: <T>(path: string, body?: object) => Promise<T> }) {
  const [cfg, setCfg] = useState<PlatformConfig>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  async function load(body?: object) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const next = await request<PlatformConfig>('admin/settings', body);
      setCfg(next);
      if (body) setStatus('Platform settings saved. Rider and Driver apps pick up changes immediately.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load platform settings.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(); }, []);

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const tips = String(f.get('tipPresetsLkr') || '100,200,500')
      .split(',')
      .map(s => Math.round(Number(s.trim())))
      .filter(n => Number.isFinite(n) && n >= 50 && n <= 10000);
    if (!tips.length) {
      setError('Enter 1–5 tip amounts in LKR separated by commas (e.g. 100, 200, 500).');
      return;
    }
    void load({
      dailyQuestTargetRides: Number(f.get('dailyQuestTargetRides')),
      dailyQuestBonusLkr: Number(f.get('dailyQuestBonusLkr')),
      docExpiryWarningDays: Number(f.get('docExpiryWarningDays')),
      tipPresetsLkr: tips.slice(0, 5),
      nearbyRadiusKm: Number(f.get('nearbyRadiusKm')),
      freeMapsFallbackEnabled: f.has('freeMapsFallbackEnabled'),
      paypalLkrPerUsdOverride: Number(f.get('paypalLkrPerUsdOverride') || 0),
      supportPhone: String(f.get('supportPhone') || '').trim(),
      supportEmail: String(f.get('supportEmail') || '').trim(),
      emergencyPoliceNumber: String(f.get('emergencyPoliceNumber') || '119').trim(),
      emergencyAmbulanceNumber: String(f.get('emergencyAmbulanceNumber') || '1990').trim(),
      offerExpirySeconds: Number(f.get('offerExpirySeconds') || 45),
      searchTimeoutMinutes: Number(f.get('searchTimeoutMinutes') || 5),
      driverCommissionLimitLkr: Math.max(0, Number(f.get('driverCommissionLimitLkr') ?? 1500)),
      announcementBanner: String(f.get('announcementBanner') || '').trim(),
    });
  }

  return (
    <details open className="surface matching">
      <summary>Dynamic platform settings (zero hardcoding)</summary>
      <p>Configure Driver quests, document warnings, Rider tip chips, map failover, FX override, and support contacts live without code deploys.</p>
      {error && <p role="alert" className="error">{error}</p>}
      {status && <p role="status">{status}</p>}
      {cfg && (
        <form key={JSON.stringify(cfg)} className="receipt" onSubmit={save}>
          <label>Driver daily quest target (rides)<input name="dailyQuestTargetRides" type="number" min="1" max="50" defaultValue={cfg.dailyQuestTargetRides} required /></label>
          <label>Driver daily quest bonus (LKR)<input name="dailyQuestBonusLkr" type="number" min="0" max="50000" defaultValue={cfg.dailyQuestBonusLkr} required /></label>
          <label>Document expiry warning (days)<input name="docExpiryWarningDays" type="number" min="1" max="180" defaultValue={cfg.docExpiryWarningDays} required /></label>
          <label>Rider tip presets (LKR, comma-separated)<input name="tipPresetsLkr" defaultValue={(cfg.tipPresetsLkr ?? [100, 200, 500]).join(', ')} required /></label>
          <label>Nearby driver radar radius (km)<input name="nearbyRadiusKm" type="number" min="1" max="50" defaultValue={cfg.nearbyRadiusKm} required /></label>
          <label>PayPal LKR/USD override (0 = auto live FX)<input name="paypalLkrPerUsdOverride" type="number" min="0" max="1000" step="0.1" defaultValue={cfg.paypalLkrPerUsdOverride} /></label>
          <label>Support phone<input name="supportPhone" defaultValue={cfg.supportPhone} maxLength={40} /></label>
          <label>Support email<input name="supportEmail" type="email" defaultValue={cfg.supportEmail} maxLength={100} /></label>
          <label>Emergency Police number<input name="emergencyPoliceNumber" defaultValue={cfg.emergencyPoliceNumber ?? '119'} maxLength={20} required /></label>
          <label>Emergency Ambulance number<input name="emergencyAmbulanceNumber" defaultValue={cfg.emergencyAmbulanceNumber ?? '1990'} maxLength={20} required /></label>
          <label>Driver offer expiry (seconds)<input name="offerExpirySeconds" type="number" min="15" max="180" defaultValue={cfg.offerExpirySeconds ?? 45} required /></label>
          <label>Ride search timeout (minutes)<input name="searchTimeoutMinutes" type="number" min="1" max="30" defaultValue={cfg.searchTimeoutMinutes ?? 5} required /></label>
          <label>Driver unpaid commission limit — hide rides above (LKR, 0 = disabled)<input name="driverCommissionLimitLkr" type="number" min="0" max="500000" defaultValue={cfg.driverCommissionLimitLkr ?? 1500} required /></label>
          <label>Live announcement banner (optional)<input name="announcementBanner" placeholder="e.g. Festival surge pricing active in Kandy" defaultValue={cfg.announcementBanner} maxLength={240} /></label>
          <label><input name="freeMapsFallbackEnabled" type="checkbox" defaultChecked={cfg.freeMapsFallbackEnabled} /> Enable automatic OpenMap (OSRM/Nominatim) fallback when Google quota runs out</label>
          <button disabled={busy} className="primary">Save platform settings</button>
        </form>
      )}
      <PackagesManager request={request} />
    </details>
  );
}

type RidePackage = { id: string; code: string; name: string; kind: 'hourly' | 'outstation' | 'airport'; hours: number; includedKm: number; extraKmMinor: number; baseFareMinor: number; description: string; enabled: boolean };

function PackagesManager({ request }: { request: <T>(path: string, body?: object) => Promise<T> }) {
  const [items, setItems] = useState<RidePackage[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  async function load(body?: object) {
    setBusy(true);
    try {
      const next = await request<RidePackage[]>('admin/packages', body);
      setItems(next);
      if (body) setMsg('Package saved.');
    } finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, []);
  return (
    <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
      <h3>Hourly &amp; Outstation Packages</h3>
      <p>Configure fixed-hour city packages and outstation return trips shown in the Rider app.</p>
      {msg && <p role="status">{msg}</p>}
      <div style={{ display: 'grid', gap: 8, marginBottom: 12 }}>
        {items.map(p => (
          <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: 10, borderRadius: 10, border: '1px solid var(--border)' }}>
            <div>
              <strong>{p.name}</strong> ({p.code} · {p.kind}) — LKR {(p.baseFareMinor / 100).toFixed(0)} · {p.hours}h / {p.includedKm}km
            </div>
            <button type="button" className="secondary" disabled={busy} onClick={() => void load({ id: p.id, enabled: !p.enabled })}>
              {p.enabled ? 'Disable' : 'Enable'}
            </button>
          </div>
        ))}
      </div>
      <form className="receipt" onSubmit={e => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        void load({
          code: String(f.get('code') || '').trim().toUpperCase(),
          name: String(f.get('name') || '').trim(),
          kind: String(f.get('kind') || 'hourly') as RidePackage['kind'],
          hours: Number(f.get('hours') || 4),
          includedKm: Number(f.get('includedKm') || 40),
          extraKmMinor: Math.round(Number(f.get('extraKmLkr') || 150) * 100),
          baseFareMinor: Math.round(Number(f.get('baseFareLkr') || 4500) * 100),
          description: String(f.get('description') || '').trim(),
          enabled: true,
        });
        e.currentTarget.reset();
      }}>
        <label>Code<input name="code" placeholder="AIRPORT_RT" required maxLength={32} /></label>
        <label>Name<input name="name" placeholder="Airport Return Package" required maxLength={80} /></label>
        <label>Type<select name="kind"><option value="hourly">Hourly</option><option value="outstation">Outstation</option><option value="airport">Airport</option></select></label>
        <label>Hours<input name="hours" type="number" min="1" max="72" defaultValue="4" required /></label>
        <label>Included km<input name="includedKm" type="number" min="5" max="1000" defaultValue="40" required /></label>
        <label>Base fare (LKR)<input name="baseFareLkr" type="number" min="100" max="500000" defaultValue="4500" required /></label>
        <label>Extra km rate (LKR)<input name="extraKmLkr" type="number" min="0" max="5000" defaultValue="150" required /></label>
        <label>Description<input name="description" placeholder="Optional package summary" maxLength={240} /></label>
        <button disabled={busy} className="secondary">Add / Update package</button>
      </form>
    </div>
  );
}
