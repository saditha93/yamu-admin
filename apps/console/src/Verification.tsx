import { useEffect, useState } from 'react';
import {icons} from './heritageAssets';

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
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState<Application['status']|'all'>('all');
  const [page,setPage]=useState(1);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const filtered=rows.filter(item=>(filter==='all'||item.status===filter)&&[item.fullName,item.plate,item.vehicle,item.categoryName??''].some(value=>value.toLowerCase().includes(query.trim().toLowerCase())));
  const pageCount=Math.max(1,Math.ceil(filtered.length/10));
  const currentPage=Math.min(page,pageCount);
  const visible=filtered.slice((currentPage-1)*10,currentPage*10);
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
      <div className="verification-toolbar">
        <div><h2>Driver onboarding queue</h2><span className="status requested">{rows.filter(r=>r.status==='pending').length} awaiting review</span></div>
        <button className="secondary admin-icon-button" aria-label="Refresh applications" title="Refresh applications" disabled={busy} onClick={()=>void refresh()}>
          <span className="heritage-icon" aria-hidden="true" dangerouslySetInnerHTML={{__html:icons.refresh}}/>
        </button>
      </div>
      <div className="verification-filters">
        <label>Search drivers<input type="search" placeholder="Name, plate or vehicle" value={query} onChange={event=>{setQuery(event.target.value);setPage(1);}}/></label>
        <label>Review status<select value={filter} onChange={event=>{setFilter(event.target.value as typeof filter);setPage(1);select('');}}>
          {(['all','pending','approved','rejected','expired','suspended'] as const).map(value=><option key={value} value={value}>{value==='all'?'All applications':value[0].toUpperCase()+value.slice(1)}</option>)}
        </select></label>
      </div>
      {busy&&<div className="dashboard-loading" role="status"><span aria-hidden="true"/>Loading applications…</div>}
      {notice && <p role="status">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {!busy && !error && !rows.length && <p>No applications yet. Drivers submit their documents from the Driver app.</p>}
      {!!rows.length && <section className="reviews">
        <div>
          <div className="verification-queue" aria-label="Applications">
            {visible.map(item=><button type="button" key={item.revision} aria-pressed={selected===item.revision}
              onClick={()=>{select(item.revision);setNotice('');}}>
              <span className="verification-avatar">{item.fullName.trim().split(/\s+/).slice(0,2).map(word=>word[0]).join('').toUpperCase()}</span>
              <span className="verification-identity"><strong>{item.fullName}</strong><small>{item.plate} · {item.vehicle}</small></span>
              <span className={'status '+(item.status==='pending'?'requested':item.status==='approved'?'':'cancelled')}>{item.status}</span>
            </button>)}
          </div>
          {!visible.length&&<p className="empty">No matching applications.</p>}
          {filtered.length>10&&<nav className="queue-pages" aria-label="Application pages">
            <span>Page {currentPage} of {pageCount}</span>
            <div><button className="secondary" disabled={currentPage===1} onClick={()=>setPage(currentPage-1)}>Previous</button>
              <button className="secondary" disabled={currentPage===pageCount} onClick={()=>setPage(currentPage+1)}>Next</button></div>
          </nav>}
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
  const [driverPhotos, setDriverPhotos] = useState<{ profilePhoto: string | null; vehiclePhoto: string | null }>({ profilePhoto: null, vehiclePhoto: null });
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void request<{ profilePhoto: string | null; vehiclePhoto: string | null }>('admin/drivers/' + row.driverId + '/photos')
      .then(res => { if (active && res) setDriverPhotos(res); })
      .catch(() => {});
    return () => { active = false; };
  }, [row.driverId, request]);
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
    <div className="verification-toolbar"><h2>{row.fullName}</h2><span className={'status '+(row.status==='approved'?'':row.status==='pending'?'requested':'cancelled')}>{row.status}</span></div>
    {(driverPhotos.profilePhoto || driverPhotos.vehiclePhoto) && (
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', margin: '10px 0' }}>
        {driverPhotos.profilePhoto && (
          <img
            src={'data:image/jpeg;base64,' + driverPhotos.profilePhoto}
            alt={row.fullName + ' portrait'}
            style={{ width: 72, height: 72, borderRadius: '50%', objectFit: 'cover', border: '2px solid var(--amber)' }}
          />
        )}
        {driverPhotos.vehiclePhoto && (
          <img
            src={'data:image/jpeg;base64,' + driverPhotos.vehiclePhoto}
            alt={row.vehicle + ' photo'}
            style={{ width: 168, height: 96, borderRadius: 12, objectFit: 'cover', border: '1px solid var(--border)' }}
          />
        )}
      </div>
    )}
    <p>{row.plate} · {row.colour} {row.vehicle}</p>
    {row.categoryName&&<p>Vehicle class · {row.categoryName}</p>}
    <p>Licence expires {row.licenceUntil} · Insurance expires {row.insuranceUntil}</p>
    {row.reason && <p>Last note · {row.reason}</p>}
    <div className="review-actions">
      {(Object.keys(docs) as Kind[]).map(kind => <button key={kind} disabled={busy}
        className={photo?.kind === kind ? 'primary' : 'secondary'} onClick={() => void view(kind)}>
        <span className="heritage-icon" aria-hidden="true" dangerouslySetInnerHTML={{__html:icons[checked.includes(kind)?'check':'fileCheck']}}/> {docs[kind]}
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
