import { useEffect, useState } from 'react';

type List = 'active' | 'resolved' | 'reviews';
type Item = {
  id: string; tripId: string; createdAt: string; category: string; name: string; reporter: string;
  driver: string; owner?: string; mine?: boolean; status: string; details: string; reply?: string;
  resolvedAt?: string; stars?: number; comment?: string;
};
interface Page { items: Item[]; next: string | null }
type Request = <T>(path: string, body: object) => Promise<T>;
const labels = { active: 'Open cases', resolved: 'Resolved', reviews: 'Driver reviews' };
const date = new Intl.DateTimeFormat('en-LK', {timeZone:'Asia/Colombo',dateStyle:'medium',timeStyle:'short'});

function Inbox({ request }: { request: Request }) {
  const [list, setList] = useState<List>('active');
  const [page, setPage] = useState<Page>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [drafts, setDrafts] = useState<Record<string,string>>({});

  async function load(nextList: List, before?: string, change?: {id:string; action:'claim'|'resolve'; reply?:string}) {
    setPending(true);
    setError('');
    setNotice('');
    try {
      if (change) {
        await request('admin/support', change);
        setNotice(change.action === 'claim' ? 'Case assigned to you.' : 'Case resolved. Your reply is visible in ride history.');
      }
      const data = await request<Page>('admin/feedback', { list: nextList, before });
      setList(nextList);
      setPage({ ...data, items: before && page ? [...page.items, ...data.items] : data.items });
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not refresh support.'); }
    finally { setPending(false); }
  }
  useEffect(() => { void load('active'); }, []);
  return <section className="support-list">
    <div className="filters">
      {(Object.keys(labels) as List[]).map(key =>
        <button key={key} disabled={pending} aria-pressed={list===key} onClick={() => void load(key)}>{labels[key]}</button>)}
      <button className="secondary" disabled={pending} onClick={() => void load(list)}>Refresh</button>
    </div>
    {pending && <p role="status">Updating…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {page && !page.items.length && <p>No entries in this view.</p>}
    {page?.items.map(item => <article key={item.id}>
      <small>{date.format(new Date(item.createdAt))} · Ride #{item.tripId.slice(0,12).toUpperCase()}</small>
      {list === 'reviews' ? <>
        <h3>{item.driver} · {item.stars}/5</h3>
        <p>{item.comment || 'Rating only'}</p>
      </> : <>
        <h3>{item.category} · {item.status}</h3>
        <p>{item.name} ({item.reporter}){item.owner && ' · Assigned to ' + item.owner}</p>
        <p>{item.details}</p>
        {item.reply && item.resolvedAt && <p><strong>Reply · {date.format(new Date(item.resolvedAt))}</strong><br />{item.reply}</p>}
        {!item.owner && <button className="secondary" disabled={pending}
          onClick={() => void load(list, undefined, {id:item.id,action:'claim'})}>Assign to me</button>}
        {item.mine && !item.reply && <>
          <label>Reply visible to the person who reported this ride
            <textarea rows={3} maxLength={1000} disabled={pending} value={drafts[item.id] ?? ''}
              onChange={e => setDrafts({...drafts,[item.id]:e.target.value})} /></label>
          <button className="primary" disabled={pending || (drafts[item.id]?.trim().length ?? 0)<3}
            onClick={() => void load(list, undefined, {id:item.id,action:'resolve',reply:drafts[item.id].trim()})}>
            Send reply &amp; resolve
          </button>
        </>}
      </>}
    </article>)}
    {page?.next && <button className="secondary" disabled={pending} onClick={() => void load(list,page.next!)}>Show older entries</button>}
  </section>;
}

export function Support({embedded=false, request }: {embedded?:boolean; request: Request }) {
  const [open, setOpen] = useState(false);
  if(embedded)return <div className="surface matching"><Inbox request={request}/></div>;
  return <details className="surface matching" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Ride support &amp; driver reviews</summary>
    {open && <Inbox request={request} />}
  </details>;
}
