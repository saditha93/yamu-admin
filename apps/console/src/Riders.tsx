import { useEffect, useState } from 'react';

type RiderRow = {
  id: string;
  displayName: string;
  enabled: boolean;
  totalRides: number;
  completedRides: number;
  cancelledRides: number;
  spendMinor: string;
  walletBalanceMinor?: number;
  lastRideAt: string | null;
};

type Request = <T>(path: string, body?: object) => Promise<T>;

const currency = new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 0 });
const when = new Intl.DateTimeFormat('en-LK', { timeZone: 'Asia/Colombo', dateStyle: 'medium', timeStyle: 'short' });
const WALLET_PRESETS = [250, 500, 1000, 2500];

export function Riders({ request, canManage }: { request: Request; canManage: boolean }) {
  const [rows, setRows] = useState<RiderRow[]>();
  const [filter, setFilter] = useState<'all' | 'active' | 'suspended'>('all');
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string>();
  const [walletId, setWalletId] = useState<string>();
  const [walletAmount, setWalletAmount] = useState('500');
  const [walletKind, setWalletKind] = useState<'topup' | 'refund' | 'adjustment'>('topup');
  const [walletNote, setWalletNote] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function load() {
    setBusy(true);
    setError('');
    try {
      setRows(await request<RiderRow[]>('admin/riders'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load riders.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function toggleStatus(rider: RiderRow) {
    if (reason.trim().length < 3) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await request(`admin/riders/${rider.id}/status`, { enabled: !rider.enabled, reason: reason.trim() });
      setEditingId(undefined);
      setReason('');
      setNotice(`${rider.displayName} ${rider.enabled ? 'suspended' : 'restored'}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update rider status.');
      setBusy(false);
    }
  }

  async function creditWallet(rider: RiderRow) {
    const minor = Math.round(Number(walletAmount) * 100);
    if (!minor || walletNote.trim().length < 2) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await request(`admin/riders/${rider.id}/wallet`, {
        kind: walletKind,
        amountMinor: minor,
        note: walletNote.trim(),
      });
      setWalletId(undefined);
      setWalletNote('');
      setNotice(`Applied ${currency.format(minor / 100)} (${walletKind}) to ${rider.displayName}'s Yamu Wallet.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update rider wallet.');
      setBusy(false);
    }
  }

  function exportCsv() {
    if (!rows) return;
    const csvRows = [
      ['Rider Name', 'Status', 'Completed Rides', 'Cancelled Rides', 'Completed fares LKR', 'Wallet Balance LKR', 'Last Active'],
      ...rows.map(r => [
        r.displayName,
        r.enabled ? 'Active' : 'Suspended',
        String(r.completedRides),
        String(r.cancelledRides),
        (Number(r.spendMinor) / 100).toFixed(2),
        ((r.walletBalanceMinor ?? 0) / 100).toFixed(2),
        r.lastRideAt ? new Date(r.lastRideAt).toISOString() : '',
      ]),
    ];
    const csv = csvRows.map(r => r.map(v => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `yamu-riders-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const all = rows ?? [];
  const activeCount = all.filter(r => r.enabled).length;
  const suspendedCount = all.filter(r => !r.enabled).length;
  const totalSpend = all.reduce((s, r) => s + Number(r.spendMinor), 0);
  const totalWallet = all.reduce((s, r) => s + (r.walletBalanceMinor ?? 0), 0);

  const needle = query.trim().toLowerCase();
  const shown = all.filter(r => {
    if (filter === 'active' && !r.enabled) return false;
    if (filter === 'suspended' && r.enabled) return false;
    return !needle || r.displayName.toLowerCase().includes(needle) || r.id.toLowerCase().includes(needle);
  });

  return (
    <section className="surface matching" aria-label="Riders directory" style={{ display: 'grid', gap: 16 }}>
      <div className="panel-head" style={{ alignItems: 'center' }}>
        <div>
          <h2 style={{ margin: '0 0 4px', color: '#0F3D3E' }}>Riders CRM &amp; Wallet Management</h2>
          <small className="queue-subtotal">View rider activity, issue instant Yamu Wallet credits or refunds, and manage account status</small>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="secondary" disabled={!rows || busy} onClick={exportCsv}>Export CSV</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void load()}>
            {busy ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 10 }}>
        <div style={{ background: '#FBF8F3', border: '1px solid #E5DFD3', borderRadius: 12, padding: '12px 14px' }}>
          <div style={{ fontSize: 12, color: '#526666' }}>Total Riders</div>
          <div style={{ fontSize: 22, fontWeight: 800, color: '#0F3D3E' }}>{rows ? all.length : '—'}</div>
        </div>
        <div style={{ background: '#E4F3EB', border: '1px solid #A7F3D0', borderRadius: 12, padding: '12px 14px' }}>
          <div style={{ fontSize: 12, color: '#065F46' }}>Active / Suspended</div>
          <div style={{ fontSize: 22, fontWeight: 800, color: '#065F46' }}>{rows ? `${activeCount} / ${suspendedCount}` : '—'}</div>
        </div>
        <div style={{ background: '#FBF8F3', border: '1px solid #E5DFD3', borderRadius: 12, padding: '12px 14px' }}>
          <div style={{ fontSize: 12, color: '#526666' }}>Completed fares</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#0F3D3E' }}>{rows ? currency.format(totalSpend / 100) : '—'}</div>
        </div>
        <div style={{ background: '#FEF3C7', border: '1px solid #F59E0B', borderRadius: 12, padding: '12px 14px' }}>
          <div style={{ fontSize: 12, color: '#92400E' }}>Total Wallet Balance</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#92400E' }}>{rows ? currency.format(totalWallet / 100) : '—'}</div>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'center' }}>
        <div className="filters" role="group" aria-label="Filter riders by status" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {([
            ['all', `All (${all.length})`],
            ['active', `Active (${activeCount})`],
            ['suspended', `Suspended (${suspendedCount})`],
          ] as const).map(([state, label]) => {
            const active = filter === state;
            return (
              <button
                key={state}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(state)}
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
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', width: 'clamp(220px, 30vw, 340px)', maxWidth: '100%' }}>
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#526666" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ position: 'absolute', left: 11, pointerEvents: 'none' }}><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
          <input
            type="search"
            value={query}
            placeholder="Search rider name or ID…"
            onChange={e => setQuery(e.target.value)}
            style={{ width: '100%', padding: '7px 28px 7px 34px', borderRadius: 10, border: '1.5px solid #E5DFD3', background: '#FBF8F3', fontSize: 13.5 }}
          />
          {!!query && <button type="button" onClick={() => setQuery('')} style={{ position: 'absolute', right: 8, border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16, color: '#526666' }}>×</button>}
        </div>
      </div>

      {error && <p role="alert" className="error" style={{ margin: 0 }}>{error}</p>}
      {notice && <p role="status" style={{ margin: 0, padding: '10px 14px', borderRadius: 10, background: '#E4F3EB', color: '#0F3D3E', fontWeight: 700 }}>{notice}</p>}

      {!rows && !error ? (
        <div className="dashboard-loading" role="status"><span aria-hidden="true" /><p>Loading riders…</p></div>
      ) : !shown.length ? (
        <p className="empty">No riders match this filter.</p>
      ) : (
        <ul className="audit-list" style={{ display: 'grid', gap: 10, padding: 0, margin: 0, listStyle: 'none' }}>
          {shown.map(rider => (
            <li key={rider.id} style={{ background: '#FBF8F3', border: '1px solid #E5DFD3', borderLeft: `4px solid ${rider.enabled ? '#0F766E' : '#DC2626'}`, borderRadius: 12, padding: 14, display: 'grid', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 220, flex: 1 }}>
                  <span className="verification-avatar" aria-hidden="true">
                    {rider.displayName.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || 'R'}
                  </span>
                  <div style={{ display: 'grid', gap: 3 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ color: '#0F3D3E', fontSize: 15 }}>{rider.displayName}</strong>
                      <span style={{ padding: '2px 8px', borderRadius: 99, fontSize: 11, fontWeight: 700, background: rider.enabled ? '#D1FAE5' : '#FEE2E2', color: rider.enabled ? '#065F46' : '#991B1B' }}>
                        {rider.enabled ? 'Active' : 'Suspended'}
                      </span>
                      <span style={{ padding: '2px 8px', borderRadius: 99, fontSize: 11, fontWeight: 700, background: '#FEF3C7', color: '#92400E' }}>
                        Wallet: {currency.format((rider.walletBalanceMinor ?? 0) / 100)}
                      </span>
                    </div>
                    <small style={{ color: '#526666' }}>
                      {rider.completedRides} completed · {rider.cancelledRides} cancelled · Fares {currency.format(Number(rider.spendMinor) / 100)}
                      {rider.lastRideAt ? ` · Last active ${when.format(new Date(rider.lastRideAt))}` : ' · No rides yet'}
                    </small>
                  </div>
                </div>
                {canManage && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className={walletId === rider.id ? 'primary' : 'secondary'}
                      disabled={busy}
                      onClick={() => {
                        setWalletId(walletId === rider.id ? undefined : rider.id);
                        setEditingId(undefined);
                        setWalletNote('');
                      }}
                    >
                      {walletId === rider.id ? 'Close Wallet' : 'Wallet +LKR'}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => {
                        setEditingId(editingId === rider.id ? undefined : rider.id);
                        setWalletId(undefined);
                        setReason('');
                      }}
                    >
                      {editingId === rider.id ? 'Cancel' : rider.enabled ? 'Suspend' : 'Restore'}
                    </button>
                  </div>
                )}
              </div>

              {walletId === rider.id && (
                <div style={{ background: '#fff', border: '1px solid #E5DFD3', borderRadius: 10, padding: 12, display: 'grid', gap: 10 }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: '#526666' }}>Quick LKR:</span>
                    {WALLET_PRESETS.map(amt => (
                      <button key={amt} type="button" className="secondary" style={{ padding: '3px 9px', fontSize: 12 }} onClick={() => setWalletAmount(String(amt))}>
                        +LKR {amt}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 8 }}>
                    <select value={walletKind} onChange={e => setWalletKind(e.target.value as 'topup' | 'refund' | 'adjustment')}>
                      <option value="topup">Wallet Top-up</option>
                      <option value="refund">Ride Refund</option>
                      <option value="adjustment">Manual Adjustment</option>
                    </select>
                    <input type="number" step="1" value={walletAmount} placeholder="Amount (LKR)" onChange={e => setWalletAmount(e.target.value)} />
                    <input value={walletNote} placeholder="Reason / receipt note" maxLength={200} onChange={e => setWalletNote(e.target.value)} />
                    <button type="button" className="primary" disabled={busy || !Number(walletAmount) || walletNote.trim().length < 2} onClick={() => void creditWallet(rider)}>
                      Apply Credit
                    </button>
                  </div>
                </div>
              )}

              {editingId === rider.id && (
                <div style={{ background: '#fff', border: '1px solid #E5DFD3', borderRadius: 10, padding: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    style={{ flex: 1, minWidth: 220 }}
                    value={reason}
                    placeholder={rider.enabled ? 'Reason for suspending rider (min 3 chars)' : 'Reason for restoring rider'}
                    maxLength={200}
                    onChange={e => setReason(e.target.value)}
                  />
                  <button type="button" className="primary" disabled={busy || reason.trim().length < 3} onClick={() => void toggleStatus(rider)}>
                    Confirm {rider.enabled ? 'Suspend' : 'Restore'}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
