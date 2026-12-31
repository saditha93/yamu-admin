import {download} from './reportCsv';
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
  offset: boolean;
};

type PayoutData = {
  drivers: DriverPayable[];
  history: PayoutRecord[];
};

const money = (minor: number) =>
  new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 2 }).format(minor / 100);

function ProgressRing({ pct, color }: { pct: number; color: string }) {
  const size = 52;
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div style={{ position: 'relative', width: size, height: size, display: 'inline-grid', placeItems: 'center', flexShrink: 0 }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#E7E0D3" strokeWidth="6" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth="6" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c - (clamped / 100) * c} />
      </svg>
      <span style={{ position: 'absolute', fontSize: 11.5, fontWeight: 800, color: '#0B3F36' }}>{Math.round(clamped)}%</span>
    </div>
  );
}

export function Payouts({ request }: { request: <T>(path: string, body?: object) => Promise<T> }) {
  const [data, setData] = useState<PayoutData>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [payingId, setPayingId] = useState('');
  const [filter, setFilter] = useState<'all' | 'payable' | 'settled'>('all');
  const [page,setPage]=useState(0);
  const [query, setQuery] = useState('');

  // Batch Payout Selection State
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchRef, setBatchRef] = useState('');
  async function load() {
    setBusy(true);
    setError('');
    try {
      const next = await request<PayoutData>('admin/payouts');
      setData(next);
      setSelectedIds(prev => prev.filter(id => next.drivers.some(d => d.driverId === id && Number(d.payableMinor) > 0)));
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
      await request('admin/payouts', { driverId, operationId: crypto.randomUUID(), amountMinor, reference });
      setPayingId('');
      setStatus(`Payout recorded for ${driverName} (${money(amountMinor)} · ${reference}).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record payout.');
      setBusy(false);
    }
  }

  async function runBatchPayout() {
    if (!data || !selectedIds.length) return;
    const prefix = batchRef.trim();
    if (prefix.length < 2 || prefix.length > 110) {
      setError('Enter a SLIPS / CEFTS batch reference prefix before running batch payouts.');
      return;
    }
    const targets = data.drivers.filter(d => selectedIds.includes(d.driverId) && Number(d.payableMinor) >= 100);
    if (!targets.length) return;
    const totalMinor = targets.reduce((s, d) => s + Number(d.payableMinor), 0);
    if (!window.confirm(`Record batch SLIPS / CEFTS payout of ${money(totalMinor)} across ${targets.length} driver${targets.length === 1 ? '' : 's'} using reference prefix "${prefix}"?`)) {
      return;
    }

    setBusy(true);
    setError('');
    setStatus('');
    let succeeded = 0;
    const failedNames: string[] = [];

    for (let i = 0; i < targets.length; i++) {
      const d = targets[i];
      const suffix = d.plate ? d.plate.replace(/[^A-Za-z0-9]/g, '').slice(-6) : String(i + 1).padStart(2, '0');
      const reference = `${prefix}-${suffix}`.slice(0, 120);
      try {
        await request('admin/payouts', {
          driverId: d.driverId,
          operationId: crypto.randomUUID(),
          amountMinor: Number(d.payableMinor),
          reference,
        });
        succeeded++;
      } catch {
        failedNames.push(d.driverName);
      }
    }

    await load();
    if (failedNames.length) {
      setError(`Batch completed with ${succeeded} recorded and ${failedNames.length} failed (${failedNames.join(', ')}).`);
    } else {
      setStatus(`Batch payout recorded: ${money(totalMinor)} recorded across ${succeeded} driver${succeeded === 1 ? '' : 's'} (${prefix}).`);
    }
  }

  function exportBankBatchCsv() {
    if (!data) return;
    const pool = selectedIds.length
      ? data.drivers.filter(d => selectedIds.includes(d.driverId) && Number(d.payableMinor) > 0)
      : visible.filter(d => Number(d.payableMinor) > 0);
    const rows = [
      ['Driver Name', 'Vehicle Plate', 'Online Rides', 'Gross LKR', 'Payouts and offsets LKR', 'Payable Now LKR', 'Currency'],
      ...pool.map(d => [
        d.driverName,
        d.plate || '',
        String(d.onlineTrips),
        (Number(d.grossMinor) / 100).toFixed(2),
        (Number(d.paidMinor) / 100).toFixed(2),
        (Number(d.payableMinor) / 100).toFixed(2),
        'LKR',
      ]),
    ];
    download('outstanding-'+new Date(Date.now()+19800000).toISOString().slice(0,10),rows);
  }

  const allDrivers = data?.drivers ?? [];
  const totalGross = allDrivers.reduce((sum, d) => sum + Number(d.grossMinor), 0);
  const totalPayable = allDrivers.reduce((sum, d) => sum + Number(d.payableMinor), 0);
  const totalPaid = allDrivers.reduce((sum, d) => sum + Number(d.paidMinor), 0);
  const payableDrivers = allDrivers.filter(d => Number(d.payableMinor) >= 100);
  const payableCount = payableDrivers.length;
  const disbursedPct = totalGross > 0 ? Math.round((totalPaid / totalGross) * 100) : 100;

  const selectedMinor = allDrivers
    .filter(d => selectedIds.includes(d.driverId))
    .reduce((sum, d) => sum + Number(d.payableMinor), 0);

  const needle = query.trim().toLowerCase();
  const visible = allDrivers.filter(d => {
    const payable = Number(d.payableMinor);
    if (filter === 'payable' && payable <= 0) return false;
    if (filter === 'settled' && payable > 0) return false;
    if (needle && !d.driverName.toLowerCase().includes(needle) && !(d.plate || '').toLowerCase().includes(needle)) return false;
    return true;
  });

  function toggleSelect(driverId: string) {
    setSelectedIds(prev => (prev.includes(driverId) ? prev.filter(id => id !== driverId) : [...prev, driverId]));
  }

  const lastPage=Math.max(0,Math.ceil(visible.length/10)-1);
  const current=Math.min(page,lastPage);
  const eligible=visible.filter(d=>Number(d.payableMinor)>=100);
  const allPayableSelected = eligible.length > 0 && eligible.every(d => selectedIds.includes(d.driverId));
  const exportCount=selectedIds.length||visible.filter(d=>Number(d.payableMinor)>0).length;
  return (
    <section className="surface matching" aria-label="Driver online-ride payouts" style={{ display: 'grid', gap: 18, padding: 20, borderRadius: 22 }}>
      {/* Header */}
      <div className="panel-head" style={{ padding: 0, alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ width: 44, height: 44, borderRadius: 15, background: 'linear-gradient(135deg,#E0F2FE,#BAE6FD)', color: '#075985', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 21h18M3 10h18M5 6l7-3 7 3M4 10v11M20 10v11M8 14v3M12 14v3M16 14v3" />
            </svg>
          </span>
          <div>
            <h2 style={{ margin: '0 0 3px', color: '#0B3F36', fontSize: 19 }}>Online earnings & payouts</h2>
            <small className="queue-subtotal" style={{ margin: 0 }}>
              Export outstanding balances for review. Record transfers only after bank confirmation.
            </small>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="secondary" disabled={!data || busy || exportCount === 0} onClick={exportBankBatchCsv}>
            Export outstanding CSV ({exportCount})
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void load()}>
            {busy ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,180px),1fr))', gap: 12 }}>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Online Ride Gross</div>
          <div style={{ fontSize: 21, fontWeight: 800, color: '#0B3F36', marginTop: 4 }}>{data ? money(totalGross) : '—'}</div>
          <div style={{ fontSize: 11.5, color: '#566B6B' }}>Card, LankaQR &amp; Wallet</div>
        </div>
        <div style={{ background: '#FEF3C7', border: '1px solid #F59E0B', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#92400E' }}>Payable Now</div>
          <div style={{ fontSize: 21, fontWeight: 800, color: '#92400E', marginTop: 4 }}>{data ? money(totalPayable) : '—'}</div>
          <div style={{ fontSize: 11.5, color: '#92400E', fontWeight: 700 }}>{payableCount} driver{payableCount === 1 ? '' : 's'} due disbursement</div>
        </div>
        <div style={{ background: '#E4F3EB', border: '1px solid #A7DFC2', borderRadius: 18, padding: '14px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#065F46' }}>Payouts & offsets</div>
            <div style={{ fontSize: 21, fontWeight: 800, color: '#065F46', marginTop: 4 }}>{data ? money(totalPaid) : '—'}</div>
          </div>
          {data && <ProgressRing pct={disbursedPct} color="#047857" />}
        </div>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Recent entries</div>
          <div style={{ fontSize: 21, fontWeight: 800, color: '#0B3F36', marginTop: 4 }}>{data ? data.history.length : '—'}</div>
          <div style={{ fontSize: 11.5, color: '#566B6B' }}>Latest 50 payouts & offsets</div>
        </div>
      </div>

      {error && <p role="alert" className="error" style={{ margin: 0 }}>{error}</p>}
      {status && (
        <p role="status" style={{ margin: 0, padding: '11px 16px', borderRadius: 14, background: '#E4F3EB', color: '#0B3F36', fontWeight: 700, border: '1px solid #A7DFC2' }}>
          {status}
        </p>
      )}

      {!data && !error ? (
        <div
          className="dashboard-loading"
          role="status"
          style={{ width: '100%', minHeight: '16rem', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, textAlign: 'center' }}
        >
          <span aria-hidden="true" />
          <p>Loading online-ride balances &amp; payout queue…</p>
        </div>
      ) : (
        <>
          {/* Batch Payout Action Bar */}
          {payableCount > 0 && (
            <div
              style={{
                background: 'linear-gradient(135deg,#0B3F36 0%,#145C4F 100%)',
                color: '#FFFFFF',
                borderRadius: 18,
                padding: '14px 16px',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="secondary"
                  style={{ background: 'rgba(255,255,255,0.14)', color: '#FFFFFF', borderColor: 'rgba(255,255,255,0.28)', minHeight: 36, padding: '6px 12px', fontSize: 12.5 }}
                  onClick={() => setSelectedIds(allPayableSelected ? [] : eligible.map(d => d.driverId))}
                >
                  {allPayableSelected ? 'Clear Selection' : `Select All Payable (${eligible.length})`}
                </button>
                <span style={{ fontSize: 13 }}>
                  Selected: <strong style={{ color: '#FFB82E' }}>{selectedIds.length}</strong> driver{selectedIds.length === 1 ? '' : 's'} ·{' '}
                  <strong style={{ color: '#FFB82E' }}>{money(selectedMinor)}</strong>
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <input
                  aria-label="Batch SLIPS or CEFTS reference prefix"
                  value={batchRef} maxLength={110}
                  onChange={e => setBatchRef(e.target.value)}
                  placeholder="YAMU-CEFTS-20261227"
                  style={{ width: 205, minHeight: 38, borderRadius: 10, border: 'none', padding: '6px 11px', fontSize: 13 }}
                />
                <button type="button" className="primary" disabled={busy || selectedIds.length === 0} onClick={() => void runBatchPayout()}>
                  Record confirmed batch ({selectedIds.length})
                </button>
              </div>
            </div>
          )}

          {/* Filter & Search Bar */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(
                [
                  ['all', `All (${allDrivers.length})`],
                  ['payable', `Payable Due (${payableCount})`],
                  ['settled', `Settled (${allDrivers.length - payableCount})`],
                ] as const
              ).map(([key, label]) => {
                const active = filter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {setPage(0);setFilter(key);setSelectedIds([]);}}
                    style={{
                      padding: '6px 13px',
                      minHeight: 36,
                      borderRadius: 999,
                      fontWeight: 700,
                      fontSize: 12.5,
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
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center', width: 'clamp(220px, 28vw, 320px)', maxWidth: '100%' }}>
              <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#526666" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ position: 'absolute', left: 11, pointerEvents: 'none' }}>
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
              <input type="search" placeholder="Search driver or plate…" value={query} onChange={e => {setPage(0);setQuery(e.target.value);setSelectedIds([]);}} style={{ width: '100%', padding: '7px 28px 7px 34px', borderRadius: 12, border: '1.5px solid #E5DFD3', background: '#FBF8F3', fontSize: 13.5 }} />
              {!!query && (
                <button type="button" onClick={() => setQuery('')} style={{ position: 'absolute', right: 8, border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16, color: '#526666', minHeight: 28 }}>
                  ×
                </button>
              )}
            </div>
          </div>

          {!!lastPage&&<div className="finance-toolbar">
            <button className="secondary" disabled={!current} onClick={()=>setPage(current-1)}>Previous</button>
            <span>{current+1} / {lastPage+1}</span>
            <button className="secondary" disabled={current===lastPage} onClick={()=>setPage(current+1)}>Next</button>
          </div>}
          {visible.length === 0 ? (
            <p className="empty">No matching online-paid (Card, LankaQR, or Wallet) driver balances.</p>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,340px),1fr))', gap: 12 }}>
              {visible.slice(current*10,current*10+10).map(d => {
                const payable = Number(d.payableMinor);
                const checked = selectedIds.includes(d.driverId);
                return (
                  <div
                    key={d.driverId}
                    style={{
                      background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)',
                      border: checked ? '1.5px solid #0B3F36' : '1px solid rgba(15,61,62,0.1)',
                      borderLeft: `5px solid ${payable > 0 ? '#E8A838' : '#0F766E'}`,
                      borderRadius: 18,
                      padding: 15,
                      display: 'grid',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                        {payable >= 100 && (
                          <input
                            type="checkbox"
                            aria-label={`Select ${d.driverName} for batch payout`}
                            checked={checked}
                            onChange={() => toggleSelect(d.driverId)}
                            style={{ marginTop: 3 }}
                          />
                        )}
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                            <h3 style={{ margin: 0, color: '#0B3F36', fontSize: 15.5 }}>{d.driverName}</h3>
                            {!!d.plate && (
                              <span style={{ background: '#FFFFFF', border: '1px solid #E5DFD3', padding: '2px 8px', borderRadius: 8, fontSize: 11.5, fontWeight: 700, color: '#0B3F36' }}>
                                {d.plate}
                              </span>
                            )}
                          </div>
                          <div style={{ marginTop: 5 }}>
                            <span
                              style={{
                                background: d.payoutCard ? '#D1FAE5' : '#FEE2E2',
                                color: d.payoutCard ? '#065F46' : '#991B1B',
                                padding: '2px 9px',
                                borderRadius: 99,
                                fontSize: 11,
                                fontWeight: 700,
                              }}
                            >
                              {d.payoutCard ? `Saved card: ${d.payoutCard}` : 'No saved card'}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: 11, color: '#566B6B', fontWeight: 700 }}>Payable</div>
                        <strong style={{ color: payable > 0 ? '#B45309' : '#065F46', fontSize: 17 }}>{money(payable)}</strong>
                      </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, fontSize: 12.5, color: '#566B6B' }}>
                      <span>{d.onlineTrips} online rides · Gross <strong>{money(Number(d.grossMinor))}</strong> · Paid or offset <strong>{money(Number(d.paidMinor))}</strong></span>
                      <button
                        type="button"
                        className={payable > 0 ? 'primary' : 'secondary'}
                        style={{ minHeight: 36, padding: '6px 14px', fontSize: 12.5 }}
                        disabled={busy||payable<100}
                        onClick={() => setPayingId(payingId === d.driverId ? '' : d.driverId)}
                      >
                        {payingId === d.driverId ? 'Close' : payable >= 100 ? 'Record payout' : payable ? 'Below LKR 1 minimum' : 'Settled'}
                      </button>
                    </div>

                    {payingId === d.driverId && (
                      <form
                        className="finance-card finance-entry-form"
                        style={{ background: '#FFFFFF', borderRadius: 14, padding: 14, border: '1.5px solid #0B3F36', display: 'grid', gap: 10 }}
                        onSubmit={e => void submitPayout(e, d.driverId, d.driverName)}
                      >
                        <label>
                          Payout Amount (LKR)
                          <input name="amount" type="number" step="0.01" min="1" defaultValue={payable > 0 ? (payable / 100).toFixed(2) : ''} required />
                        </label>
                        <label>
                          Bank / SLIPS / CEFTS Reference
                          <input name="reference" placeholder="BOC-CEFTS-2026-001" required minLength={2} maxLength={120} />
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
            <div style={{ marginTop: 6 }}>
              <h3 style={{ margin: '0 0 10px', color: '#0B3F36' }}>Recent payouts & offsets</h3>
              <div className="finance-history">
                {data.history.map(h => (
                  <div className="finance-history-row" key={h.id} style={{ background: '#FBF8F3', borderRadius: 14, padding: '10px 14px', border: '1px solid rgba(15,61,62,0.08)' }}>
                    <span>
                      <strong style={{ color: '#0B3F36' }}>{h.driverName}</strong>
                      <small>{h.offset && 'Commission offset · '}<code>{h.reference}</code> · recorded by {h.actorName}</small>
                      <small>{new Date(h.paidAt).toLocaleString('en-GB',{timeZone:'Asia/Colombo'})}</small>
                    </span>
                    <strong style={{ color: '#065F46', fontSize: 15 }}>{money(h.amountMinor)}</strong>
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
