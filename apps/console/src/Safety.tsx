import {useEffect,useRef,useState} from 'react';
type Incident={id:string;category:string;tripId?:string;reporter:string;role:string;createdAt:string;acknowledgedAt?:string;resolvedAt?:string;resolution?:string;owner?:string;mine?:boolean;location?:{latitude:number;longitude:number;capturedAt:number}};
type Request=<T>(path:string,body?:object)=>Promise<T>;
export function Safety({request}:{request:Request}){
  const [items,setItems]=useState<Incident[]>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const [history,setHistory]=useState(false);
  const pending=useRef(false);
  const api=useRef(request);api.current=request;
  async function refresh(){if(pending.current)return;pending.current=true;try{setItems((await api.current<{incidents:Incident[]}>('admin/safety')).incidents);setError('');}catch(e){setError(e instanceof Error?e.message:'Safety queue unavailable.');}finally{pending.current=false;}}
  useEffect(()=>{void refresh();const timer=setInterval(()=>void refresh(),5000);return()=>clearInterval(timer);},[]);
  async function update(id:string,action:'acknowledge'|'resolve'){
    if(pending.current||busy)return;pending.current=true;setBusy(true);setError('');
    try{await api.current('admin/safety',{id,action,...(action==='resolve'?{resolution:drafts[id]}:{})});}catch(e){setError(e instanceof Error?e.message:'Could not update SOS.');}finally{pending.current=false;setBusy(false);void refresh();}
  }
  const active=items?.filter(item=>!item.resolvedAt)??[];
  return <section className="surface matching" style={{border:active.length?'2px solid #ab3627':undefined}}><h2>Safety &amp; SOS</h2><p role="status">{items?active.length+' active SOS incidents':'Checking safety queue…'}</p>
    <p>Monitor reported incidents, verify the situation and coordinate assistance. Staging incidents are test records.</p>
    {error&&<p role="alert" className="error">{error}</p>}
    <button className="secondary" onClick={()=>void refresh()}>Refresh incidents</button> <button className="secondary" onClick={()=>setHistory(value=>!value)}>{history?'Hide resolved':'Show resolved'}</button>
    {(history?items??[]:active).map(item=><article key={item.id} className="receipt"><strong>{item.category} · {item.resolvedAt?'Resolved':item.acknowledgedAt?'Acknowledged':'NEW SOS'}</strong><span>{item.reporter} · {item.role} · {new Date(item.createdAt).toLocaleString()}</span><span>Incident #{item.id.slice(0,8)} {item.tripId?'· Trip #'+item.tripId.slice(0,12):'· No active trip'}</span>
    {item.location?<a href={'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(item.location.latitude+','+item.location.longitude)} target="_blank" rel="noreferrer">Reported location · {new Date(item.location.capturedAt).toLocaleTimeString()}</a>:<span>Device location unavailable</span>}
    {item.owner&&<span>Assigned to {item.owner}</span>}{item.resolvedAt?<span>{item.resolution}</span>:!item.owner?<button className="primary" disabled={busy} onClick={()=>void update(item.id,'acknowledge')}>Acknowledge and assign to me</button>:item.mine&&<><label>Resolution<textarea value={drafts[item.id]??''} maxLength={1000} onChange={e=>setDrafts({...drafts,[item.id]:e.target.value})}/></label><button className="primary" disabled={busy||(drafts[item.id]?.trim().length??0)<3} onClick={()=>void update(item.id,'resolve')}>Resolve incident</button></>}
    </article>)}
  </section>;
}
