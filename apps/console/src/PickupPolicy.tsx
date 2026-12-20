import {useState,useEffect,type FormEvent} from 'react';
type Data={policy:{free_minutes:number;no_show_minutes:number;wait_minor:number;cancel_minor:number};audit:{id:string;actor_id:string;created_at:string;details:object}[]};
export function PickupPolicy({request}:{request:<T>(path:string,body?:object)=>Promise<T>}){
 const [data,setData]=useState<Data>();const [busy,setBusy]=useState(false);const [error,setError]=useState('');
 async function load(body?:object){
  setBusy(true);setError('');
  try{setData(await request<Data>('admin/pickup-policy',body));}
  catch(e){setError(e instanceof Error?e.message:'Pickup policy unavailable');}
  finally{setBusy(false);}
 }
 useEffect(()=>{void load();},[]);
 function save(e:FormEvent<HTMLFormElement>){
  e.preventDefault();const f=new FormData(e.currentTarget);
  void load({action:'policy',freeMinutes:Number(f.get('free')),noShowMinutes:Number(f.get('noShow')),waitMinor:Math.round(Number(f.get('wait'))*100),cancelMinor:Math.round(Number(f.get('cancel'))*100)});
 }
 return <details className="surface matching"><summary>Pickup waiting &amp; cancellation policy</summary>
 <p>Policy is fixed when the driver arrives. Cancellation fees are assessed but are not collected automatically.</p>
 {error&&<p role="alert" className="error">{error}</p>}
 {data&&<form key={JSON.stringify(data.policy)} className="receipt" onSubmit={save}>
 <label>Free waiting minutes<input name="free" type="number" min="0" max="60" required defaultValue={data.policy.free_minutes}/></label>
 <label>No-show eligibility minutes<input name="noShow" type="number" min="1" max="120" required defaultValue={data.policy.no_show_minutes}/></label>
 <label>Waiting fee per minute (LKR)<input name="wait" type="number" min="0" max="1000" step="0.01" required defaultValue={data.policy.wait_minor/100}/></label>
 <label>Cancellation and no-show fee (LKR)<input name="cancel" type="number" min="0" max="1000" step="0.01" required defaultValue={data.policy.cancel_minor/100}/></label>
 <button className="primary" disabled={busy}>Save pickup policy</button></form>}
 <h3>Waive assessed fee</h3><form className="receipt" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void load({action:'waive',tripId:f.get('tripId'),reason:f.get('reason')});}}>
 <label>Cancelled ride ID<input name="tripId" required/></label><label>Waiver reason<input name="reason" required minLength={3} maxLength={200}/></label><button disabled={busy}>Waive fee</button></form>
 <h3>Policy audit</h3>{data?.audit.map(a=><p key={a.id}>{new Date(a.created_at).toLocaleString()} · {a.actor_id} · {JSON.stringify(a.details)}</p>)}</details>;
}
