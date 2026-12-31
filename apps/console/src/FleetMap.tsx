import { useMemo, useState } from 'react';

export type FleetDriver = {
  id: string;
  displayName: string;
  categoryCode?: string;
  vehicle?: string | null;
  plate?: string | null;
  available: boolean;
  offerResumeAt?: string | null;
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
    encodedPolyline?: string;
    pickup?: { latitude: number; longitude: number };
    dropoff?: { latitude: number; longitude: number };
  };
};

export function decodeRoute(value?:string):{latitude:number;longitude:number}[]|undefined{
  if(!value)return;
  const points:{latitude:number;longitude:number}[]=[];
  let index=0,latitude=0,longitude=0;
  function delta(){
    let result=0,shift=0;
    while(index<value!.length&&shift<=30){
      const byte=value!.charCodeAt(index++)-63;
      if(byte<0||byte>63)throw Error('Invalid route geometry');
      result|=(byte&31)<<shift;
      if(byte<32)return result&1?~(result>>1):result>>1;
      shift+=5;
    }
    throw Error('Invalid route geometry');
  }
  try{
    while(index<value.length){
      latitude+=delta();longitude+=delta();
      const point={latitude:latitude/1e5,longitude:longitude/1e5};
      if(Math.abs(point.latitude)>90||Math.abs(point.longitude)>180)return;
      points.push(point);
    }
    return points.length>1?points:undefined;
  }catch{return;}
}

// Draw dashes by distance along the original route; preserve every bend.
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
  const [mapViewMode, setMapViewMode] = useState<'normal' | 'satellite'>('normal');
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

  const paths=useMemo(()=>activeTripPins.map(t=>({
    id:t.id,points:decodeRoute(t.mapDetails?.encodedPolyline)??[]
  })),[activeTripPins]);

  const bounds = useMemo(() => {
    const pts: Array<{ lat: number; lng: number }> = [];
    for (const d of filteredDrivers) pts.push({ lat: d.latitude!, lng: d.longitude! });
    for (const t of activeTripPins) {
      if (t.mapDetails?.pickup) pts.push({ lat: t.mapDetails.pickup.latitude, lng: t.mapDetails.pickup.longitude });
      if (t.mapDetails?.dropoff) pts.push({ lat: t.mapDetails.dropoff.latitude, lng: t.mapDetails.dropoff.longitude });
    }
    for(const path of paths)for(const point of path.points)pts.push({lat:point.latitude,lng:point.longitude});
    if (!pts.length) {
      return { minLat: 6.84, maxLat: 7.03, minLng: 80.98, maxLng: 81.12 };
    }
    let south=90,north=-90,west=180,east=-180;
    for(const {lat,lng} of pts){
      south=Math.min(south,lat);north=Math.max(north,lat);
      west=Math.min(west,lng);east=Math.max(east,lng);
    }
    const padLat = Math.max(0.025, (north - south) * 0.28);
    const padLng = Math.max(0.025, (east - west) * 0.28);
    return {
      minLat: south - padLat,
      maxLat: north + padLat,
      minLng: west - padLng,
      maxLng: east + padLng,
    };
  }, [filteredDrivers, activeTripPins, paths]);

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
            {liveDrivers.length} online with fresh GPS (&lt;30s) · {activeTripPins.length} active trip pins
          </small>
        </div>
        <div className="filters" role="group" aria-label="Filter fleet by category">
          <button
            type="button"
            aria-pressed={mapViewMode === 'satellite'}
            onClick={() => setMapViewMode(m => (m === 'normal' ? 'satellite' : 'normal'))}
          >
            {mapViewMode === 'satellite' ? 'Map' : 'Satellite'}
          </button>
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

      <div
        className="fleet-map-canvas"
        role="region"
        aria-label="Geographic fleet view"
        style={
          mapViewMode === 'satellite'
            ? {
                background:
                  'radial-gradient(circle at 25% 35%, rgba(16,185,129,0.22), transparent 44%), radial-gradient(circle at 75% 68%, rgba(232,168,56,0.18), transparent 46%), linear-gradient(155deg, #092622 0%, #123F36 52%, #0B2D28 100%)',
                color: '#F8F5EE',
              }
            : undefined
        }
      >
        <svg className="fleet-map-grid" viewBox="0 0 100 50" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <pattern id="fleetGrid" width="10" height="10" patternUnits="userSpaceOnUse">
              <path d="M 10 0 L 0 0 0 10" fill="none" stroke="rgba(15,61,62,0.08)" strokeWidth="0.35" />
            </pattern>
          </defs>
          <rect width="100" height="50" fill="url(#fleetGrid)" />
          {paths.map(({id,points})=>points.length>1&&(
            <polyline key={id} fill="none" stroke="#0F3D3E" strokeWidth="0.6" strokeLinejoin="round"
              strokeDasharray="1.8 1.4" opacity="0.65" points={points.map(point=>{
                const p=project(point.latitude,point.longitude);
                return p.x+','+p.y*0.5;
              }).join(' ')}/>
          ))}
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
              title={`${d.displayName} · ${d.offerResumeAt ? 'Offers paused' : d.available ? 'Available' : 'On trip'} · ${freshness(d.capturedAt)}`}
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
            {selected.offerResumeAt ? 'Offers resume at '+new Date(selected.offerResumeAt).toLocaleTimeString() : selected.available ? 'Available' : 'On trip'}
          </span>
          <small>GPS: {freshness(selected.capturedAt)} ({selected.latitude?.toFixed(4)}, {selected.longitude?.toFixed(4)})</small>
        </div>
      )}
    </section>
  );
}
