import {download} from './reportCsv';
import { useEffect, useState } from 'react';

type AuditEvent = {
  id: string;
  category: 'staff' | 'verification' | 'finance' | 'policy';
  action: string;
  summary: string;
  actorName: string;
  targetName: string;
  recordedAt: string;
};

type Request = <T>(path: string, body?: object) => Promise<T>;

const when = new Intl.DateTimeFormat('en-LK', {
  timeZone: 'Asia/Colombo',
  dateStyle: 'medium',
  timeStyle: 'short',
});

const badgeStyle: Record<AuditEvent['category'], { bg: string; color: string; border: string }> = {
  staff: { bg: '#FEF3C7', color: '#92400E', border: '#F59E0B' },
  verification: { bg: '#E0F2FE', color: '#075985', border: '#0284C7' },
  finance: { bg: '#D1FAE5', color: '#065F46', border: '#0F766E' },
  policy: { bg: '#EDE9FE', color: '#5B21B6', border: '#7C3AED' },
};

export function AuditLog({ request }: { request: Request }) {
  const [events, setEvents] = useState<AuditEvent[]>();
  const [category, setCategory] = useState<'all' | AuditEvent['category']>('all');
  const [page,setPage]=useState(1);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    setError('');
    try {
      const data=await request<AuditEvent[]>('admin/audit');
      setEvents(data.map(item=>({...item,
        summary:item.action==='access changed' && ['true','false'].includes(item.summary)
          ? item.summary==='true'?'Access restored':'Access suspended':item.summary,
        targetName:item.category==='policy'||['invitation created','invitation revoked'].includes(item.action)?'':item.targetName
      })));
      setPage(1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load audit log.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const all = events ?? [];
  const counts = {
    all: all.length,
    staff: all.filter(e => e.category === 'staff').length,
    verification: all.filter(e => e.category === 'verification').length,
    finance: all.filter(e => e.category === 'finance').length,
    policy: all.filter(e => e.category === 'policy').length,
  };

  const needle = query.trim().toLowerCase();
  const filtered = all.filter(
    e =>
      (category === 'all' || e.category === category) &&
      (!needle ||
        e.summary.toLowerCase().includes(needle) ||
        e.actorName.toLowerCase().includes(needle) ||
        e.targetName.toLowerCase().includes(needle) ||
        e.action.toLowerCase().includes(needle)),
  );

  const pages=Math.max(1,Math.ceil(filtered.length/10));
  function exportEvents(){
    download('audit',[
      ['Time (UTC)','Category','Action','Staff member','Target','Details'],
      ...filtered.map(e=>[new Date(e.recordedAt).toISOString(),e.category,e.action.replaceAll('_',' '),e.actorName,e.targetName,e.summary??''])
    ]);
  }

  return (
    <section className="surface matching" aria-label="Unified audit log" style={{ display: 'grid', gap: 16 }}>
      <div className="panel-head" style={{ flexWrap:"wrap", alignItems: 'center' }}>
        <div>
          <h2 style={{ margin: '0 0 4px', color: '#0F3D3E' }}>Privileged Action Audit Log</h2>
          <small className="queue-subtotal">
            Latest 100 staff, verification, finance and policy events
          </small>
        </div>
        <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        <button type="button" className="primary" disabled={busy||!!error||!filtered.length} onClick={exportEvents}>
          Export CSV ({filtered.length})
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void load()}>
          {busy ? 'Refreshing…' : 'Refresh'}
        </button></div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', alignItems: 'center' }}>
        <div className="filters" role="group" aria-label="Filter audit events" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {(['all', 'staff', 'verification', 'finance', 'policy'] as const).map(cat => {
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                aria-pressed={active}
                onClick={() => {setPage(1);setCategory(cat);}}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderRadius: 99,
                  fontWeight: 700,
                  fontSize: 13,
                  border: active ? '1.5px solid #0F3D3E' : '1px solid #E5DFD3',
                  background: active ? '#0F3D3E' : '#FBF8F3',
                  color: active ? '#fff' : '#0F3D3E',
                }}
              >
                <span>{cat === 'all' ? 'All' : cat.charAt(0).toUpperCase() + cat.slice(1)}</span>
                <span style={{ opacity: active ? 0.85 : 0.7, fontSize: 11 }}>({counts[cat]})</span>
              </button>
            );
          })}
        </div>

        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', width: 'clamp(240px, 32vw, 360px)', maxWidth: '100%' }}>
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#526666" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ position: 'absolute', left: 11, pointerEvents: 'none' }}>
            <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
          </svg>
          <input
            type="search"
            value={query}
            placeholder="Filter by actor, action, target, or detail…"
            onChange={e => {setPage(1);setQuery(e.target.value);}}
            style={{ width: '100%', padding: '8px 30px 8px 34px', borderRadius: 10, border: '1.5px solid #E5DFD3', background: '#FBF8F3', fontSize: 13.5 }}
          />
          {!!query && (
            <button type="button" aria-label="Clear filter" onClick={() => {setPage(1);setQuery('');}} style={{ position: 'absolute', right: 8, border: 'none', background: 'transparent', color: '#526666', cursor: 'pointer', fontSize: 16 }}>
              ×
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="error" style={{ margin: 0 }}>
          {error}
        </p>
      )}

      {!events && !error ? (
        <div className="dashboard-loading" role="status"><span aria-hidden="true" /><p>Loading audit events…</p></div>
      ) : !filtered.length ? (
        <p className="empty">No matching audit events.</p>
      ) : (
        <ul className="audit-list" style={{ display: 'grid', gap: 10, padding: 0, margin: 0, listStyle: 'none' }}>
          {filtered.slice((page-1)*10,page*10).map(item => {
            const st = badgeStyle[item.category];
            return (
              <li
                key={item.category + ':' + item.id}
                className="audit-row"
                style={{
                  background: '#fff',
                  border: '1px solid #E5DFD3',
                  borderLeft: `4px solid ${st.border}`,
                  borderRadius: 12,
                  padding: '12px 14px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div style={{ display: 'grid', gap: 4, minWidth: 220, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ background: st.bg, color: st.color, padding: '2px 9px', borderRadius: 99, fontSize: 11, fontWeight: 700, textTransform: 'capitalize' }}>
                      {item.category}
                    </span>
                    <strong style={{ color: '#0F3D3E', fontSize: 14, textTransform: 'capitalize' }}>
                      {item.action.replaceAll('_', ' ').replaceAll('-', ' ')}
                    </strong>
                  </div>
                  {!!item.summary && <span style={{ color: '#374151', fontSize: 13 }}>{item.summary}</span>}
                </div>
                <div style={{ textAlign: 'right', display: 'grid', gap: 2, fontSize: 12, color: '#526666' }}>
                  <span>
                    By <strong style={{ color: '#0F3D3E' }}>{item.actorName}</strong>
                    {item.targetName && !['invitation created','invitation revoked'].includes(item.action) ? ` → ${item.targetName}` : ''}
                  </span>
                  <time dateTime={item.recordedAt}>{when.format(new Date(item.recordedAt))}</time>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {pages>1&&<nav aria-label="Audit pages" style={{display:'flex',gap:12,alignItems:'center',justifyContent:'center',flexWrap:'wrap'}}>
        <button type="button" className="secondary" disabled={page===1} onClick={()=>setPage(page-1)}>Previous</button>
        <span aria-live="polite">{page} / {pages}</span>
        <button type="button" className="secondary" disabled={page===pages} onClick={()=>setPage(page+1)}>Next</button>
      </nav>}
    </section>
  );
}
