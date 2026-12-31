import { useEffect, useState, type FormEvent } from 'react';
import { EnterpriseOps } from './EnterpriseOps';

type PlatformConfig = {
  dailyQuestTargetRides: number;
  dailyQuestBonusLkr: number;
  docExpiryWarningDays: number;
  tipPresetsLkr: number[];
  nearbyRadiusKm: number;
  paypalLkrPerUsdOverride: number;
  rideCallsEnabled?:boolean;
  voiceConfigured?:boolean;
  supportPhone: string;
  supportEmail: string;
  emergencyPoliceNumber?: string;
  emergencyAmbulanceNumber?: string;
  offerExpirySeconds?: number;
  searchTimeoutMinutes?: number;
  offerBreakEnabled?: boolean;
  offerBreakThreshold?: number;
  offerBreakMinutes?: number;
  driverCommissionLimitLkr?: number;
  announcementBanner: string;
};

type RidePackage = {
  categoryCode: string;
  id: string;
  code: string;
  name: string;
  kind: 'hourly' | 'outstation' | 'airport';
  hours: number;
  includedKm: number;
  extraKmMinor: number;
  baseFareMinor: number;
  description: string;
  enabled: boolean;
};

const money = (minor: number) =>
  new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 0 }).format(minor / 100);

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
      if (body) setStatus('Saved! Rider & Driver apps pick up these settings immediately.');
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
      paypalLkrPerUsdOverride: Number(f.get('paypalLkrPerUsdOverride') || 0),
      rideCallsEnabled:f.has('rideCallsEnabled'),
      supportPhone: String(f.get('supportPhone') || '').trim(),
      supportEmail: String(f.get('supportEmail') || '').trim(),
      emergencyPoliceNumber: String(f.get('emergencyPoliceNumber') || '119').trim(),
      emergencyAmbulanceNumber: String(f.get('emergencyAmbulanceNumber') || '1990').trim(),
      offerExpirySeconds: Number(f.get('offerExpirySeconds') || 45),
      searchTimeoutMinutes: Number(f.get('searchTimeoutMinutes') || 5),
      offerBreakEnabled: f.has('offerBreakEnabled'),
      offerBreakThreshold: Number(f.get('offerBreakThreshold')),
      offerBreakMinutes: Number(f.get('offerBreakMinutes')),
      driverCommissionLimitLkr: Math.max(0, Number(f.get('driverCommissionLimitLkr') ?? 1500)),
      announcementBanner: String(f.get('announcementBanner') || '').trim(),
    });
  }

  return (
    <section className="surface matching" style={{ display: 'grid', gap: 18 }}>
      <div className="panel-head" style={{ alignItems: 'center' }}>
        <div>
          <h2 style={{ margin: '0 0 4px', color: '#0F3D3E' }}>Platform Settings &amp; Packages</h2>
          <small className="queue-subtotal">
            Manage trip settings, private calls, support contacts and ride packages.
          </small>
        </div>
        <button type="button" className="secondary" disabled={busy} onClick={() => void load()}>
          {busy ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && <p role="alert" className="error" style={{ margin: 0 }}>{error}</p>}
      {status && <p role="status" style={{ margin: 0, padding: '10px 14px', borderRadius: 10, background: '#E4F3EB', color: '#0F3D3E', fontWeight: 700 }}>{status}</p>}

      {!cfg && !error ? (
        <div className="dashboard-loading" role="status"><span aria-hidden="true" /><p>Loading platform settings…</p></div>
      ) : cfg ? (
        <form key={JSON.stringify(cfg)} onSubmit={save} style={{ display: 'grid', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,300px),1fr))', gap: 16 }}>
            {/* Card 1: Driver Incentives & Commission Lock */}
            <div className="receipt" style={{ borderTop: '4px solid #0F3D3E', display: 'grid', gap: 10, alignContent: 'start' }}>
              <strong style={{ fontSize: 15, color: '#0F3D3E' }}>Driver Quests &amp; Commission Rules</strong>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,125px),1fr))', gap: 8 }}>
                <label>Daily Quest Target (rides)<input name="dailyQuestTargetRides" type="number" min="1" max="50" defaultValue={cfg.dailyQuestTargetRides} required /></label>
                <label>Daily Quest Bonus (LKR)<input name="dailyQuestBonusLkr" type="number" min="0" max="50000" defaultValue={cfg.dailyQuestBonusLkr} required /></label>
                <label>Unpaid Limit — Hide Rides (LKR)<input name="driverCommissionLimitLkr" type="number" min="0" max="500000" defaultValue={cfg.driverCommissionLimitLkr ?? 1500} required /></label>
                <label>Doc Expiry Warning (days)<input name="docExpiryWarningDays" type="number" min="1" max="180" defaultValue={cfg.docExpiryWarningDays} required /></label>
              </div>
              <small style={{ color: '#526666' }}>Drivers owing ≥ unpaid limit have rides hidden until settled (0 disables lock).</small>
              <label style={{display:'flex',alignItems:'center',gap:8}}>
                <input style={{width:18,height:18,minHeight:18}} type="checkbox" name="offerBreakEnabled" defaultChecked={cfg.offerBreakEnabled??false}/>
                Pause new offers after repeated declines
              </label>
              <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(120px,1fr))',gap:8}}>
                <label>Declines in 15 min<input type="number" min="2" max="20" name="offerBreakThreshold" defaultValue={cfg.offerBreakThreshold??3} required/></label>
                <label>Pause (minutes)<input type="number" min="1" max="60" name="offerBreakMinutes" defaultValue={cfg.offerBreakMinutes??5} required/></label>
              </div>
              <small>Accepting a ride resets the count. Missed offers and cancellations don’t count. Turn off and save to clear all pauses.</small>
            </div>

            {/* Card 2: Dispatch, Maps & Payments */}
            <div className="receipt" style={{ borderTop: '4px solid #E8A838', display: 'grid', gap: 10, alignContent: 'start' }}>
              <strong style={{ fontSize: 15, color: '#0F3D3E' }}>Dispatch, Maps &amp; Pricing Controls</strong>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,125px),1fr))', gap: 8 }}>
                <label>Nearby Radar Radius (km)<input name="nearbyRadiusKm" type="number" min="1" max="50" defaultValue={cfg.nearbyRadiusKm} required /></label>
                <label>Offer Countdown (sec)<input name="offerExpirySeconds" type="number" min="15" max="180" defaultValue={cfg.offerExpirySeconds ?? 45} required /></label>
                <label>Search Timeout (min)<input name="searchTimeoutMinutes" type="number" min="1" max="30" defaultValue={cfg.searchTimeoutMinutes ?? 5} required /></label>
                <label>FX Override LKR/USD (0=auto)<input name="paypalLkrPerUsdOverride" type="number" min="0" max="1000" step="0.1" defaultValue={cfg.paypalLkrPerUsdOverride} /></label>
              </div>
              <label>Rider Tip Presets (LKR, comma-separated)<input name="tipPresetsLkr" defaultValue={(cfg.tipPresetsLkr ?? [100, 200, 500]).join(', ')} required /></label>
              <small>Google Maps only. Road fares pause when the routing allowance runs out.</small>
            </div>

            {/* Card 3: Support, SOS & Live Banner */}
            <div className="receipt" style={{ borderTop: '4px solid #0F766E', display: 'grid', gap: 10, alignContent: 'start' }}>
              <strong style={{ fontSize: 15, color: '#0F3D3E' }}>Support, Emergency &amp; Live Banner</strong>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,125px),1fr))', gap: 8 }}>
                <label>Support Phone<input name="supportPhone" defaultValue={cfg.supportPhone} maxLength={40} /></label>
                <label>Support Email<input name="supportEmail" type="email" defaultValue={cfg.supportEmail} maxLength={100} /></label>
                <label>Police Hotline<input name="emergencyPoliceNumber" defaultValue={cfg.emergencyPoliceNumber ?? '119'} maxLength={20} required /></label>
                <label>Ambulance Hotline<input name="emergencyAmbulanceNumber" defaultValue={cfg.emergencyAmbulanceNumber ?? '1990'} maxLength={20} required /></label>
              </div>
              <label style={{display:'flex',alignItems:'center',gap:10}}>
                <input style={{width:18,height:18,minHeight:18}} type="checkbox" name="rideCallsEnabled"
                  disabled={!cfg.voiceConfigured&&!cfg.rideCallsEnabled} defaultChecked={!!cfg.rideCallsEnabled}/>
                Private ride calls
              </label>
              <small>{cfg.voiceConfigured
                ? 'Voice credentials configured. Verify carrier routing before enabling. Calls may incur charges.'
                : 'Voice service unconfigured. Riders and drivers can use support or trip chat.'}</small>
              <small>Only verified Sri Lankan mobile numbers can connect. Use +94 for the support line. Clear it to offer chat only when private calls are unavailable.</small>
              <label>Live Announcement Banner (optional)
                <input name="announcementBanner" placeholder="e.g. Avurudu festival demand active in Kandy" defaultValue={cfg.announcementBanner} maxLength={240} />
              </label>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button disabled={busy} className="primary" style={{ padding: '10px 22px', fontSize: 14 }}>
              {busy ? 'Saving…' : 'Save All Platform Settings'}
            </button>
          </div>
        </form>
      ) : null}

      <PackagesManager request={request} />
      <EnterpriseOps request={request} />
    </section>
  );
}

function PackagesManager({ request }: { request: <T>(path: string, body?: object) => Promise<T> }) {
  const [items, setItems] = useState<RidePackage[]>([]);
  const [editing,setEditing]=useState<RidePackage>();
  const [classes,setClasses]=useState<{code:string;name:string;enabled:boolean}[]>([]);
  const [failure,setFailure]=useState('');
  useEffect(()=>{
    void request<{categories:typeof classes}>('admin/categories').then(data=>setClasses(data.categories))
      .catch(()=>setFailure('Could not load vehicle categories. Reopen settings to retry.'));
  },[]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  async function load(body?: object, notice?: string) {
    setBusy(true);
    setMsg('');
    setFailure('');
    try {
      const next = await request<RidePackage[]>('admin/packages', body);
      setItems(next);
      if (notice) setMsg(notice);
      return true;
    } catch {
      setFailure('Could not update packages. Check the details and try again.');
      return false;
    } finally { setBusy(false); }
  }

  useEffect(() => { void load(); }, []);

  return (
    <div style={{ marginTop: 8, paddingTop: 18, borderTop: '1px solid #E5DFD3', display: 'grid', gap: 14 }}>
      <div>
        <h3 style={{ margin: '0 0 4px', color: '#0F3D3E' }}>Hourly, Outstation &amp; Airport Packages</h3>
        <small className="queue-subtotal">Fixed-duration packages displayed directly in the Rider booking strip.</small>
      </div>
      {failure&&<p role="alert">{failure}</p>}
      {msg && <p role="status" style={{ margin: 0, padding: '8px 12px', borderRadius: 10, background: '#E4F3EB', color: '#0F3D3E', fontWeight: 700 }}>{msg}</p>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,280px),1fr))', gap: 12 }}>
        {items.map(p => (
          <div key={p.id} className="receipt" style={{ borderTop: `4px solid ${p.enabled ? '#0F766E' : '#9CA3AF'}`, display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div>
                <strong style={{ color: '#0F3D3E' }}>{p.name}</strong>
                <div style={{ fontSize: 12, color: '#526666' }}>{classes.find(c=>c.code===p.categoryCode)?.name??p.categoryCode} · {p.kind}</div>
              </div>
              <span style={{ padding: '2px 9px', borderRadius: 99, fontSize: 11, fontWeight: 700, background: p.enabled ? '#D1FAE5' : '#F3F4F6', color: p.enabled ? '#065F46' : '#374151' }}>
                {p.enabled ? 'Active' : 'Paused'}
              </span>
            </div>
            <div style={{ fontSize: 16, fontWeight: 800, color: '#0A2B2C' }}>
              {money(p.baseFareMinor)} <span style={{ fontSize: 12, fontWeight: 600, color: '#526666' }}>· {p.hours}h / {p.includedKm} km (+{money(p.extraKmMinor)}/km)</span>
            </div>
            {!!p.description && <p style={{ margin: 0, fontSize: 12.5, color: '#526666' }}>{p.description}</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="secondary" disabled={busy} onClick={()=>{
                setEditing(p);
                requestAnimationFrame(()=>document.getElementById('package-form')?.scrollIntoView({block:'center'}));
              }}>Edit</button>
              <button type="button" className="secondary" disabled={busy||!!editing} onClick={() => void load({ id: p.id, enabled: !p.enabled }, `${p.name} ${p.enabled ? 'paused' : 'activated'}.`)}>
                {p.enabled ? 'Pause Package' : 'Activate Package'}
              </button>
            </div>
          </div>
        ))}
      </div>

      <form id="package-form" key={editing?.id??"new"} className="receipt" style={{ borderTop: '4px solid #E8A838', display: 'grid', gap: 10 }} onSubmit={e => {
        e.preventDefault();
        const formEl = e.currentTarget;
        const f = new FormData(formEl);
        const name = String(f.get('name') || '').trim();
        const code=String(f.get('code')||'').trim().toUpperCase();
        if(!editing&&items.some(p=>p.code===code)){
          setFailure('This code is already in use. Edit the existing package or choose a new code.');
          return;
        }
        void load({
          code,
          name,
          kind: String(f.get('kind') || 'hourly') as RidePackage['kind'],
          hours: Number(f.get('hours') || 4),
          includedKm: Number(f.get('includedKm') || 40),
          extraKmMinor: Math.round(Number(f.get('extraKmLkr') || 150) * 100),
          baseFareMinor: Math.round(Number(f.get('baseFareLkr') || 4500) * 100),
          description: String(f.get('description') || '').trim(),
          categoryCode:String(f.get('categoryCode')),
          enabled: editing?.enabled??true,
        }, `${editing?'Updated':'Added'} package "${name}".`).then(ok=>{if(ok){formEl.reset();setEditing(undefined);}});
      }}>
        <strong style={{ fontSize: 15, color: '#0F3D3E' }}>{editing?'Edit package':'Add new package'}</strong>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 8 }}>
          <label>Code<input name="code" defaultValue={editing?.code} readOnly={!!editing} minLength={2} placeholder="AIRPORT_RT" required maxLength={32} /></label>
          <label>Package Name<input name="name" minLength={3} defaultValue={editing?.name} placeholder="Airport Return" required maxLength={80} /></label>
          <label>Vehicle<select required key={classes.length} name="categoryCode" defaultValue={editing?.categoryCode??'standard'}>
            {classes.filter(c=>c.enabled||c.code===editing?.categoryCode).map(c=><option key={c.code} value={c.code}>{c.name}{c.enabled?'':' (paused)'}</option>)}
          </select></label>
          <label>Type<select name="kind" defaultValue={editing?.kind}><option value="hourly">Hourly</option><option value="outstation">Outstation</option><option value="airport">Airport</option></select></label>
          <label>Hours<input name="hours" type="number" min="1" max="72" defaultValue={editing?.hours??4} required /></label>
          <label>Included km<input name="includedKm" type="number" min="5" max="1000" defaultValue={editing?.includedKm??40} required /></label>
          <label>Base Fare (LKR)<input name="baseFareLkr" type="number" min="100" max="500000" defaultValue={editing?editing.baseFareMinor/100:4500} required /></label>
          <label>Extra km (LKR)<input name="extraKmLkr" type="number" min="0" max="5000" defaultValue={editing?editing.extraKmMinor/100:150} required /></label>
          <label>Description<input name="description" defaultValue={editing?.description} placeholder="Short rider summary" maxLength={240} /></label>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          {editing&&<button type="button" disabled={busy} className="secondary" onClick={()=>setEditing(undefined)}>Cancel</button>}
          <button disabled={busy||!classes.length} className="primary">{editing?'Save changes':'Add package'}</button>
        </div>
      </form>
    </div>
  );
}
