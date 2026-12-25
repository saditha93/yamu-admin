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

export function AuditLog({ request }: { request: Request }) {
  const [events, setEvents] = useState<AuditEvent[]>();
  const [category, setCategory] = useState<'all' | AuditEvent['category']>('all');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    setError('');
    try {
      setEvents(await request<AuditEvent[]>('admin/audit'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load audit log.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const needle = query.trim().toLowerCase();
  const filtered = (events ?? []).filter(
    e =>
      (category === 'all' || e.category === category) &&
      (!needle ||
        e.summary.toLowerCase().includes(needle) ||
        e.actorName.toLowerCase().includes(needle) ||
        e.targetName.toLowerCase().includes(needle) ||
        e.action.toLowerCase().includes(needle)),
  );

  return (
    <section className="surface matching" aria-label="Unified audit log">
      <div className="panel-head">
        <div>
          <h2>Privileged action audit log</h2>
          <small className="queue-subtotal">
            Staff access, driver verification, finance settlements, and pickup policy waivers
          </small>
        </div>
        <button type="button" className="secondary" disabled={busy} onClick={() => void load()}>
          {busy ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="audit-controls">
        <div className="filters" role="group" aria-label="Filter audit events">
          {(['all', 'staff', 'verification', 'finance', 'policy'] as const).map(cat => (
            <button key={cat} type="button" aria-pressed={category === cat} onClick={() => setCategory(cat)}>
              {cat === 'all' ? 'All' : cat.charAt(0).toUpperCase() + cat.slice(1)}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={query}
          placeholder="Filter by actor, action, or detail"
          onChange={e => setQuery(e.target.value)}
        />
      </div>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      {!events && !error ? (
        <p className="empty">Loading audit events…</p>
      ) : !filtered.length ? (
        <p className="empty">No matching audit events.</p>
      ) : (
        <ul className="audit-list">
          {filtered.map(item => (
            <li key={item.category + ':' + item.id} className="audit-row">
              <div className="audit-row-main">
                <span className={'audit-tag ' + item.category}>{item.category}</span>
                <strong>{item.action.replaceAll('_', ' ')}</strong>
                <span>{item.summary}</span>
              </div>
              <div className="audit-row-meta">
                <span>
                  By <strong>{item.actorName}</strong>
                  {item.targetName ? ` · ${item.targetName}` : ''}
                </span>
                <time dateTime={item.recordedAt}>{when.format(new Date(item.recordedAt))}</time>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
