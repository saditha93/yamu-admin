import { useEffect, useMemo, useRef, useState } from 'react';

export type CommandItem = {
  id: string;
  group: 'Navigation' | 'Live Rides' | 'Drivers' | 'Quick Actions';
  title: string;
  subtitle?: string;
  badge?: string;
  onSelect: () => void;
};

export function CommandPalette({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
}) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 14);
    return items
      .filter(
        it =>
          it.title.toLowerCase().includes(q) ||
          (it.subtitle ?? '').toLowerCase().includes(q) ||
          it.group.toLowerCase().includes(q),
      )
      .slice(0, 16);
  }, [items, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Quick command search"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(10, 43, 44, 0.52)',
        backdropFilter: 'blur(3px)',
        zIndex: 100,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: '10vh 16px 24px',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 580,
          background: '#FFFFFF',
          borderRadius: 16,
          border: '1px solid #E2DDD2',
          boxShadow: '0 24px 60px rgba(10, 43, 44, 0.28)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '12px 16px',
            borderBottom: '1px solid #E5DFD3',
            background: '#FBF8F3',
          }}
        >
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#0F3D3E"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx(i => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx(i => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && filtered[activeIdx]) {
                e.preventDefault();
                filtered[activeIdx].onSelect();
                onClose();
              }
            }}
            placeholder="Jump to any page, ride, driver, plate, or action…"
            style={{
              flex: 1,
              border: 'none',
              background: 'transparent',
              fontSize: 15,
              color: '#172626',
              outline: 'none',
              padding: '4px 0',
            }}
          />
          <kbd
            style={{
              padding: '3px 7px',
              borderRadius: 6,
              border: '1px solid #D6CFC2',
              background: '#fff',
              fontSize: 11,
              fontWeight: 700,
              color: '#526666',
            }}
          >
            ESC
          </kbd>
        </div>

        <div style={{ maxHeight: 380, overflowY: 'auto', padding: 8, display: 'grid', gap: 4 }}>
          {filtered.length === 0 ? (
            <p style={{ textAlign: 'center', color: '#526666', padding: '24px 12px', margin: 0, fontSize: 13.5 }}>
              No matching pages, rides, or drivers.
            </p>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === activeIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => {
                    item.onSelect();
                    onClose();
                  }}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: 'none',
                    cursor: 'pointer',
                    background: active ? '#E4F3EB' : 'transparent',
                    color: '#0F3D3E',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5, color: '#0F3D3E' }}>{item.title}</div>
                    {!!item.subtitle && (
                      <div style={{ fontSize: 12, color: '#526666', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {item.subtitle}
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    {!!item.badge && (
                      <span
                        style={{
                          padding: '2px 8px',
                          borderRadius: 99,
                          fontSize: 11,
                          fontWeight: 700,
                          background: '#FEF3C7',
                          color: '#92400E',
                        }}
                      >
                        {item.badge}
                      </span>
                    )}
                    <span style={{ fontSize: 11, fontWeight: 600, color: '#526666' }}>{item.group}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div
          style={{
            padding: '8px 14px',
            borderTop: '1px solid #E5DFD3',
            background: '#FBF8F3',
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: 11.5,
            color: '#526666',
          }}
        >
          <span>↑↓ Navigate · ↵ Open</span>
          <span>Yamu Admin Command Palette</span>
        </div>
      </div>
    </div>
  );
}
