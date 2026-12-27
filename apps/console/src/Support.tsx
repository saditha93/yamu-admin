import { useEffect, useState } from 'react';

type List = 'active' | 'resolved' | 'reviews';
type Item = {
  id: string; tripId: string; createdAt: string; category: string; name: string; reporter: string;
  driver: string; owner?: string; mine?: boolean; status: string; details: string; reply?: string;
  resolvedAt?: string; stars?: number; comment?: string;
};
interface Page { items: Item[]; next: string | null }
type Request = <T>(path: string, body: object) => Promise<T>;

const labels = { active: 'Open Cases', resolved: 'Resolved', reviews: 'Driver Reviews' };
const date = new Intl.DateTimeFormat('en-LK', { timeZone: 'Asia/Colombo', dateStyle: 'medium', timeStyle: 'short' });

const QUICK_REPLIES = [
  'We contacted your driver regarding your lost item and will update you shortly.',
  'Thank you for reporting this fare issue — we reviewed the trip and credited your Yamu Wallet.',
  'Thank you for the feedback. Our Sri Lanka quality team has logged this with the driver partner.',
];

function Inbox({ request }: { request: Request }) {
  const [list, setList] = useState<List>('active');
  const [page, setPage] = useState<Page>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  async function load(nextList: List, before?: string, change?: { id: string; action: 'claim' | 'resolve'; reply?: string }) {
    setPending(true);
    setError('');
    setNotice('');
    try {
      if (change) {
        await request('admin/support', change);
        setNotice(change.action === 'claim' ? 'Case assigned to you.' : 'Case resolved — reply is now visible to the user.');
      }
      const data = await request<Page>('admin/feedback', { list: nextList, before });
      setList(nextList);
      setPage({ ...data, items: before && page ? [...page.items, ...data.items] : data.items });
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not refresh support.'); }
    finally { setPending(false); }
  }

  useEffect(() => { void load('active'); }, []);

  return (
    <section className="support-list" style={{ display: 'grid', gap: 14 }}>
      <div className="panel-head">
        <div>
          <h2 style={{ margin: '0 0 4px', color: '#0F3D3E' }}>Support, Lost Items &amp; Driver Reviews</h2>
          <small className="queue-subtotal">Claim open rider/driver tickets, use 1-click Sri Lanka templates, and monitor driver star ratings</small>
        </div>
        <div className="filters" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {(Object.keys(labels) as List[]).map(key => (
            <button key={key} type="button" className={list === key ? 'primary' : 'secondary'} disabled={pending} aria-pressed={list === key} onClick={() => void load(key)}>
              {labels[key]}
            </button>
          ))}
          <button type="button" className="secondary" disabled={pending} onClick={() => void load(list)}>Refresh</button>
        </div>
      </div>

      {error && <p className="error" role="alert" style={{ margin: 0 }}>{error}</p>}
      {notice && <p role="status" style={{ margin: 0, padding: '10px 14px', borderRadius: 10, background: '#E4F3EB', color: '#0F3D3E', fontWeight: 700 }}>{notice}</p>}

      {pending && !page ? (
        <div className="dashboard-loading" role="status"><span aria-hidden="true" /><p>Loading support inbox…</p></div>
      ) : page && !page.items.length ? (
        <p className="empty">No entries in {labels[list].toLowerCase()}.</p>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {page?.items.map(item => (
            <article key={item.id} style={{ background: '#FBF8F3', border: '1px solid #E5DFD3', borderLeft: `4px solid ${list === 'reviews' ? '#E8A838' : item.status === 'resolved' ? '#0F766E' : '#DC2626'}`, borderRadius: 12, padding: 14, display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {list === 'reviews' ? (
                    <>
                      <strong style={{ color: '#0F3D3E', fontSize: 15 }}>{item.driver}</strong>
                      <span style={{ background: '#FEF3C7', color: '#92400E', padding: '2px 9px', borderRadius: 99, fontSize: 12, fontWeight: 800 }}>★ {item.stars}/5</span>
                    </>
                  ) : (
                    <>
                      <span style={{ background: item.category === 'Lost item' ? '#FEF3C7' : '#FEE2E2', color: item.category === 'Lost item' ? '#92400E' : '#991B1B', padding: '2px 9px', borderRadius: 99, fontSize: 11.5, fontWeight: 700 }}>{item.category}</span>
                      <strong style={{ color: '#0F3D3E', fontSize: 14.5 }}>{item.name}</strong>
                      <span style={{ fontSize: 12, color: '#526666' }}>({item.reporter})</span>
                      {item.owner && <span style={{ background: '#E0F2FE', color: '#075985', padding: '2px 8px', borderRadius: 99, fontSize: 11, fontWeight: 700 }}>Owner: {item.owner}</span>}
                    </>
                  )}
                </div>
                <small style={{ color: '#526666' }}>{date.format(new Date(item.createdAt))} · <code>#{item.tripId.slice(0, 10).toUpperCase()}</code></small>
              </div>

              {list === 'reviews' ? (
                <p style={{ margin: 0, fontSize: 13.5, color: '#374151' }}>{item.comment || 'Star rating submitted (no written comment).'}</p>
              ) : (
                <>
                  <p style={{ margin: 0, fontSize: 13.5, color: '#172626' }}>{item.details}</p>
                  {item.reply && item.resolvedAt && (
                    <div style={{ background: '#E4F3EB', borderRadius: 10, padding: '8px 12px', fontSize: 13 }}>
                      <strong style={{ color: '#065F46' }}>Resolved · {date.format(new Date(item.resolvedAt))}</strong>
                      <div>{item.reply}</div>
                    </div>
                  )}
                  {!item.owner && (
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <button type="button" className="primary" disabled={pending} onClick={() => void load(list, undefined, { id: item.id, action: 'claim' })}>
                        Claim Case
                      </button>
                    </div>
                  )}
                  {item.mine && !item.reply && (
                    <div style={{ background: '#fff', border: '1px solid #E5DFD3', borderRadius: 10, padding: 12, display: 'grid', gap: 8 }}>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {QUICK_REPLIES.map((tpl, idx) => (
                          <button key={idx} type="button" className="secondary" style={{ padding: '3px 9px', fontSize: 11.5 }} onClick={() => setDrafts({ ...drafts, [item.id]: tpl })}>
                            Template {idx + 1}
                          </button>
                        ))}
                      </div>
                      <textarea
                        rows={3}
                        maxLength={1000}
                        disabled={pending}
                        placeholder="Write a clear response visible in the user's ride history…"
                        value={drafts[item.id] ?? ''}
                        onChange={e => setDrafts({ ...drafts, [item.id]: e.target.value })}
                        style={{ width: '100%', padding: 10, borderRadius: 10, border: '1.5px solid #E5DFD3', fontFamily: 'inherit', fontSize: 13.5 }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="primary"
                          disabled={pending || (drafts[item.id]?.trim().length ?? 0) < 3}
                          onClick={() => void load(list, undefined, { id: item.id, action: 'resolve', reply: drafts[item.id].trim() })}
                        >
                          Send Reply &amp; Resolve
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </article>
          ))}
        </div>
      )}

      {page?.next && (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <button type="button" className="secondary" disabled={pending} onClick={() => void load(list, page.next!)}>Show Older Entries</button>
        </div>
      )}
    </section>
  );
}

export function Support({ embedded = false, request }: { embedded?: boolean; request: Request }) {
  const [open, setOpen] = useState(false);
  if (embedded) return <div className="surface matching"><Inbox request={request} /></div>;
  return (
    <details className="surface matching" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>Ride support &amp; driver reviews</summary>
      {open && <Inbox request={request} />}
    </details>
  );
}
