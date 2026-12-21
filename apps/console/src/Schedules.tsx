import { useEffect, useRef, useState } from 'react';

type Request = <T>(path:string,body?:object)=>Promise<T>;
type Route = { id:string; pickup:string; dropoff:string; automatic:boolean; enabled:boolean; leadMinutes:number; horizonDays:number };
type Ride = { id:string; pickup:string; dropoff:string; pickupAt:string; status:string; reason:string|null; due:boolean; fareMinor:number };
type Dashboard = { routes:Route[]; items:Ride[] };
const date = new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Colombo'});
const currency = new Intl.NumberFormat('en-LK',{style:'currency',currency:'LKR'});
const labels:Record<string,string> = {scheduled:'Reserved',requested:'Finding a driver',assigned:'Driver assigned',
  arrived:'At pickup',in_progress:'On trip',completed:'Completed',failed:'Failed',cancelled:'Cancelled'};

export function Schedules({request}:{request:Request}) {
  const [open,setOpen]=useState(true);
  const [data,setData]=useState<Dashboard>();
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [cancelling,setCancelling]=useState<string>();
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const current=useRef(request);
  current.current=request;

  async function refresh(body?:object) {
    if (running.current) return;
    running.current=true;
    setBusy(true);
    setError('');
    if (body) setMessage('');
    try {
      const result=await current.current<Dashboard>('admin/schedules',body);
      setData(result);
      if (body) { setMessage('Schedule updated.'); setCancelling(undefined); }
    } catch (e) { setError(e instanceof Error ? e.message : 'Refresh to check the latest status.'); }
    finally { running.current=false; setBusy(false); }
  }
  useEffect(()=>{
    if (!open) return;
    void refresh();
    const interval=setInterval(()=>{ if (!document.hidden) void refresh(); },20000);
    return ()=>clearInterval(interval);
  },[open]);

  return <details open className="surface matching schedules" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>Scheduled rides &amp; advance booking</summary>
    <div><strong>Pickup times · Sri Lanka</strong>
      <button className="secondary" disabled={busy} onClick={()=>void refresh()}>Refresh</button></div>
    <p>Matching starts 5 minutes before pickup. A reservation has no driver until an offer is accepted.</p>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {data && <>
      <p>Upcoming first, followed by updates from the last 24 hours · up to 100 rides</p>
      {!data.items.length && <p>No scheduled rides to show.</p>}
      {data.items.map(ride=><article key={ride.id}>
        <strong>{date.format(new Date(ride.pickupAt))} · {labels[ride.status]}</strong>
        <p>{ride.pickup} → {ride.dropoff} · {currency.format(ride.fareMinor/100)}</p>
        {ride.reason && <p>{ride.reason}</p>}
        {ride.status==='scheduled' && <footer>
          <button className="primary" disabled={!ride.due || busy} onClick={()=>void refresh({action:'dispatch',id:ride.id})}>Dispatch now</button>
          {cancelling!==ride.id && <button className="secondary" disabled={busy} onClick={()=>setCancelling(ride.id)}>Cancel reservation</button>}
        </footer>}
        {ride.status==='scheduled' && cancelling===ride.id && <form onSubmit={e=>{
          e.preventDefault();
          const reason=new FormData(e.currentTarget).get('reason');
          void refresh({action:'cancel',id:ride.id,reason});
        }}>
          <label>Reason shown to the rider
            <input name="reason" required minLength={3} maxLength={120} autoFocus/>
          </label>
          <footer>
            <button className="secondary" type="button" disabled={busy} onClick={()=>setCancelling(undefined)}>Keep ride</button>
            <button className="primary" type="submit" disabled={busy}>Confirm cancellation</button>
          </footer>
        </form>}
      </article>)}
      <h3>Booking windows</h3>
      <p>Pausing new reservations keeps existing pickups. Keep automatic offers on for those rides.</p>
      {data.routes.map(route=><form className="map-rate" key={[route.id,route.enabled,route.leadMinutes,route.horizonDays].join('/')}
        onSubmit={e=>{
          e.preventDefault();
          const form=new FormData(e.currentTarget);
          void refresh({action:'policy',routeId:route.id,enabled:form.has('enabled'),
            leadMinutes:Number(form.get('lead')),horizonDays:Number(form.get('days'))});
        }}>
        <strong>{route.pickup} → {route.dropoff}{!route.automatic && ' · Automatic offers off'}</strong>
        <label><input type="checkbox" name="enabled" defaultChecked={route.enabled}/> Allow reservations</label>
        <label>Minimum notice (min)<input name="lead" type="number" min="10" max="720" defaultValue={route.leadMinutes} required/></label>
        <label>Book ahead (days)<input name="days" type="number" min="1" max="30" defaultValue={route.horizonDays} required/></label>
        <button className="primary" disabled={busy}>Save window</button>
      </form>)}
    </>}
  </details>;
}
