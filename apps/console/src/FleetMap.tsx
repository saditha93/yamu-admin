import { useMemo, useState } from 'react';

export type FleetDriver = {
  id: string;
  displayName: string;
  categoryCode?: string;
  vehicle?: string | null;
  plate?: string | null;
  available: boolean;
  online?: boolean;
  latitude?: number | null;
  longitude?: number | null;
  capturedAt?: string | null;
};

type ActiveTripPin = {
  id: string;
  status: string;
  pickup: string;
  dropoff: string;
  categoryName?: string;
  mapDetails?: {
    pickup?: { latitude: number; longitude: number };
    dropoff?: { latitude: number; longitude: number };
  };
};

const categoryColors: Record<string, string> = {
  tuk: '#10B981',
  flex: '#0EA5E9',
  economy: '#0EA5E9',
  standard: '#E8A838',
  car: '#E8A838',
  van: '#7C3AED',
  xl: '#7C3AED',
};

function freshness(iso?: string | null) {
  if (!iso) return 'Offline';
  const secs = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (secs < 10) return 'Live just now';
  if (secs < 60) return `${secs}s ago`;
  return `${Math.floor(secs / 60)}m ago`;
}

export function FleetMap({ drivers, trips }: { drivers: FleetDriver[]; trips: ActiveTripPin[] }) {
  const [category, setCategory] = useState('all');
  const [selectedId, setSelectedId] = useState<string>();

  const liveDrivers = useMemo(
    () =>
      drivers.filter(
        d =>
          d.online &&
          typeof d.latitude === 'number' &&
          typeof d.longitude === 'number' &&
          Number.isFinite(d.latitude) &&
          Number.isFinite(d.longitude),
      ),
    [drivers],
  );

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const d of drivers) if (d.categoryCode) set.add(d.categoryCode);
    return ['all', ...Array.from(set).sort()];
  }, [drivers]);

  const filteredDrivers = useMemo(
    () => (category === 'all' ? liveDrivers : liveDrivers.filter(d => (d.categoryCode ?? 'standard') === category)),
    [liveDrivers, category],
  );

  const activeTripPins = useMemo(
    () =>
      trips.filter(
        t =>
          ['requested', 'assigned', 'arrived', 'in_progress'].includes(t.status) &&
          t.mapDetails?.pickup &&
          typeof t.mapDetails.pickup.latitude === 'number',
      ),
    [trips],
  );

  // Compute bounding box from live coordinates (or default to Uva/Badulla-Ella corridor)
  const bounds = useMemo(() => {
    const pts: Array<{ lat: number; lng: number }> = [];
    for (const d of filteredDrivers) pts.push({ lat: d.latitude!, lng: d.longitude! });
    for (const t of activeTripPins) {
      if (t.mapDetails?.pickup) pts.push({ lat: t.mapDetails.pickup.latitude, lng: t.mapDetails.pickup.longitude });
      if (t.mapDetails?.dropoff) pts.push({ lat: t.mapDetails.dropoff.latitude, lng: t.mapDetails.dropoff.longitude });
    }
    if (!pts.length) {
      return { minLat: 6.84, maxLat: 7.03, minLng: 80.98, maxLng: 81.12 };
    }
    const lats = pts.map(p => p.lat);
    const lngs = pts.map(p => p.lng);
    const padLat = Math.max(0.025, (Math.max(...lats) - Math.min(...lats)) * 0.28);
    const padLng = Math.max(0.025, (Math.max(...lngs) - Math.min(...lngs)) * 0.28);
    return {
      minLat: Math.min(...lats) - padLat,
      maxLat: Math.max(...lats) + padLat,
      minLng: Math.min(...lngs) - padLng,
      maxLng: Math.max(...lngs) + padLng,
    };
  }, [filteredDrivers, activeTripPins]);

  const project = (lat: number, lng: number) => {
    const x = ((lng - bounds.minLng) / Math.max(0.001, bounds.maxLng - bounds.minLng)) * 100;
    const y = (1 - (lat - bounds.minLat) / Math.max(0.001, bounds.maxLat - bounds.minLat)) * 100;
    return { x: Math.min(94, Math.max(6, x)), y: Math.min(90, Math.max(10, y)) };
  };

  const selected = filteredDrivers.find(d => d.id === selectedId) ?? filteredDrivers[0];

  return (
    <section className="surface fleet-map-card" aria-label="Live fleet map">
      <div className="panel-head">
        <div>
          <h2>Live fleet map</h2>
          <small className="queue-subtotal">
            {liveDrivers.length} online with fresh GPS (&lt;60s) · {activeTripPins.length} active trip pins
          </small>
        </div>
        <div className="filters" role="group" aria-label="Filter fleet by category">
          {categories.map(code => {
            const count =
              code === 'all'
                ? liveDrivers.length
                : liveDrivers.filter(d => (d.categoryCode ?? 'standard') === code).length;
            return (
              <button
                key={code}
                type="button"
                aria-pressed={category === code}
                onClick={() => setCategory(code)}
              >
                {code === 'all' ? 'All' : code.charAt(0).toUpperCase() + code.slice(1)} ({count})
              </button>
            );
          })}
        </div>
      </div>

      <div className="fleet-map-canvas" role="region" aria-label="Geographic fleet view">
        <svg className="fleet-map-grid" viewBox="0 0 100 50" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <pattern id="fleetGrid" width="10" height="10" patternUnits="userSpaceOnUse">
              <path d="M 10 0 L 0 0 0 10" fill="none" stroke="rgba(15,61,62,0.08)" strokeWidth="0.35" />
            </pattern>
          </defs>
          <rect width="100" height="50" fill="url(#fleetGrid)" />
          {activeTripPins.map(t => {
            if (!t.mapDetails?.pickup || !t.mapDetails?.dropoff) return null;
            const a = project(t.mapDetails.pickup.latitude, t.mapDetails.pickup.longitude);
            const b = project(t.mapDetails.dropoff.latitude, t.mapDetails.dropoff.longitude);
            return (
              <line
                key={t.id}
                x1={a.x}
                y1={a.y * 0.5}
                x2={b.x}
                y2={b.y * 0.5}
                stroke="#0F3D3E"
                strokeWidth="0.6"
                strokeDasharray="1.8 1.4"
                opacity="0.65"
              />
            );
          })}
        </svg>

        {activeTripPins.map(t => {
          const pos = project(t.mapDetails!.pickup!.latitude, t.mapDetails!.pickup!.longitude);
          return (
            <span
              key={'trip-' + t.id}
              className="fleet-trip-pin"
              style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
              title={`Active trip · ${t.pickup} → ${t.dropoff} (${t.status})`}
            >
              A
            </span>
          );
        })}

        {filteredDrivers.map(d => {
          const pos = project(d.latitude!, d.longitude!);
          const color = categoryColors[d.categoryCode ?? 'standard'] ?? '#E8A838';
          return (
            <button
              key={d.id}
              type="button"
              className={'fleet-marker' + (selected?.id === d.id ? ' selected' : '')}
              style={{ left: `${pos.x}%`, top: `${pos.y}%`, borderColor: color }}
              onClick={() => setSelectedId(d.id)}
              title={`${d.displayName} · ${d.available ? 'Available' : 'On trip'} · ${freshness(d.capturedAt)}`}
            >
              <span className="fleet-marker-dot" style={{ background: d.available ? '#10B981' : '#F59E0B' }} />
              <span>{d.displayName.split(' ')[0]}</span>
            </button>
          );
        })}

        {!filteredDrivers.length && !activeTripPins.length && (
          <div className="fleet-map-empty">
            <strong>No drivers sharing live GPS right now</strong>
            <p>Verified drivers appear automatically here with real coordinates and freshness timestamps once online.</p>
          </div>
        )}
      </div>

      {selected && (
        <div className="fleet-selected-bar">
          <strong>{selected.displayName}</strong>
          <span>{selected.vehicle ? `${selected.vehicle}${selected.plate ? ' · ' + selected.plate : ''}` : selected.categoryCode ?? 'Standard'}</span>
          <span className={'status ' + (selected.available ? 'completed' : 'in_progress')}>
            {selected.available ? 'Available' : 'On trip'}
          </span>
          <small>GPS: {freshness(selected.capturedAt)} ({selected.latitude?.toFixed(4)}, {selected.longitude?.toFixed(4)})</small>
        </div>
      )}
    </section>
  );
}
