import { useEffect, useState, type FormEvent } from 'react';

type PerfRow = {
  driverId: string;
  name: string;
  plate: string | null;
  categoryCode: string | null;
  offersTotal: number;
  offersAccepted: number;
  offersDeclined: number;
  tripsCompleted: number;
  tripsCancelled: number;
  avgRating: number | null;
  ratingCount: number;
  acceptanceRate: number;
  completionRate: number;
  tier: 'Platinum' | 'Gold' | 'Silver' | 'Needs Attention';
};

type SurgeRule = {
  id: string;
  name: string;
  routeId: string | null;
  daysOfWeek: number[];
  startMinute: number;
  endMinute: number;
  surgePercent: number;
  enabled: boolean;
};

type CorporateRow = {
  id: string;
  code: string;
  name: string;
  contactName: string;
  contactEmail: string;
  creditLimitMinor: number;
  usedMinor: number;
  enabled: boolean;
};

const money = (minor: number) =>
  new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 0 }).format(minor / 100);

const fmtMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const parseTime = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return Math.max(0, Math.min(1439, (h || 0) * 60 + (m || 0)));
};
const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const tierStyle: Record<PerfRow['tier'], { bg: string; color: string }> = {
  Platinum: { bg: '#E0F2FE', color: '#075985' },
  Gold: { bg: '#FEF3C7', color: '#92400E' },
  Silver: { bg: '#F3F4F6', color: '#374151' },
  'Needs Attention': { bg: '#FEE2E2', color: '#991B1B' },
};

export function EnterpriseOps({ request }: { request: <T>(path: string, body?: object) => Promise<T> }) {
  const [tab, setTab] = useState<'performance' | 'surge' | 'corporate'>('performance');
  const [perf, setPerf] = useState<PerfRow[]>();
  const [rules, setRules] = useState<SurgeRule[]>();
  const [corps, setCorps] = useState<CorporateRow[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function loadAll() {
    setBusy(true);
    setError('');
    try {
      const [p, s, c] = await Promise.all([
        request<PerfRow[]>('admin/enterprise/performance'),
        request<SurgeRule[]>('admin/enterprise/surge-rules'),
        request<CorporateRow[]>('admin/enterprise/corporate'),
      ]);
      setPerf(p);
      setRules(s);
      setCorps(c);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load enterprise operations.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void loadAll(); }, []);

  async function toggleRule(r: SurgeRule) {
    setBusy(true); setError(''); setNotice('');
    try {
      setRules(await request<SurgeRule[]>('admin/enterprise/surge-rules', { id: r.id, enabled: !r.enabled }));
      setNotice(`${r.name} ${!r.enabled ? 'enabled' : 'paused'}.`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not update surge rule.'); }
    finally { setBusy(false); }
  }

  async function addRule(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const f = new FormData(formEl);
    setBusy(true); setError(''); setNotice('');
    try {
      const name = String(f.get('name') || '').trim();
      setRules(await request<SurgeRule[]>('admin/enterprise/surge-rules', {
        name,
        daysOfWeek: f.get('days') === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : f.get('days') === 'weekend' ? [0, 6] : [1, 2, 3, 4, 5],
        startMinute: parseTime(String(f.get('start') || '07:30')),
        endMinute: parseTime(String(f.get('end') || '09:30')),
        surgePercent: Number(f.get('surge') || 120),
        enabled: true,
      }));
      setNotice(`Added peak surge rule "${name}".`);
      formEl.reset();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save surge rule.'); }
    finally { setBusy(false); }
  }

  async function addCorporate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const f = new FormData(formEl);
    setBusy(true); setError(''); setNotice('');
    try {
      const name = String(f.get('name') || '').trim();
      setCorps(await request<CorporateRow[]>('admin/enterprise/corporate', {
        code: String(f.get('code') || '').trim().toUpperCase(),
        name,
        contactName: String(f.get('contactName') || '').trim(),
        contactEmail: String(f.get('contactEmail') || '').trim(),
        creditLimitMinor: Math.round(Number(f.get('creditLkr') || 50000) * 100),
        enabled: true,
      }));
      setNotice(`Saved corporate partner "${name}".`);
      formEl.reset();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save corporate account.'); }
    finally { setBusy(false); }
  }

  async function toggleCorp(c: CorporateRow) {
    setBusy(true); setError(''); setNotice('');
    try {
      setCorps(await request<CorporateRow[]>('admin/enterprise/corporate', { id: c.id, enabled: !c.enabled }));
      setNotice(`${c.name} ${!c.enabled ? 'activated' : 'paused'}.`);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not update corporate account.'); }
    finally { setBusy(false); }
  }

  return (
    <div style={{ marginTop: 18, paddingTop: 18, borderTop: '1px solid #E5DFD3', display: 'grid', gap: 14 }}>
      <div className="panel-head">
        <div>
          <h3 style={{ margin: '0 0 4px', color: '#0F3D3E' }}>PickMe Enterprise Operations</h3>
          <small className="queue-subtotal">Driver 30-day Acceptance &amp; Tier Leaderboard, Time-of-Day Auto-Surge Rules, and Corporate / Hotel Accounts</small>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {([
            ['performance', `Driver Tiers (${perf?.length ?? 0})`],
            ['surge', `Peak Auto-Surge (${rules?.filter(r => r.enabled).length ?? 0} active)`],
            ['corporate', `Corporate / Hotels (${corps?.length ?? 0})`],
          ] as const).map(([id, label]) => (
            <button key={id} type="button" className={tab === id ? 'primary' : 'secondary'} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
      </div>

      {error && <p role="alert" className="error" style={{ margin: 0 }}>{error}</p>}
      {notice && <p role="status" style={{ margin: 0, padding: '8px 12px', borderRadius: 10, background: '#E4F3EB', color: '#0F3D3E', fontWeight: 700 }}>{notice}</p>}

      {!perf && !error && <div className="dashboard-loading" role="status"><span aria-hidden="true" /><p>Loading enterprise metrics…</p></div>}

      {tab === 'performance' && perf && (
        <div style={{ display: 'grid', gap: 10 }}>
          {!perf.length && <p className="empty">No active driver accounts yet.</p>}
          {perf.map(d => {
            const st = tierStyle[d.tier];
            return (
              <div key={d.driverId} style={{ background: '#FBF8F3', border: '1px solid #E5DFD3', borderLeft: `4px solid ${st.color}`, borderRadius: 12, padding: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <div style={{ display: 'grid', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ color: '#0F3D3E', fontSize: 15 }}>{d.name}</strong>
                    {!!d.plate && <code>{d.plate}</code>}
                    <span style={{ background: st.bg, color: st.color, padding: '2px 9px', borderRadius: 99, fontSize: 11, fontWeight: 700 }}>{d.tier}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12.5, color: '#526666' }}>
                    <span>Acceptance: <strong style={{ color: d.acceptanceRate >= 80 ? '#065F46' : '#B91C1C' }}>{d.acceptanceRate}%</strong> ({d.offersAccepted}/{d.offersTotal})</span>
                    <span>Completion: <strong style={{ color: d.completionRate >= 85 ? '#065F46' : '#B91C1C' }}>{d.completionRate}%</strong> ({d.tripsCompleted} done)</span>
                    <span>Rating: <strong>{d.avgRating != null ? `★ ${d.avgRating} (${d.ratingCount})` : 'New'}</strong></span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {tab === 'surge' && rules && (
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(270px,1fr))', gap: 12 }}>
            {rules.map(r => (
              <div key={r.id} className="receipt" style={{ borderTop: `4px solid ${r.enabled ? '#E8A838' : '#9CA3AF'}`, display: 'grid', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong style={{ color: '#0F3D3E' }}>{r.name}</strong>
                  <span style={{ background: r.enabled ? '#FEF3C7' : '#F3F4F6', color: r.enabled ? '#92400E' : '#374151', padding: '2px 9px', borderRadius: 99, fontSize: 11.5, fontWeight: 800 }}>
                    {(r.surgePercent / 100).toFixed(2)}×
                  </span>
                </div>
                <div style={{ fontSize: 12.5, color: '#526666' }}>
                  {fmtMin(r.startMinute)} – {fmtMin(r.endMinute)} (SLST) · {r.daysOfWeek.map(d => dayNames[d]).join(', ')}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button type="button" className={r.enabled ? 'secondary' : 'primary'} disabled={busy} onClick={() => void toggleRule(r)}>
                    {r.enabled ? 'Pause Rule' : 'Enable Auto-Surge'}
                  </button>
                </div>
              </div>
            ))}
          </div>

          <form className="receipt" style={{ borderTop: '4px solid #0F3D3E', display: 'grid', gap: 10 }} onSubmit={e => void addRule(e)}>
            <strong style={{ color: '#0F3D3E' }}>+ Add Time-of-Day Peak Surge Rule (Asia/Colombo)</strong>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 8 }}>
              <label>Rule Name<input name="name" placeholder="Festival Peak" required maxLength={80} /></label>
              <label>Days<select name="days"><option value="weekdays">Mon–Fri</option><option value="daily">Every Day</option><option value="weekend">Sat–Sun</option></select></label>
              <label>Start Time<input name="start" type="time" defaultValue="17:00" required /></label>
              <label>End Time<input name="end" type="time" defaultValue="19:30" required /></label>
              <label>Surge % (100–250)<input name="surge" type="number" min="100" max="250" step="5" defaultValue="125" required /></label>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}><button className="primary" disabled={busy}>Create Surge Rule</button></div>
          </form>
        </div>
      )}

      {tab === 'corporate' && corps && (
        <div style={{ display: 'grid', gap: 14 }}>
          {corps.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 12 }}>
              {corps.map(c => (
                <div key={c.id} className="receipt" style={{ borderTop: `4px solid ${c.enabled ? '#0F766E' : '#9CA3AF'}`, display: 'grid', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div><strong style={{ color: '#0F3D3E' }}>{c.name}</strong> <code>{c.code}</code></div>
                    <span style={{ padding: '2px 9px', borderRadius: 99, fontSize: 11, fontWeight: 700, background: c.enabled ? '#D1FAE5' : '#F3F4F6', color: c.enabled ? '#065F46' : '#374151' }}>{c.enabled ? 'Active' : 'Paused'}</span>
                  </div>
                  <div style={{ fontSize: 12.5, color: '#526666' }}>{c.contactName} · {c.contactEmail}</div>
                  <div style={{ fontSize: 13 }}>Credit Limit: <strong>{money(c.creditLimitMinor)}</strong> · Used: <strong>{money(c.usedMinor)}</strong></div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button type="button" className="secondary" disabled={busy} onClick={() => void toggleCorp(c)}>{c.enabled ? 'Pause Account' : 'Activate'}</button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <form className="receipt" style={{ borderTop: '4px solid #E8A838', display: 'grid', gap: 10 }} onSubmit={e => void addCorporate(e)}>
            <strong style={{ color: '#0F3D3E' }}>+ Register Corporate / Hotel Business Partner (PickMe Business)</strong>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 8 }}>
              <label>Partner Code<input name="code" placeholder="ELLA_GRAND" required pattern="[A-Za-z0-9_-]{3,32}" /></label>
              <label>Company / Hotel Name<input name="name" placeholder="Ella Grand Resort" required maxLength={100} /></label>
              <label>Contact Person<input name="contactName" placeholder="Nimal Jayasinghe" required maxLength={80} /></label>
              <label>Billing Email<input name="contactEmail" type="email" placeholder="accounts@hotel.lk" required /></label>
              <label>Monthly Credit Limit (LKR)<input name="creditLkr" type="number" min="0" max="5000000" step="1000" defaultValue="100000" required /></label>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}><button className="primary" disabled={busy}>Add Corporate Partner</button></div>
          </form>
        </div>
      )}
    </div>
  );
}
