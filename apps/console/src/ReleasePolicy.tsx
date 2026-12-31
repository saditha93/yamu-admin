import {useEffect,useState,type FormEvent} from 'react';

type Rules={enabled:boolean;minimum:number;threshold:number;minutes:number};
type Rate={name:string;plate:string|null;releases:number;outcomes:number};
type Review=Rate & {
  id:string;createdAt:string;reason:'vehicle'|'pickup'|'personal';until:string|null;
  appeal:string|null;decision:'excuse'|'uphold'|'disabled'|null;response:string|null;
};
type Report={policy:Rules;rates:Rate[];cases:Review[];more:boolean};
const path='admin/release-policy';
const reasons={vehicle:'Vehicle problem',pickup:'Pickup inaccessible',personal:'Personal emergency'};
const percentage=(r:Rate)=>(100*r.releases/r.outcomes).toFixed(1)+'%';
const grid={display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,160px),1fr))',gap:12};

export function ReleasePolicy({request}:{request:<T>(path:string,body?:object)=>Promise<T>}){
  const [data,setData]=useState<Report>();
  const [page,setPage]=useState(1);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [status,setStatus]=useState('');
  async function load(number:number,body?:object){
    setBusy(true);setError('');setStatus('');
    try{
      if(body){
        await request(path,body);
        setStatus('Saved. The dispatch rules have been updated.');
      }
      const fresh=await request<Report>(path+'?page='+number);
      setData(fresh);setPage(number);
    }catch(e){setError(e instanceof Error?e.message:'Cannot load cancellation reviews.');}
    finally{setBusy(false);}
  }
  useEffect(()=>{void load(1);},[]);
  function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const enabled=form.has('enabled');
    if(data?.policy.enabled&&!enabled&&!window.confirm('Remove all cancellation pauses and close pending reviews?'))return;
    void load(1,{action:'policy',enabled,minimum:Number(form.get('minimum')),threshold:Number(form.get('threshold')),minutes:Number(form.get('minutes'))});
  }
  return <section className="surface matching" style={{display:'grid',gap:16}}>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:8}}>
      <h2>Driver cancellations</h2>
      <button className="secondary" disabled={busy} onClick={()=>void load(page)}>Refresh</button>
    </div>
    {error&&<p role="alert" className="error">{error}</p>}
    {status&&<p role="status">{status}</p>}
    {!data&&busy&&<div className="dashboard-loading" role="status"><span/>Loading reviews…</div>}
    {data&&<>
      <form className="receipt" style={{display:'grid',gap:12}} onSubmit={save} key={JSON.stringify(data.policy)}>
        <label style={{display:'flex',alignItems:'center',gap:10}}>
          <input type="checkbox" style={{width:18,minHeight:18}} name="enabled" defaultChecked={data.policy.enabled}/>
          Enable warnings and temporary offer pauses
        </label>
        <small>Over the last 30 days, we divide pickups given up by the driver by the total of those pickups and completed rides. Rider cancellations, dispatch cancellations and no-shows are excluded.</small>
        <div style={grid}>
          <label>Minimum outcomes<input name="minimum" required type="number" min={2} max={500} defaultValue={data.policy.minimum}/></label>
          <label>Cancellation rate (%)<input name="threshold" required type="number" min={1} max={100} defaultValue={data.policy.threshold}/></label>
          <label>Pause (minutes)<input name="minutes" required type="number" min={1} max={1440} defaultValue={data.policy.minutes}/></label>
        </div>
        <small>The first qualifying cancellation triggers a warning. Further qualifying cancellations within 30 days pause new offers. Changes apply to future cancellations.</small>
        <button className="primary" disabled={busy} style={{justifySelf:'start'}}>Save cancellation policy</button>
      </form>
      <h3>Appeals and decisions</h3>
      {!data.cases.length&&<p>No cases on this page.</p>}
      {data.cases.map(c=><article className="receipt" key={c.id} style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
        <strong>{c.name} · {c.plate} · {percentage(c)}</strong>
        <small>{new Date(c.createdAt).toLocaleString()} · {reasons[c.reason]} · {c.releases} of {c.outcomes}</small>
        <b>{c.decision==='excuse'?'Excused':c.decision==='disabled'?'Policy disabled':c.until?
          (Date.parse(c.until)>Date.now()?'Offers paused until '+new Date(c.until).toLocaleString():'Pause ended'):'Warning'}</b>
        {c.appeal&&<p>Driver appeal · {c.appeal}</p>}
        {c.response&&<p>{c.decision==='uphold'?'Upheld':'Reviewed'} · {c.response}</p>}
        {(!c.decision||c.decision==='uphold')&&<form style={{display:'grid',gap:8}} onSubmit={event=>{
          event.preventDefault();
          const decision=((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value;
          if(!decision)return;
          const response=String(new FormData(event.currentTarget).get('response')).trim();
          if(window.confirm(decision==='excuse'?'Exclude this cancellation from the rate and lift its pause?':'Uphold this decision and send the response?'))
            void load(page,{action:'review',id:c.id,decision,response});
        }}>
          <label>Response to driver<input name="response" required minLength={3} maxLength={400}/></label>
          <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
            <button className="secondary" disabled={busy} value="excuse">{c.until?'Excuse and reinstate':'Excuse warning'}</button>
            {c.appeal&&!c.decision&&<button className="secondary" disabled={busy} value="uphold">Uphold decision</button>}
          </div>
        </form>}
      </article>)}
      <h3>Drivers with cancellations · 30 days</h3>
      {!data.rates.length&&<p>No cancellations on this page.</p>}
      {data.rates.map((r,i)=><div key={i} style={grid}><strong>{r.name} · {r.plate}</strong><span>{r.releases} of {r.outcomes} · {percentage(r)}</span></div>)}
      <div className="filters">
        <button disabled={busy||page===1} onClick={()=>void load(page-1)}>Previous</button>
        <span>Page {page}</span>
        <button disabled={busy||!data.more} onClick={()=>void load(page+1)}>Next</button>
      </div>
    </>}
  </section>;
}
