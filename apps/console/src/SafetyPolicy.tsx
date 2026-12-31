import {useEffect,useState} from 'react';

type Policy={ratings:boolean;checks:boolean;reminders:boolean;minutes:number;version:number;count:number;average:number|null};
const choices=[
 ['reminders','Trip sharing reminders','Let people choose whether to see a reminder before sharing a trip.'],
 ['checks','Long stop check-ins','Offer a private check-in during a ride when the app is open and GPS updates are continuous.'],
 ['ratings','Passenger ratings','Allow drivers to rate completed personal rides. Riders see an average after five ratings.']
] as const;

export function SafetyPolicy({request}:{request:<T>(path:string,body?:object)=>Promise<T>}){
 const [data,setData]=useState<Policy>();
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [saved,setSaved]=useState(false);
 async function load(body?:object){
   setBusy(true);setError('');setSaved(false);
   try{setData(await request<Policy>('admin/safety-policy',body));setSaved(!!body);}
   catch(e){setError(e instanceof Error?e.message:'Unable to update safeguards. Please reload.');}
   finally{setBusy(false);}
 }
 useEffect(()=>{void load();},[]);
 return <section className="surface matching" style={{display:'grid',gap:16}}>
   <div className="filters"><h2>Trip safeguards</h2><button className="secondary" disabled={busy} onClick={()=>void load()}>Reload</button></div>
   <p>Reminders and check-ins are optional. Neither sends messages or alerts dispatch automatically.</p>
   {error&&<p role="alert" className="error">{error}</p>}
   {!data&&busy&&<div className="dashboard-loading" role="status"><span/>Loading safeguards…</div>}
   {data&&<form key={data.version} onChange={()=>setSaved(false)} style={{display:'grid',gap:16}} onSubmit={e=>{
     e.preventDefault();
     const form=new FormData(e.currentTarget);
     void load({ratings:form.has('ratings'),checks:form.has('checks'),reminders:form.has('reminders'),minutes:Number(form.get('minutes')),version:data.version});
   }}>
     <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,230px),1fr))',gap:12}}>
       {choices.map(([key,label,hint])=><article key={key} className="receipt">
         <label style={{display:'flex',alignItems:'center',gap:8}}><input style={{width:20,height:20}} type="checkbox" name={key} defaultChecked={data[key]}/>{label}</label>
         <p>{hint}</p>
         {key==='checks'&&<label>Minutes stopped<input name="minutes" type="number" required min={3} max={30} defaultValue={data.minutes}/></label>}
         {key==='ratings'&&<strong>{data.count} {data.count===1?'rating':'ratings'} {data.average!=null&&' · '+data.average+' / 5'}</strong>}
       </article>)}
     </div>
     <button className="primary" style={{justifySelf:'start'}} disabled={busy}>Save safeguards</button>
     {saved&&<p role="status">Safeguards saved</p>}
   </form>}
 </section>;
}
