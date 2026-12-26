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
    </details>
  );
}
