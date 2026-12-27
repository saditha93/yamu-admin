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

  async function submitPayout(e: FormEvent<HTMLFormElement>, driverId: string) {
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
      setStatus(`Payout recorded (${money(amountMinor)} · ${reference}).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record payout.');
      setBusy(false);
    }
  }

  const totalPayable = data?.drivers.reduce((sum, d) => sum + Number(d.payableMinor), 0) ?? 0;
  const totalPaid = data?.drivers.reduce((sum, d) => sum + Number(d.paidMinor), 0) ?? 0;

  return (
    <section className="surface matching" aria-label="Driver online-ride payouts">
      <div className="panel-head">
        <div>
          <h2>Driver Online-Ride Payout Runs</h2>
          <small className="queue-subtotal">
            {data
              ? `${data.drivers.length} drivers · Payable ${money(totalPayable)} · Paid ${money(totalPaid)}`
              : 'Loading online-ride balances…'}
          </small>
        </div>
        <button type="button" className="secondary" disabled={busy} onClick={() => void load()}>
          {busy ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && <p role="alert" className="error">{error}</p>}
      {status && <p role="status">{status}</p>}

      {!data && !error ? (
        <div className="dashboard-loading" role="status"><span aria-hidden="true" /><p>Loading online-ride balances…</p></div>
      ) : data && data.drivers.length === 0 ? (
        <p className="empty">No completed online-paid (Card/PayPal or Wallet) driver balances yet.</p>
      ) : (
        <div className="finance-balance-list">
          {data?.drivers.map(d => {
            const payable = Number(d.payableMinor);
            return (
              <div key={d.driverId} className="finance-balance">
                <div className="finance-toolbar">
                  <div>
                    <h3>{d.driverName} {d.plate ? `· ${d.plate}` : ''}</h3>
                    <p>
                      {d.payoutCard ? `Registered card: ${d.payoutCard} · ` : 'No payout card registered · '}
                      {d.onlineTrips} online rides · Gross {money(Number(d.grossMinor))} · Paid {money(Number(d.paidMinor))} ·{' '}
                      <strong>Payable {money(payable)}</strong>
                    </p>
                  </div>
                  <button
                    type="button"
                    className={payable > 0 ? 'primary' : 'secondary'}
                    disabled={busy}
                    onClick={() => setPayingId(payingId === d.driverId ? '' : d.driverId)}
                  >
                    {payingId === d.driverId ? 'Close' : 'Record payout'}
                  </button>
                </div>
                {payingId === d.driverId && (
                  <form className="finance-card finance-entry-form" onSubmit={e => void submitPayout(e, d.driverId)}>
                    <label>
                      Payout amount (LKR)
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
                      Bank / CEFTS reference
                      <input name="reference" placeholder="BOC-CEFTS-2026-001" required minLength={2} maxLength={120} />
                    </label>
                    <button type="submit" className="primary" disabled={busy}>Confirm payout</button>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}

      {data && data.history.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <h3>Recent payout history</h3>
          <div className="finance-history">
            {data.history.map(h => (
              <div className="finance-history-row" key={h.id}>
                <span>
                  <strong>{h.driverName}</strong>
                  <small>{h.reference} · by {h.actorName}</small>
                  <small>{new Date(h.paidAt).toLocaleString()}</small>
                </span>
                <strong>{money(h.amountMinor)}</strong>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
