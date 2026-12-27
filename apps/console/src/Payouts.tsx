import { useEffect, useState, type FormEvent } from 'react';

type DriverPayable = {
  driverId: string;
  driverName: string;
  plate: string;
  payoutCard?: string | null;
  onlineTrips: number;
  grossMinor: string;
  paidMinor: string;
  payableMinor: string;
};

type PayoutRecord = {
  id: string;
  driverId: string;
  driverName: string;
  amountMinor: number;
  reference: string;
  paidAt: string;
  actorName: string;
};

type PayoutData = {
  drivers: DriverPayable[];
  history: PayoutRecord[];
};

const money = (minor: number) =>
  new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 2 }).format(minor / 100);

export function Payouts({ request }: { request: <T>(path: string, body?: object) => Promise<T> }) {
  const [data, setData] = useState<PayoutData>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [payingId, setPayingId] = useState('');
  const [filter, setFilter] = useState<'all' | 'payable' | 'settled'>('all');
  const [query, setQuery] = useState('');

  async function load() {
    setBusy(true);
    setError('');
    try {
      setData(await request<PayoutData>('admin/payouts'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load driver payouts.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function submitPayout(e: FormEvent<HTMLFormElement>, driverId: string, driverName: string) {
    e.preventDefault();
    const form = e.currentTarget;
    const values = new FormData(form);
    const amountMinor = Math.round(Number(values.get('amount')) * 100);
    const reference = String(values.get('reference') || '').trim();
    if (!amountMinor || amountMinor < 100 || reference.length < 2) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await request('admin/payouts', { driverId, amountMinor, reference });
      setPayingId('');
      setStatus(`Payout recorded for ${driverName} (${money(amountMinor)} · ${reference}).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record payout.');
      setBusy(false);
    }
  }

  function exportBankBatchCsv() {
    if (!data) return;
    const due = data.drivers.filter(d => Number(d.payableMinor) > 0);
    const rows = [
      ['Driver Name', 'Vehicle Plate', 'Payout Card / Account', 'Online Rides', 'Gross LKR', 'Already Paid LKR', 'Payable Now LKR', 'Currency'],
      ...due.map(d => [
        d.driverName,
        d.plate || '',
        d.payoutCard || 'Not registered',
        String(d.onlineTrips),
        (Number(d.grossMinor) / 100).toFixed(2),
        (Number(d.paidMinor) / 100).toFixed(2),
        (Number(d.payableMinor) / 100).toFixed(2),
        'LKR',
      ]),
    ];
    const csv = rows.map(r => r.map(v => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `yamu-slips-cefts-payouts-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const allDrivers = data?.drivers ?? [];
  const totalGross = allDrivers.reduce((sum, d) => sum + Number(d.grossMinor), 0);
  const totalPayable = allDrivers.reduce((sum, d) => sum + Number(d.payableMinor), 0);
  const totalPaid = allDrivers.reduce((sum, d) => sum + Number(d.paidMinor), 0);
  const payableCount = allDrivers.filter(d => Number(d.payableMinor) > 0).length;

  const needle = query.trim().toLowerCase();
  const visible = allDrivers.filter(d => {
    const payable = Number(d.payableMinor);
    if (filter === 'payable' && payable <= 0) return false;
    if (filter === 'settled' && payable > 0) return false;
    if (needle && !d.driverName.toLowerCase().includes(needle) && !(d.plate || '').toLowerCase().includes(needle)) return false;
    return true;
  });

  const defaultRef = `YAMU-CEFTS-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}`;

  return (
    <section className="surface matching" aria-label="Driver online-ride payouts" style={{ display: 'grid', gap: 16 }}>
      <div className="panel-head" style={{ alignItems: 'center' }}>
        <div>
          <h2 style={{ margin: '0 0 4px', color: '#0F3D3E' }}>Driver Online-Ride Payout Runs</h2>
          <small className="queue-subtotal">
            Disburse Card, LankaQR, and Yamu Wallet earnings to drivers via SLIPS / CEFTS bank transfer
          </small>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="secondary" disabled={!data || busy || payableCount === 0} onClick={exportBankBatchCsv}>
            Download SLIPS / CEFTS CSV ({payableCount})
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void load()}>
            {busy ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 10 }}>
        <div style={{ background: '#FBF8F3', border: '1px solid #E5DFD3', borderRadius: 12, padding: '12px 14px' }}>
          <div style={{ fontSize: 12, color: '#526666' }}>Online Ride Gross</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#0F3D3E' }}>{data ? money(totalGross) : '—'}</div>
        </div>
        <div style={{ background: '#FEF3C7', border: '1px solid #F59E0B', borderRadius: 12, padding: '12px 14px' }}>
          <div style={{ fontSize: 12, color: '#92400E' }}>Payable Now</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#92400E' }}>{data ? money(totalPayable) : '—'}</div>
        </div>
        <div style={{ background: '#E4F3EB', border: '1px solid #A7F3D0', borderRadius: 12, padding: '12px 14px' }}>
          <div style={{ fontSize: 12, color: '#065F46' }}>Total Disbursed</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#065F46' }}>{data ? money(totalPaid) : '—'}</div>
        </div>
        <div style={{ background: '#FBF8F3', border: '1px solid #E5DFD3', borderRadius: 12, padding: '12px 14px' }}>
          <div style={{ fontSize: 12, color: '#526666' }}>Drivers Due Payout</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#0F3D3E' }}>{data ? `${payableCount} / ${allDrivers.length}` : '—'}</div>
        </div>
      </div>

      {error && <p role="alert" className="error" style={{ margin: 0 }}>{error}</p>}
      {status && <p role="status" style={{ margin: 0, padding: '10px 14px', borderRadius: 10, background: '#E4F3EB', color: '#0F3D3E', fontWeight: 700 }}>{status}</p>}

      {!data && !error ? (
        <div className="dashboard-loading" role="status"><span aria-hidden="true" /><p>Loading online-ride balances…</p></div>
      ) : (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {([
                ['all', `All (${allDrivers.length})`],
                ['payable', `Payable Due (${payableCount})`],
                ['settled', `Settled (${allDrivers.length - payableCount})`],
              ] as const).map(([key, label]) => {
                const active = filter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 99,
                      fontWeight: 700,
                      fontSize: 12.5,
                      border: active ? '1.5px solid #0F3D3E' : '1px solid #E5DFD3',
                      background: active ? '#0F3D3E' : '#FBF8F3',
                      color: active ? '#fff' : '#0F3D3E',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center', width: 'clamp(220px, 28vw, 320px)', maxWidth: '100%' }}>
              <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#526666" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ position: 'absolute', left: 11, pointerEvents: 'none' }}><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
              <input type="search" placeholder="Search driver or plate…" value={query} onChange={e => setQuery(e.target.value)} style={{ width: '100%', padding: '7px 28px 7px 34px', borderRadius: 10, border: '1.5px solid #E5DFD3', background: '#FBF8F3', fontSize: 13.5 }} />
              {!!query && <button type="button" onClick={() => setQuery('')} style={{ position: 'absolute', right: 8, border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16, color: '#526666' }}>×</button>}
            </div>
          </div>

          {visible.length === 0 ? (
            <p className="empty">No matching online-paid (Card, LankaQR, or Wallet) driver balances.</p>
          ) : (
            <div style={{ display: 'grid', gap: 12 }}>
              {visible.map(d => {
                const payable = Number(d.payableMinor);
                return (
                  <div key={d.driverId} style={{ background: '#FBF8F3', border: '1px solid #E5DFD3', borderLeft: `4px solid ${payable > 0 ? '#E8A838' : '#0F766E'}`, borderRadius: 12, padding: 14 }}>
                    <div className="finance-toolbar">
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <h3 style={{ margin: 0, color: '#0F3D3E' }}>{d.driverName}</h3>
                          {!!d.plate && <span style={{ background: '#fff', border: '1px solid #E5DFD3', padding: '2px 8px', borderRadius: 8, fontSize: 12, fontWeight: 700, color: '#0F3D3E' }}>{d.plate}</span>}
                          <span style={{ background: d.payoutCard ? '#E4F3EB' : '#FEE2E2', color: d.payoutCard ? '#065F46' : '#991B1B', padding: '2px 9px', borderRadius: 99, fontSize: 11, fontWeight: 700 }}>
                            {d.payoutCard ? `Card: ${d.payoutCard}` : 'No payout card'}
                          </span>
                        </div>
                        <p style={{ margin: '6px 0 0', fontSize: 13, color: '#526666' }}>
                          {d.onlineTrips} online rides · Gross <strong>{money(Number(d.grossMinor))}</strong> · Disbursed <strong>{money(Number(d.paidMinor))}</strong> · Payable:{' '}
                          <strong style={{ color: payable > 0 ? '#B45309' : '#065F46', fontSize: 15 }}>{money(payable)}</strong>
                        </p>
                      </div>
                      <button
                        type="button"
                        className={payable > 0 ? 'primary' : 'secondary'}
                        disabled={busy}
                        onClick={() => setPayingId(payingId === d.driverId ? '' : d.driverId)}
                      >
                        {payingId === d.driverId ? 'Close' : payable > 0 ? 'Disburse Payout' : 'Record Payout'}
                      </button>
                    </div>
                    {payingId === d.driverId && (
                      <form className="finance-card finance-entry-form" style={{ marginTop: 10, background: '#fff', borderRadius: 12, padding: 14, border: '1px solid #E5DFD3' }} onSubmit={e => void submitPayout(e, d.driverId, d.driverName)}>
                        <label>
                          Payout Amount (LKR)
                          <input
                            name="amount"
                            type="number"
                            step="0.01"
                            min="1"
                            defaultValue={payable > 0 ? (payable / 100).toFixed(2) : ''}
                            required
                          />
                        </label>
                        <label>
                          Bank / SLIPS / CEFTS Reference
                          <input name="reference" defaultValue={defaultRef} placeholder="BOC-CEFTS-2026-001" required minLength={2} maxLength={120} />
                        </label>
                        <button type="submit" className="primary" disabled={busy}>Confirm Payout</button>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {data && data.history.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <h3 style={{ margin: '0 0 10px', color: '#0F3D3E' }}>Recent Payout Disbursements</h3>
              <div className="finance-history">
                {data.history.map(h => (
                  <div className="finance-history-row" key={h.id}>
                    <span>
                      <strong>{h.driverName}</strong>
                      <small>{h.reference} · recorded by {h.actorName}</small>
                      <small>{new Date(h.paidAt).toLocaleString()}</small>
                    </span>
                    <strong style={{ color: '#065F46' }}>{money(h.amountMinor)}</strong>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
