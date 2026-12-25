import {useEffect,useState,type FormEvent} from 'react';
type Category={code:string;name:string;seats:number;multiplier:number;enabled:boolean};
type Driver={driverId:string;name:string;vehicle:string;plate:string;categoryCode:string;status:string};
type Data={categories:Category[];drivers:Driver[]};
type Request=<T>(path:string,body?:object)=>Promise<T>;
const accentFor=(code:string)=>code==='tuk'?'var(--vivid-emerald)':code==='flex'||code==='economy'?'var(--vivid-sky)':code==='van'||code==='xl'?'var(--vivid-violet)':'var(--brand-accent)';
export function Categories({request}:{request:Request}){
 const [data,setData]=useState<Data>();const [error,setError]=useState('');const [busy,setBusy]=useState(false);
 async function load(body?:object){setBusy(true);setError('');try{setData(await request<Data>('admin/categories',body));}catch(e){setError(e instanceof Error?e.message:'Could not load categories.');}finally{setBusy(false);}}
 useEffect(()=>{void load();},[]);
 function save(e:FormEvent<HTMLFormElement>){e.preventDefault();const form=new FormData(e.currentTarget);void load({action:'save',code:form.get('code'),name:form.get('name'),seats:Number(form.get('seats')),multiplier:Number(form.get('multiplier')),enabled:form.has('enabled')});}
 return <details open className="surface matching"><summary>Vehicle categories &amp; pricing</summary><p>Fare percentage applies to the configured service-area base and per-kilometre rates. Existing quotes retain their original tariff.</p>{error&&<p role="alert" className="error">{error}</p>}
 <div className="category-grid">
  {data?.categories.map(c=><form key={c.code+JSON.stringify(c)} className="receipt category-card" style={{borderTopColor:accentFor(c.code)}} onSubmit={save}>
   <input type="hidden" name="code" value={c.code}/>
   <div className="category-card-head"><strong>{c.name}</strong><span className={c.enabled?'category-pill active':'category-pill'}>{c.multiplier}% · {c.seats} seats</span></div>
   <div className="category-card-fields">
    <label>Name<input name="name" defaultValue={c.name} required maxLength={50}/></label>
    <label>Seats<input name="seats" type="number" min={1} max={12} defaultValue={c.seats} required/></label>
    <label>Fare %<input name="multiplier" type="number" min={50} max={400} defaultValue={c.multiplier} required/></label>
   </div>
   <label><input name="enabled" type="checkbox" defaultChecked={c.enabled}/> Available for new quotes</label>
   <button disabled={busy} className="primary">Save category</button>
  </form>)}
  <form className="receipt category-card category-card-new" onSubmit={save}>
   <div className="category-card-head"><strong>Add category</strong><span className="category-pill">New tier</span></div>
   <div className="category-card-fields">
    <label>Code<input name="code" placeholder="tuk" required pattern="[a-z][a-z0-9-]{1,23}"/></label>
    <label>Name<input name="name" placeholder="Tuk-Tuk" required maxLength={50}/></label>
    <label>Seats<input name="seats" type="number" min={1} max={12} defaultValue={3} required/></label>
    <label>Fare %<input name="multiplier" type="number" min={50} max={400} defaultValue={75} required/></label>
   </div>
   <label><input name="enabled" type="checkbox"/> Available</label>
   <button className="primary" disabled={busy}>Add category</button>
  </form>
 </div>
 <h3>Assign verified vehicles</h3>
 <div className="category-grid">
  {data?.drivers.map(d=><form className="receipt category-card" key={d.driverId+d.categoryCode} onSubmit={e=>{e.preventDefault();void load({action:'assign',driverId:d.driverId,code:new FormData(e.currentTarget).get('category')});}}>
   <strong>{d.name} · {d.vehicle} · {d.plate}</strong>
   <label>Category<select name="category" defaultValue={d.categoryCode} disabled={d.status!=='approved'}>{data.categories.map(c=><option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
   <button className="secondary" disabled={busy||d.status!=='approved'}>Assign category</button>
  </form>)}
 </div>
 </details>;
}
