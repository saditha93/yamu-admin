import {download} from './reportCsv';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { icons } from './heritageAssets';

type Balance = {
  driverId: string;
  name: string;
  grossMinor: number;
  commissionMinor: number;
  discountMinor: number;
  paidMinor: number;
  netMinor: number;
  settledMinor: number;
  adjustedMinor: number;
  balanceMinor: number;
  onlineGrossMinor?: number;
  onlinePaidMinor?: number;
  onlinePayableMinor?: number;
};

type Entry = {
  id: string;
  driverId: string;
  actorId: string;
  kind: string;
  amountMinor: number;
  reference: string;
  createdAt: string;
};

type Data = {
  commissionLimitMinor?: number;
  balances: Balance[];
  rates: { code: string; name: string; bps: number }[];
  entries: Entry[];
  changes: { code: string; actorId: string; previousBps: number; newBps: number; createdAt: string }[];
};

const money = (n: number) => new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR' }).format(n / 100);
const RATE_PRESETS = [10, 12, 15, 18, 20];

function CapRing({ pct, color, label }: { pct: number; color: string; label?: string }) {
  const size = 58;
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = c - (clamped / 100) * c;
  return (
    <div style={{ position: 'relative', width: size, height: size, display: 'inline-grid', placeItems: 'center', flexShrink: 0 }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#E7E0D3" strokeWidth="6" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth="6" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={offset} />
      </svg>
      <div style={{ position: 'absolute', textAlign: 'center', lineHeight: 1.05 }}>
        <div style={{ fontSize: 12, fontWeight: 800, color: '#0B3F36' }}>{Math.round(clamped)}%</div>
        {label && <div style={{ fontSize: 9, fontWeight: 700, color: '#566B6B' }}>{label}</div>}
      </div>
    </div>
  );
}

export function Finance({ request }: { request: <T>(path: string, body?: object) => Promise<T> }) {
  const [data, setData] = useState<Data>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<'balances' | 'net' | 'rates' | 'history'>('balances');
  const [query, setQuery] = useState('');
  const [balanceFilter, setBalanceFilter] = useState<'all' | 'locked' | 'owes' | 'owed'>('all');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState('');
  const [draftAmount, setDraftAmount] = useState('');
  const pending = useRef<{ id: string; key: string } | undefined>(undefined);

  async function load(body?: object, msg?: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setData(await request<Data>('admin/finance', body));
      if (msg) setNotice(msg);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Finance unavailable');
      return false;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function record(e: FormEvent<HTMLFormElement>, driverId: string, driverName: string) {
    e.preventDefault();
    const form = e.currentTarget;
    const values = new FormData(form);
    const entry = {
      action: 'entry',
      driverId,
      kind: String(values.get('kind')),
      amountMinor: Math.round(Number(values.get('amount')) * 100),
      reference: String(values.get('reference')).trim(),
    };
    if (!window.confirm(`Record ${entry.kind} of ${money(entry.amountMinor)} for ${driverName}?`)) return;
    const key = JSON.stringify(entry);
    if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
    if (await load({ ...entry, id: pending.current.id }, `Recorded ${entry.kind} of ${money(entry.amountMinor)} for ${driverName}.`)) {
      pending.current = undefined;
      form.reset();
      setExpanded('');
      setDraftAmount('');
    }
  }

  async function autoOffset(driverId: string, driverName: string, offsetMinor: number) {
    if (!window.confirm(`Auto-offset ${money(offsetMinor)} from ${driverName}'s online earnings against their unpaid cash commission?`)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setData(await request<Data>('admin/finance/offset', { driverId }));
      setNotice(`Auto-offset ${money(offsetMinor)} for ${driverName} — cash commission reduced & online payout reconciled.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not run auto-offset.');
    } finally {
      setBusy(false);
    }
  }

  function exportReport() {
    if (!data) return;
    const rows = [
      ['Driver', 'Gross LKR', 'Commission LKR', 'Net LKR', 'Settled LKR', 'Adjustments LKR', 'Balance LKR', 'Online Payable LKR', 'Status'],
      ...data.balances.map(b => {
        const cap = data.commissionLimitMinor ?? 150000;
        const status = cap > 0 && b.balanceMinor >= cap ? 'Rides Hidden (Over Limit)' : b.balanceMinor > 0 ? 'Owes Commission' : b.balanceMinor < 0 ? 'Platform Owes' : 'Settled';
        return [
          b.name,
          ...[b.grossMinor, b.commissionMinor, b.netMinor, b.settledMinor, b.adjustedMinor, b.balanceMinor, b.onlinePayableMinor ?? 0].map(n => (n / 100).toFixed(2)),
          status,
        ];
      }),
    ];
    download('driver-balances',rows);
  }

  const limit = data?.commissionLimitMinor ?? 150000;
  const allBalances = data?.balances ?? [];
  const lockedCount = allBalances.filter(b => limit > 0 && b.balanceMinor >= limit).length;
  const owesCount = allBalances.filter(b => b.balanceMinor > 0).length;
  const owedCount = allBalances.filter(b => b.balanceMinor < 0).length;
  const offsettableCount = allBalances.filter(b => Math.min(Math.max(0, b.balanceMinor), Math.max(0, b.onlinePayableMinor ?? 0)) > 0).length;

  const totalCashGross = allBalances.reduce((s, b) => s + b.grossMinor, 0);
  const totalOnlineGross = allBalances.reduce((s, b) => s + (b.onlineGrossMinor ?? 0), 0);
  const totalGmv = totalCashGross + totalOnlineGross;
  const totalCommission = allBalances.reduce((s, b) => s + b.commissionMinor, 0);
  const totalSettled = allBalances.reduce((s, b) => s + b.settledMinor, 0);
  const totalOutstanding = allBalances.reduce((s, b) => s + Math.max(0, b.balanceMinor), 0);
  const totalOnlinePayable = allBalances.reduce((s, b) => s + Math.max(0, b.onlinePayableMinor ?? 0), 0);

  const filtered = allBalances
    .filter(b => {
      if (!b.name.toLowerCase().includes(query.trim().toLowerCase())) return false;
      if (balanceFilter === 'locked') return limit > 0 && b.balanceMinor >= limit;
      if (balanceFilter === 'owes') return b.balanceMinor > 0;
      if (balanceFilter === 'owed') return b.balanceMinor < 0;
      return true;
    })
    .sort((a, b) => b.balanceMinor - a.balanceMinor || a.name.localeCompare(b.name));

  const pageCount = Math.max(1, Math.ceil(filtered.length / 10));
  const currentPage = Math.min(page, pageCount);
  const balances = filtered.slice((currentPage - 1) * 10, currentPage * 10);
  const todayRef = `CASH-RCPT-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}`;

  return (
    <section className="finance-page" style={{ display: 'grid', gap: 18 }}>
      {/* Header */}
      <div className="finance-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ width: 44, height: 44, borderRadius: 15, background: 'linear-gradient(135deg,#D1FAE5,#A7F3D0)', color: '#065F46', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{ __html: icons.cash }} />
          </span>
          <div>
            <h2 style={{ margin: '0 0 3px', color: '#0B3F36', fontSize: 19 }}>Cash Commissions &amp; Net Settlement</h2>
            <p style={{ margin: 0, color: '#566B6B', fontSize: 13.5 }}>
              Auto-lock hides incoming rides when unpaid commission reaches <strong>{money(limit)}</strong> · 1-click Auto-Offset reconciles online earnings
            </p>
          </div>
        </div>
        <div className="finance-tools" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="secondary admin-icon-button" aria-label="Refresh finance" title="Refresh finance" disabled={busy} onClick={() => void load()}>
            <span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{ __html: icons.refresh }} />
          </button>
          <button className="secondary" disabled={!data || busy} onClick={exportReport}>
            <span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{ __html: icons.download }} /> Export Ledger CSV
          </button>
        </div>
      </div>

      {error && <p role="alert" className="error" style={{ margin: 0 }}>{error}</p>}
      {notice && (
        <p role="status" style={{ margin: 0, padding: '11px 16px', borderRadius: 14, background: '#E4F3EB', color: '#0B3F36', fontWeight: 700, border: '1px solid #A7DFC2' }}>
          {notice}
        </p>
      )}

      {/* High-Contrast KPI Strip */}
      <dl className="kpi-grid" style={{ margin: 0 }}>
        <div className="surface kpi-card kpi-sky" style={{ borderRadius: 20 }}>
          <dt className="kpi-top">
            Gross GMV
            <span className="kpi-icon sky" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.chart }} />
          </dt>
          <dd className="kpi-value">{data ? money(totalGmv) : '—'}</dd>
          <small style={{ color: '#566B6B' }}>Cash {money(totalCashGross)} · Online {money(totalOnlineGross)}</small>
        </div>
        <div className="surface kpi-card kpi-amber" style={{ borderRadius: 20 }}>
          <dt className="kpi-top">
            Platform Commission
            <span className="kpi-icon amber" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.receipt }} />
          </dt>
          <dd className="kpi-value">{data ? money(totalCommission) : '—'}</dd>
          <small style={{ color: '#065F46', fontWeight: 700 }}>Collected / Settled: {money(totalSettled)}</small>
        </div>
        <div className="surface kpi-card kpi-coral" style={{ borderRadius: 20 }}>
          <dt className="kpi-top">
            Outstanding Commission
            <span className="kpi-icon coral" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.cash }} />
          </dt>
          <dd className="kpi-value">{data ? money(totalOutstanding) : '—'}</dd>
          <small style={{ color: lockedCount > 0 ? '#B91C1C' : '#065F46', fontWeight: 700 }}>
            {lockedCount > 0 ? `${lockedCount} cap-locked (rides hidden)` : `${owesCount} drivers with balance`}
          </small>
        </div>
        <div className="surface kpi-card kpi-emerald" style={{ borderRadius: 20 }}>
          <dt className="kpi-top">
            Online Payable / Payouts
            <span className="kpi-icon emerald" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.cash }} />
          </dt>
          <dd className="kpi-value">{data ? money(totalOnlinePayable) : '—'}</dd>
          <small style={{ color: '#0B3F36', fontWeight: 700 }}>
            {offsettableCount > 0 ? `${offsettableCount} ready for 1-click Auto-Offset` : 'Card, LankaQR & Wallet'}
          </small>
        </div>
      </dl>

      {/* Segmented Navigation Bar */}
      <div
        role="group"
        aria-label="Finance views"
        style={{
          display: 'inline-flex',
          flexWrap: 'wrap',
          gap: 4,
          padding: 4,
          borderRadius: 999,
          background: '#EFE9DE',
          width: 'fit-content',
          maxWidth: '100%',
        }}
      >
        {(
          [
            { id: 'balances', label: `Commission Caps (${allBalances.length})`, icon: 'cash' },
            { id: 'net', label: `Net Settlement (${offsettableCount} Offset)`, icon: 'chart' },
            { id: 'rates', label: 'Commission Rates', icon: 'settings' },
            { id: 'history', label: `Transactions (${data?.entries.length ?? 0})`, icon: 'receipt' },
          ] as const
        ).map(item => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => setTab(item.id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 15px',
                minHeight: 38,
                borderRadius: 999,
                border: 'none',
                fontWeight: 700,
                fontSize: 12.8,
                background: active ? '#0B3F36' : 'transparent',
                color: active ? '#FFFFFF' : '#566B6B',
                boxShadow: active ? '0 4px 12px rgba(11,63,54,0.22)' : 'none',
              }}
            >
              <span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{ __html: icons[item.icon] }} />
              {item.label}
            </button>
          );
        })}
      </div>

      {!data && !error && (
        <div
          className="dashboard-loading"
          role="status"
          style={{ width: '100%', minHeight: '16rem', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, textAlign: 'center' }}
        >
          <span aria-hidden="true" />
          <p>Loading finance ledger &amp; commission caps…</p>
        </div>
      )}

      {/* TAB 1: Commission Caps & Driver Balances */}
      {data && tab === 'balances' && (
        <section className="surface finance-card" style={{ display: 'grid', gap: 16, borderRadius: 22, padding: 18 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(
                [
                  ['all', `All (${allBalances.length})`],
                  ['locked', `Cap Locked (${lockedCount})`],
                  ['owes', `Owes Commission (${owesCount})`],
                  ['owed', `Platform Owes (${owedCount})`],
                ] as const
              ).map(([key, label]) => {
                const active = balanceFilter === key;
                const alert = key === 'locked' && lockedCount > 0;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setBalanceFilter(key);
                      setPage(1);
                    }}
                    style={{
                      padding: '6px 13px',
                      minHeight: 36,
                      borderRadius: 999,
                      fontWeight: 700,
                      fontSize: 12.5,
                      border: active ? '1.5px solid #0B3F36' : '1px solid #E5DFD3',
                      background: active ? '#0B3F36' : alert ? '#FEE2E2' : '#FBF8F3',
                      color: active ? '#FFFFFF' : alert ? '#991B1B' : '#0B3F36',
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
              <input
                type="search"
                placeholder="Search driver name…"
                value={query}
                onChange={e => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                style={{ width: '100%', padding: '7px 28px 7px 34px', borderRadius: 12, border: '1.5px solid #E5DFD3', background: '#FBF8F3', fontSize: 13.5 }}
              />
              {!!query && (
                <button type="button" onClick={() => setQuery('')} style={{ position: 'absolute', right: 8, border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16, color: '#526666', minHeight: 28 }}>
                  ×
                </button>
              )}
            </div>
          </div>

          {!balances.length && <p className="empty">No matching driver balances.</p>}
          <div style={{ display: 'grid', gap: 12 }}>
            {balances.map(b => {
              const ridesHidden = limit > 0 && b.balanceMinor >= limit;
              const pct = limit > 0 && b.balanceMinor > 0 ? Math.min(100, Math.round((b.balanceMinor / limit) * 100)) : 0;
              const ringColor = ridesHidden ? '#DC2626' : pct >= 70 ? '#D97706' : '#0F766E';
              const onlinePayable = Math.max(0, b.onlinePayableMinor ?? 0);
              const offsettable = Math.min(Math.max(0, b.balanceMinor), onlinePayable);
              const isOpen = expanded === b.driverId;

              return (
                <div
                  key={b.driverId}
                  style={{
                    borderRadius: 20,
                    padding: 16,
                    background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)',
                    border: ridesHidden ? '1.5px solid #FCA5A5' : '1px solid rgba(15,61,62,0.1)',
                    borderLeft: `5px solid ${ringColor}`,
                    display: 'grid',
                    gap: 12,
                  }}
                >
                  <div className="finance-toolbar" style={{ alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 220, flex: 1 }}>
                      <CapRing pct={pct} color={ringColor} label="Cap" />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <h3 style={{ margin: 0, color: '#0B3F36', fontSize: 16 }}>{b.name}</h3>
                          {ridesHidden && (
                            <span style={{ padding: '2px 10px', borderRadius: 99, fontSize: 11, background: '#FEE2E2', color: '#B91C1C', fontWeight: 800 }}>
                              Rides Hidden · Cap Reached
                            </span>
                          )}
                          {!ridesHidden && pct >= 70 && (
                            <span style={{ padding: '2px 10px', borderRadius: 99, fontSize: 11, background: '#FEF3C7', color: '#92400E', fontWeight: 800 }}>
                              Approaching Cap
                            </span>
                          )}
                          {b.balanceMinor < 0 && (
                            <span style={{ padding: '2px 10px', borderRadius: 99, fontSize: 11, background: '#D1FAE5', color: '#065F46', fontWeight: 800 }}>
                              Platform Owes Driver
                            </span>
                          )}
                        </div>
                        <p style={{ margin: '4px 0 6px', fontSize: 13, color: '#566B6B' }}>
                          {b.balanceMinor < 0 ? 'Platform owes' : 'Commission due'}:{' '}
                          <strong style={{ color: '#0B3F36', fontSize: 15 }}>{money(Math.abs(b.balanceMinor))}</strong>
                          {limit > 0 && b.balanceMinor > 0 && <span> / {money(limit)} cap</span>}
                          {onlinePayable > 0 && (
                            <span> · Online payable <strong style={{ color: '#065F46' }}>{money(onlinePayable)}</strong></span>
                          )}
                        </p>
                        {limit > 0 && b.balanceMinor > 0 && (
                          <div style={{ height: 7, maxWidth: 320, borderRadius: 99, background: '#E5DFD3', overflow: 'hidden' }}>
                            <div style={{ width: `${pct}%`, height: '100%', background: ringColor, borderRadius: 99, transition: 'width 320ms ease' }} />
                          </div>
                        )}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {offsettable > 0 && (
                        <button type="button" className="primary" disabled={busy} onClick={() => void autoOffset(b.driverId, b.name, offsettable)}>
                          Auto-Offset {money(offsettable)}
                        </button>
                      )}
                      <button
                        type="button"
                        className={ridesHidden && offsettable === 0 ? 'primary' : 'secondary'}
                        aria-expanded={isOpen}
                        onClick={() => {
                          setExpanded(isOpen ? '' : b.driverId);
                          setDraftAmount(b.balanceMinor > 0 ? (b.balanceMinor / 100).toFixed(2) : '');
                        }}
                      >
                        {isOpen ? 'Close' : ridesHidden ? 'Record Settlement' : 'Record Transaction'}
                      </button>
                    </div>
                  </div>

                  <dl className="finance-breakdown" style={{ margin: 0, background: '#FFFFFF', borderRadius: 14, padding: '10px 12px', border: '1px solid rgba(15,61,62,0.07)' }}>
                    {(
                      [
                        ['Cash Gross', b.grossMinor],
                        ['Commission', b.commissionMinor],
                        ['Driver Net', b.netMinor],
                        ['Promo Subsidies', b.discountMinor],
                        ['Settled', b.settledMinor],
                        ['Online Payable', onlinePayable],
                      ] as const
                    ).map(([label, value]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{money(value)}</dd>
                      </div>
                    ))}
                  </dl>

                  {isOpen && (
                    <form
                      className="finance-card finance-entry-form"
                      style={{ background: '#FFFFFF', borderRadius: 16, padding: 16, border: '1.5px solid #0B3F36', display: 'grid', gap: 10 }}
                      onSubmit={e => void record(e, b.driverId, b.name)}
                    >
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,190px),1fr))', gap: 10 }}>
                        <label>
                          Transaction Type
                          <select name="kind" defaultValue={b.balanceMinor < 0 ? 'payout' : 'settlement'}>
                            <option value="settlement">Cash settlement received (reduces debt)</option>
                            <option value="payout">Platform payout recorded</option>
                            <option value="adjustment">Manual balance adjustment</option>
                          </select>
                        </label>
                        <label>
                          Amount (LKR)
                          <input name="amount" type="number" step="0.01" required value={draftAmount} onChange={e => setDraftAmount(e.target.value)} />
                        </label>
                        <label>
                          Receipt Reference / Reason
                          <input name="reference" defaultValue={todayRef} placeholder="e.g. CASH-RCPT-2026-01" required minLength={3} maxLength={200} />
                        </label>
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {b.balanceMinor > 0 && (
                          <button type="button" className="secondary" onClick={() => setDraftAmount((b.balanceMinor / 100).toFixed(2))}>
                            Fill Full Due ({money(b.balanceMinor)})
                          </button>
                        )}
                        <button className="primary" disabled={busy}>Confirm Transaction</button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>

          {filtered.length > 10 && (
            <nav className="queue-pages" aria-label="Driver balance pages">
              <span>Page {currentPage} of {pageCount}</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="secondary" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</button>
                <button className="secondary" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Next</button>
              </div>
            </nav>
          )}
        </section>
      )}

      {/* TAB 2: Unified Net Settlement */}
      {data && tab === 'net' && (
        <section className="surface finance-card" style={{ display: 'grid', gap: 14, borderRadius: 22, padding: 18 }}>
          <div>
            <h3 style={{ margin: '0 0 4px', color: '#0B3F36' }}>Unified Net Settlement (Online Earnings vs Cash Commission)</h3>
            <p style={{ margin: 0, fontSize: 13.5, color: '#566B6B' }}>
              1-click Auto-Offset deducts unpaid cash-ride commission directly from online (Card, LankaQR &amp; Wallet) payable earnings and unlocks cap-held drivers instantly.
            </p>
          </div>
          {!allBalances.length && <p className="empty">No driver accounts found.</p>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,320px),1fr))', gap: 12 }}>
            {allBalances.map(b => {
              const cashDue = Math.max(0, b.balanceMinor);
              const onlinePayable = Math.max(0, b.onlinePayableMinor ?? 0);
              const offsettable = Math.min(cashDue, onlinePayable);
              const netPos = onlinePayable - cashDue;
              const pct = limit > 0 ? Math.min(100, Math.round((cashDue / limit) * 100)) : 0;
              const locked = limit > 0 && cashDue >= limit;
              return (
                <div
                  key={'net-' + b.driverId}
                  style={{
                    background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)',
                    border: '1px solid rgba(15,61,62,0.1)',
                    borderLeft: `4px solid ${offsettable > 0 ? '#E8A838' : locked ? '#DC2626' : '#0F766E'}`,
                    borderRadius: 18,
                    padding: 15,
                    display: 'grid',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <CapRing pct={pct} color={locked ? '#DC2626' : pct >= 70 ? '#D97706' : '#0F766E'} label="Cap" />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <strong style={{ fontSize: 15, color: '#0B3F36', display: 'block' }}>{b.name}</strong>
                      <div style={{ fontSize: 12.5, color: '#566B6B', marginTop: 2 }}>
                        Online <strong style={{ color: '#065F46' }}>{money(onlinePayable)}</strong> · Cash Due{' '}
                        <strong style={{ color: cashDue > 0 ? '#B45309' : '#065F46' }}>{money(cashDue)}</strong>
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#566B6B' }}>
                      Net:{' '}
                      <strong style={{ color: netPos >= 0 ? '#065F46' : '#B91C1C' }}>
                        {netPos >= 0 ? `Yamu pays ${money(netPos)}` : `Driver owes ${money(Math.abs(netPos))}`}
                      </strong>
                    </span>
                    {offsettable > 0 ? (
                      <button type="button" className="primary" disabled={busy} onClick={() => void autoOffset(b.driverId, b.name, offsettable)}>
                        Auto-Offset {money(offsettable)}
                      </button>
                    ) : (
                      <span
                        style={{
                          padding: '4px 11px',
                          borderRadius: 99,
                          fontSize: 11.5,
                          fontWeight: 700,
                          background: netPos >= 0 ? '#D1FAE5' : '#FEE2E2',
                          color: netPos >= 0 ? '#065F46' : '#991B1B',
                        }}
                      >
                        {cashDue === 0 && onlinePayable === 0 ? 'Balanced' : netPos >= 0 ? 'Ready for Payout' : 'Collect Commission'}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* TAB 3: Commission Rates */}
      {data && tab === 'rates' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,260px),1fr))', gap: 14 }}>
          {data.rates.map(r => (
            <form
              key={r.code + ':' + r.bps}
              className="surface finance-card"
              style={{ borderTop: '4px solid #0B3F36', borderRadius: 20, padding: 16, display: 'grid', gap: 12 }}
              onSubmit={e => {
                e.preventDefault();
                const values = new FormData(e.currentTarget);
                void load({ action: 'rate', code: r.code, bps: Math.round(Number(values.get('rate')) * 100) }, `Updated ${r.name} commission to ${values.get('rate')}%.`);
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h3 style={{ margin: 0, color: '#0B3F36' }}>{r.name}</h3>
                  <small style={{ color: '#566B6B' }}>code: <code>{r.code}</code></small>
                </div>
                <span style={{ background: '#FEF3C7', color: '#92400E', padding: '4px 12px', borderRadius: 99, fontWeight: 800, fontSize: 14 }}>
                  {(r.bps / 100).toFixed(1)}%
                </span>
              </div>
              <label>
                Commission Rate (%)
                <input name="rate" type="number" required min="0" max="100" step="0.1" defaultValue={r.bps / 100} />
              </label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {RATE_PRESETS.map(p => (
                  <button
                    key={p}
                    type="button"
                    className={Math.round(r.bps / 100) === p ? 'primary' : 'secondary'}
                    disabled={busy}
                    style={{ padding: '4px 10px', minHeight: 32, fontSize: 12 }}
                    onClick={() => void load({ action: 'rate', code: r.code, bps: p * 100 }, `Set ${r.name} commission to ${p}%.`)}
                  >
                    {p}%
                  </button>
                ))}
              </div>
              <button className="primary" disabled={busy}>Save Rate</button>
            </form>
          ))}
        </div>
      )}

      {/* TAB 4: Transactions & Rate History */}
      {data && tab === 'history' && (
        <div className="finance-history">
          <section className="surface finance-card" style={{ borderRadius: 20, padding: 18 }}>
            <h3 style={{ margin: '0 0 10px', color: '#0B3F36' }}>Recent Ledger Transactions</h3>
            {!data.entries.length && <p className="empty">No transactions recorded.</p>}
            {data.entries.map(e => (
              <div className="finance-history-row" key={e.id}>
                <span>
                  <strong style={{ color: '#0B3F36' }}>{allBalances.find(b => b.driverId === e.driverId)?.name ?? 'Driver'}</strong>
                  <small>
                    <span
                      style={{
                        display: 'inline-block',
                        padding: '1px 7px',
                        borderRadius: 99,
                        fontSize: 10.5,
                        fontWeight: 700,
                        marginRight: 6,
                        background: e.kind === 'settlement' ? '#D1FAE5' : e.kind === 'payout' ? '#E0F2FE' : '#FEF3C7',
                        color: e.kind === 'settlement' ? '#065F46' : e.kind === 'payout' ? '#075985' : '#92400E',
                      }}
                    >
                      {e.kind === 'payout' ? 'Payout' : e.kind === 'settlement' ? 'Settlement' : 'Adjustment'}
                    </span>
                    {e.reference}
                  </small>
                  <small>{new Date(e.createdAt).toLocaleString()}</small>
                </span>
                <strong style={{ color: e.amountMinor < 0 ? '#065F46' : '#0B3F36' }}>{money(e.amountMinor)}</strong>
              </div>
            ))}
          </section>
          <section className="surface finance-card" style={{ borderRadius: 20, padding: 18 }}>
            <h3 style={{ margin: '0 0 10px', color: '#0B3F36' }}>Commission Rate History</h3>
            {!data.changes.length && <p className="empty">No rate changes recorded.</p>}
            {data.changes.map((c, i) => (
              <div className="finance-history-row" key={i}>
                <span>
                  <strong style={{ color: '#0B3F36' }}>{data.rates.find(rate => rate.code === c.code)?.name ?? c.code}</strong>
                  <small>{new Date(c.createdAt).toLocaleString()}</small>
                </span>
                <strong style={{ color: '#B45309' }}>{c.previousBps / 100}% → {c.newBps / 100}%</strong>
              </div>
            ))}
          </section>
        </div>
      )}
    </section>
  );
}
