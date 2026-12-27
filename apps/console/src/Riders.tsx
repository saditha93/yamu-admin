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

const currency = new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 2 });
const when = new Intl.DateTimeFormat('en-LK', { timeZone: 'Asia/Colombo', dateStyle: 'medium', timeStyle: 'short' });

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

  useEffect(() => {
    void load();
  }, []);

  async function toggleStatus(rider: RiderRow) {
    if (reason.trim().length < 3) return;
    setBusy(true);
    setError('');
    try {
      await request(`admin/riders/${rider.id}/status`, { enabled: !rider.enabled, reason: reason.trim() });
      setEditingId(undefined);
      setReason('');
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
      setNotice(`Credited ${currency.format(minor / 100)} to ${rider.displayName}'s Yamu Wallet.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update rider wallet.');
      setBusy(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const shown = (rows ?? []).filter(r => {
    if (filter === 'active' && !r.enabled) return false;
    if (filter === 'suspended' && r.enabled) return false;
    return !needle || r.displayName.toLowerCase().includes(needle) || r.id.toLowerCase().includes(needle);
  });

  const activeCount = (rows ?? []).filter(r => r.enabled).length;
  const suspendedCount = (rows ?? []).filter(r => !r.enabled).length;

  return (
    <section className="surface matching" aria-label="Riders directory">
      <div className="panel-head">
        <div>
          <h2>Riders CRM</h2>
          <small className="queue-subtotal">
            {rows ? `${rows.length} riders · ${activeCount} active · ${suspendedCount} suspended` : 'Loading directory…'}
          </small>
        </div>
        <button type="button" className="secondary" disabled={busy} onClick={() => void load()}>
          {busy ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="audit-controls">
        <div className="filters" role="group" aria-label="Filter riders by status">
          {(['all', 'active', 'suspended'] as const).map(state => (
            <button key={state} type="button" aria-pressed={filter === state} onClick={() => setFilter(state)}>
              {state === 'all' ? 'All' : state.charAt(0).toUpperCase() + state.slice(1)}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={query}
          placeholder="Search rider name or ID"
          onChange={e => setQuery(e.target.value)}
        />
      </div>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}

      {!rows && !error ? (
        <div className="dashboard-loading" role="status"><span aria-hidden="true" /><p>Loading riders…</p></div>
      ) : !shown.length ? (
        <p className="empty">No riders match this filter.</p>
      ) : (
        <ul className="audit-list">
          {shown.map(rider => (
            <li key={rider.id} className="rider-crm-row">
              <div className="rider-crm-main">
                <span className="verification-avatar" aria-hidden="true">
                  {rider.displayName
                    .trim()
                    .split(/\s+/)
                    .slice(0, 2)
                    .map(w => w[0])
                    .join('')
                    .toUpperCase() || 'R'}
                </span>
                <div className="rider-crm-identity">
                  <strong>{rider.displayName}</strong>
                  <small>
                    {rider.completedRides} completed · {rider.cancelledRides} cancelled ·{' '}
                    {currency.format(Number(rider.spendMinor) / 100)} ·{' '}
                    Wallet {currency.format((rider.walletBalanceMinor ?? 0) / 100)}
                    {rider.lastRideAt ? ` · Last active ${when.format(new Date(rider.lastRideAt))}` : ' · No rides yet'}
                  </small>
                </div>
                <span className={'status ' + (rider.enabled ? 'completed' : 'cancelled')}>
                  {rider.enabled ? 'Active' : 'Suspended'}
                </span>
                {canManage && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => {
                        setWalletId(walletId === rider.id ? undefined : rider.id);
                        setEditingId(undefined);
                        setWalletNote('');
                      }}
                    >
                      {walletId === rider.id ? 'Close wallet' : 'Wallet +LKR'}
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
                <div className="rider-crm-action">
                  <select value={walletKind} onChange={e => setWalletKind(e.target.value as 'topup' | 'refund' | 'adjustment')}>
                    <option value="topup">Top-up</option>
                    <option value="refund">Ride refund</option>
                    <option value="adjustment">Adjustment</option>
                  </select>
                  <input
                    type="number"
                    step="1"
                    value={walletAmount}
                    placeholder="Amount (LKR)"
                    onChange={e => setWalletAmount(e.target.value)}
                    style={{ maxWidth: 120 }}
                  />
                  <input
                    value={walletNote}
                    placeholder="Reason / receipt note (min 2 chars)"
                    maxLength={200}
                    onChange={e => setWalletNote(e.target.value)}
                  />
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !Number(walletAmount) || walletNote.trim().length < 2}
                    onClick={() => void creditWallet(rider)}
                  >
                    Apply credit
                  </button>
                </div>
              )}
              {editingId === rider.id && (
                <div className="rider-crm-action">
                  <input
                    value={reason}
                    placeholder={rider.enabled ? 'Reason for suspending rider (min 3 chars)' : 'Reason for restoring rider'}
                    maxLength={200}
                    onChange={e => setReason(e.target.value)}
                  />
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || reason.trim().length < 3}
                    onClick={() => void toggleStatus(rider)}
                  >
                    Confirm {rider.enabled ? 'suspend' : 'restore'}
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
