import {useEffect,useState,type FormEvent} from 'react';
type Campaign={code:string;enabled:boolean;percent:number;fixed_minor:number;expires_at:string;max_uses:number;per_rider:number;budget_minor:string;first_ride:boolean;category_code:string|null;route_id:string|null;uses:number;reserved:number;completed:number};
type Data={campaigns:Campaign[];referralPolicy:{enabled:boolean;reward_minor:number;budget_minor:string};referralStats:{total:number;awarded:number;reserved:number};rewardCodes:{code:string;enabled:boolean;fixed_minor:number;expires_at:string}[]};
const money=(n:number)=>new Intl.NumberFormat('en-LK',{style:'currency',currency:'LKR'}).format(n/100);
export function Promotions({request}:{request:<T>(path:string,body?:object)=>Promise<T>}){
 const [choices,setChoices]=useState<{categories:{code:string;name:string}[];routes:{id:string;pickup:string;dropoff:string}[]}>();
 const [choicesError,setChoicesError]=useState(false);
 const [data,setData]=useState<Data>();const [busy,setBusy]=useState(false);const [error,setError]=useState('');
 async function load(body?:object){
  setBusy(true);setError('');
  try{setData(await request<Data>('admin/promotions',body));}
  catch(e){setError(e instanceof Error?e.message:'Campaigns unavailable');}
  finally{setBusy(false);}
 }
 useEffect(()=>{
  let current=true;
  void load();
  void Promise.all([
   request<{categories:{code:string;name:string}[]}>('admin/categories'),
   request<{id:string;pickup:string;dropoff:string}[]>('admin/map-settings'),
  ]).then(([vehicles,routes])=>{if(current)setChoices({categories:vehicles.categories,routes});})
   .catch(()=>{if(current)setChoicesError(true);});
  return()=>{current=false;};
 },[]);
 function save(e:FormEvent<HTMLFormElement>){
  e.preventDefault();const f=new FormData(e.currentTarget);
  void load({code:f.get('code'),enabled:f.has('enabled'),percent:Number(f.get('percent')),fixedMinor:Math.round(Number(f.get('fixed'))*100),expiresAt:new Date(String(f.get('expiry'))).toISOString(),maxUses:Number(f.get('max')),perRider:Number(f.get('per')),budgetMinor:Math.round(Number(f.get('budget'))*100),firstRide:f.has('first'),categoryCode:f.get('category')||null,routeId:f.get('route')||null});
 }
 function form(p?:Campaign){
  return <form key={p?JSON.stringify(p):'new'} className="receipt" onSubmit={save}>
   <label>Code<input name="code" defaultValue={p?.code} readOnly={!!p} required pattern="[A-Za-z0-9]{3,24}"/></label>
   <label>Percentage discount<input name="percent" type="number" min="0" max="100" defaultValue={p?.percent??0} required/></label>
   <label>Fixed discount (LKR)<input name="fixed" type="number" min="0" max="100000" step="0.01" defaultValue={(p?.fixed_minor??0)/100} required/></label>
   <label>Expiry (local time)<input name="expiry" type="datetime-local" required defaultValue={new Date(Date.parse(p?.expires_at??new Date(Date.now()+86400000).toISOString())-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)}/></label>
   <label>Total uses<input name="max" type="number" min="1" max="100000" defaultValue={p?.max_uses??100} required/></label>
   <label>Uses per rider<input name="per" type="number" min="1" max="100" defaultValue={p?.per_rider??1} required/></label>
   <label>Budget (LKR)<input name="budget" type="number" min="1" step="0.01" defaultValue={Number(p?.budget_minor??100000)/100} required/></label>
   <label>Vehicle category<select name="category" defaultValue={p?.category_code??''}>
    <option value="">All categories</option>
    {p?.category_code&&!choices?.categories.some(c=>c.code===p.category_code)&&<option value={p.category_code}>Current category</option>}
    {choices?.categories.map(c=><option key={c.code} value={c.code}>{c.name}</option>)}
   </select></label>
   <label>Service route<select name="route" defaultValue={p?.route_id??''}>
    <option value="">All routes</option>
    {p?.route_id&&!choices?.routes.some(r=>r.id===p.route_id)&&<option value={p.route_id}>Current route</option>}
    {choices?.routes.map(r=><option key={r.id} value={r.id}>{r.pickup} → {r.dropoff}</option>)}
   </select></label>
   <label><input name="first" type="checkbox" defaultChecked={p?.first_ride}/> First ride only</label>
   <label><input name="enabled" type="checkbox" defaultChecked={p?.enabled}/> Enabled</label>
   {p&&<p>{p.uses} uses · Reserved {money(p.reserved)} · Completed {money(p.completed)}</p>}
   <button className="primary" disabled={busy||!choices}>{p?'Save campaign':'Create campaign'}</button>
  </form>;
 }
 return <details open className="surface matching"><summary>Promotions &amp; referrals</summary>
 {choicesError&&<p className="error" role="alert">Could not load vehicle categories or routes. Refresh the page before editing campaigns.</p>}
 {error&&<p className="error" role="alert">{error}</p>}<button className="secondary" disabled={busy} onClick={()=>void load()}>Refresh campaigns</button>
 <h3>Campaigns</h3>{data?.campaigns.map(form)}<h3>New campaign</h3>{form()}
 {data&&<><h3>Referral rewards</h3><form className="receipt" key={JSON.stringify(data.referralPolicy)} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void load({action:'referral',enabled:f.has('enabled'),rewardMinor:Math.round(Number(f.get('reward'))*100),budgetMinor:Math.round(Number(f.get('budget'))*100)});}}>
 <label><input type="checkbox" name="enabled" defaultChecked={data.referralPolicy.enabled}/> Enable referrals</label>
 <label>Referrer reward (LKR)<input name="reward" type="number" min="1" max="1000" step="0.01" defaultValue={data.referralPolicy.reward_minor/100} required/></label>
 <label>Referral budget (LKR)<input name="budget" type="number" min="1" step="0.01" defaultValue={Number(data.referralPolicy.budget_minor)/100} required/></label>
 <button className="primary" disabled={busy}>Save referral policy</button></form><p>{data.referralStats.total} registered · {data.referralStats.awarded} awarded · Reserved {money(data.referralStats.reserved)}</p>
 {data.rewardCodes.map(r=><p key={r.code}>{r.code} · {money(r.fixed_minor)} · {new Date(r.expires_at).toLocaleDateString()}</p>)}</>}
 </details>;
}
