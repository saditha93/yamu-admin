import {useEffect,useState} from 'react';
type Data={maxRides:number;updatedAt:string;updatedBy?:string;groups:{riderId:string;name:string;rides:{id:string;status:string;slot:number;guestName?:string}[]}[]};
const statusLabels:Record<string,string>={requested:'Waiting for driver',assigned:'Driver assigned',arrived:'At pickup',in_progress:'On trip'};
export function ConcurrentRides({request,select}:{request:<T>(path:string,body?:object)=>Promise<T>;select:(id:string)=>void}){
 const [data,setData]=useState<Data>();const [error,setError]=useState('');const [busy,setBusy]=useState(false);
 async function load(body?:object){
  setBusy(true);setError('');
  try{setData(await request<Data>('admin/concurrent-rides',body));}
  catch(e){setError(e instanceof Error?e.message:'Could not load active bookings');}
  finally{setBusy(false);}
 }
 useEffect(()=>{void load();},[]);
 return <details className="surface matching"><summary>Simultaneous bookings</summary>
 <p>Set the maximum active on-demand bookings per rider. Existing trips may finish after the limit is reduced.</p>
 {error&&<p role="alert" className="error">{error}</p>}
 {data&&<form key={data.maxRides} className="receipt" onSubmit={e=>{e.preventDefault();void load({action:'policy',maxRides:Number(new FormData(e.currentTarget).get('limit'))});}}>
 <label>Maximum active rides<select name="limit" defaultValue={data.maxRides}><option value="1">1 · Additional rides disabled</option><option value="2">2</option><option value="3">3</option></select></label>
 <button className="primary" disabled={busy}>Save booking limit</button>
 {data.updatedBy&&<p>Updated {new Date(data.updatedAt).toLocaleString()}</p>}</form>}
 <button disabled={busy} onClick={()=>void load()}>Refresh active groups</button>
 {data?.groups.map(group=><div className="receipt" key={group.riderId}><strong>{group.name} · {group.rides.length} rides</strong>{group.rides.map(ride=><div key={ride.id}><p>{ride.guestName??'Account holder'} · {statusLabels[ride.status]??'In progress'}</p><button disabled={busy} onClick={()=>select(ride.id)}>View ride</button>{['requested','assigned','arrived'].includes(ride.status)&&<button disabled={busy} onClick={()=>{if(window.confirm('Cancel this ride?'))void load({action:'cancel',tripId:ride.id});}}>Cancel ride</button>}</div>)}</div>)}
 {data?.groups.length===0&&<p>No simultaneous bookings.</p>}</details>;
}
