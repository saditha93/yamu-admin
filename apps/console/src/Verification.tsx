import { useEffect, useState } from 'react';

type Application = {
  driverId: string; revision: string; account: string; categoryName?: string; fullName: string; vehicle: string;
  plate: string; colour: string; licenceUntil: string; insuranceUntil: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'suspended'; reason: string | null;
};
type Request = <T>(path: string, body?: object) => Promise<T>;
const docs = { licence: 'Driving licence', registration: 'Vehicle registration', insurance: 'Insurance certificate' };
type Kind = keyof typeof docs;
const root = 'admin/verifications';
const message = (error: unknown) => error instanceof Error ? error.message : 'Please retry.';

export function Verification({ request, onChange, embedded=false }: { request: Request; onChange: () => void; embedded?:boolean }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Application[]>([]);
  const [selected, select] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const row = rows.find(item => item.revision === selected);
  async function refresh(result = '') {
    setBusy(true);
    setNotice(result);
    select('');
    setError('');
    setRows([]);
    try { setRows(await request<Application[]>(root)); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  useEffect(()=>{if(embedded)void refresh();},[embedded]);
  const content=<>
      <div>
        <strong>{busy ? 'Loading applications…' : rows.filter(r => r.status === 'pending').length + ' awaiting review'}</strong>
        <button className="secondary" disabled={busy} onClick={() => void refresh()}>Refresh applications</button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {!busy && !error && !rows.length && <p>No applications yet. Drivers submit their documents from the Driver app.</p>}
      {!!rows.length && <section className="reviews">
        <div className="trip-list" aria-label="Applications">
          {rows.map(item => <button key={item.revision} aria-pressed={selected === item.revision}
            onClick={() => { select(item.revision); setNotice(''); }}>
            <span><strong>{item.fullName}</strong><br />{item.plate}</span><span>{item.status}</span>
          </button>)}
        </div>
        {row ? <Review key={row.revision} row={row} request={request}
          done={result => { onChange(); void refresh(result); }} /> : <p>Select an application to inspect its documents.</p>}
      </section>}
  </>;
  if(embedded)return <div className="surface matching">{content}</div>;
  return <details className="surface matching" onToggle={event=>{
    setOpen(event.currentTarget.open);
    if(event.currentTarget.open)void refresh();
    else select('');
  }}>
    <summary>Driver &amp; vehicle verification</summary>
    {open&&content}
  </details>;
}

function Review({ row, request, done }: { row: Application; request: Request; done: (result: string) => void }) {
  const [checked, setChecked] = useState<Kind[]>([]);
  const [photo, setPhoto] = useState<{ kind: Kind; src: string }>();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function view(kind: Kind) {
    setBusy(true);
    setError('');
    setPhoto(undefined);
    try {
      const result = await request<{photo:string}>(root + '/' + row.revision + '/' + kind);
      setPhoto({ kind, src: 'data:image/jpeg;base64,' + result.photo });
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  async function decide(action: 'approved' | 'rejected' | 'suspended' | 'pending') {
    setBusy(true);
    setError('');
    try {
      await request(root, { action, revision: row.revision, reason: action === 'approved' ? '' : reason, checked });
      done(row.fullName + ' · ' + row.plate + ' · ' + action);
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  const pending = row.status === 'pending';
  return <article>
    <h2>{row.fullName} · {row.plate}</h2>
    <p>Account · {row.account}<br />{row.colour} {row.vehicle}</p>
    {row.categoryName&&<p>Vehicle class · {row.categoryName}</p>}
    <p>Licence expires {row.licenceUntil} · Insurance expires {row.insuranceUntil}</p>
    {row.reason && <p>Last note · {row.reason}</p>}
    <div className="review-actions">
      {(Object.keys(docs) as Kind[]).map(kind => <button key={kind} disabled={busy}
        className={photo?.kind === kind ? 'primary' : 'secondary'} onClick={() => void view(kind)}>
        {checked.includes(kind) && '✓ '}{docs[kind]}
      </button>)}
    </div>
    {photo && <>
      <img src={photo.src} alt={docs[photo.kind]} />
      {pending && <label><input type="checkbox" checked={checked.includes(photo.kind)}
        onChange={e => setChecked(e.target.checked ? [...checked, photo.kind] : checked.filter(k => k !== photo.kind))} />
        I checked the {docs[photo.kind].toLowerCase()} against the details above</label>}
    </>}
    {error && <p role="alert" className="error">{error}</p>}
    {['pending','approved','suspended'].includes(row.status) ?
      <><label>Reason shown to the driver for corrections, suspension or reopening
        <input value={reason} maxLength={300} onChange={e => setReason(e.target.value)} /></label>
        <div className="review-actions">
          {pending && <button className="primary" disabled={busy || checked.length !== 3}
            onClick={() => void decide('approved')}>Approve driver &amp; vehicle ({checked.length}/3)</button>}
          <button className="secondary" disabled={busy || reason.trim().length < 3}
            onClick={() => void decide(pending ? 'rejected' : row.status === 'approved' ? 'suspended' : 'pending')}>
            {pending ? 'Request corrections' : row.status === 'approved' ? 'Suspend approval' : 'Reopen for review'}
          </button>
        </div></> : <p>Waiting for the driver to submit updated documents.</p>}
  </article>;
}
