import { useState } from 'react';

type Policy = { enabled: boolean; days: number; saved: number; recent: number };
type Request = <T>(path: string, body?: object) => Promise<T>;

export function PlaceSettings({ request }: { request: Request }) {
  const [data, setData] = useState<Policy>();
  const [enabled, setEnabled] = useState(false);
  const [days, setDays] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function load(save = false) {
    if (busy) return;
    if (save && data && +days < data.days &&
        !window.confirm('Shortening retention removes older recent destinations for all riders. Continue?')) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const result = await request<Policy>('admin/places',save ? {enabled,days:Number(days)} : undefined);
      setData(result);
      setEnabled(result.enabled);
      setDays(String(result.days));
      if (save) setMessage('Place settings saved.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not update settings.'); }
    finally { setBusy(false); }
  }
  return <details className="surface matching" onToggle={e=>{ if (e.currentTarget.open) void load(); }}>
    <summary>Saved places &amp; recent destinations</summary>
    {data && <form className="map-rate place-policy" onSubmit={e=>{e.preventDefault();void load(true);}}>
      <p>{data.saved} saved places · {data.recent} recent destinations across all riders</p>
      <label><input type="checkbox" checked={enabled} disabled={busy} onChange={e=>setEnabled(e.target.checked)} /> Enable map shortcuts</label>
      <p>When paused, riders can still remove places. New map bookings stop adding recent destinations.</p>
      <label>Keep recent destinations for up to this many days
        <input type="number" min={0} max={90} required step={1} value={days} disabled={busy} onChange={e=>setDays(e.target.value)} />
      </label>
      <p>Use 0 to clear and disable recent destinations. Saved places and ride history stay intact. Increasing the limit applies to future bookings.</p>
      <button type="submit" className="primary" disabled={busy || !days}>Save settings</button>
    </form>}
    {busy && <p role="status">Updating…</p>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert" className="error">{error} <button className="secondary" onClick={()=>void load()}>Retry</button></p>}
  </details>;
}
