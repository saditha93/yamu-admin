import {useEffect,useRef,useState} from 'react';
import {recoveryLoop} from './recovery';

const labels={booking:'No driver found',payment:'Failed payment',request:'Booking service error',
 checkout:'Payment service error',api:'API error',driver:'Driver screen interrupted',rider:'Rider screen interrupted'};
type Kind=keyof typeof labels;
type Incident={kind:Kind;state:'open'|'reviewing'|'resolved';version:number;occurrences:number;latest:string;started:string};
type Snapshot={requests:number;errors:number;p95:number|null;databaseMs:number;incidents:Incident[];
 history:{kind:Kind;staff:string;at:string;state:string}[]};
type Request=<T>(path:string,body?:object,signal?:AbortSignal)=>Promise<T>;
const date=(v:string)=>new Date(v).toLocaleString('en-LK',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Colombo'});

export function useOperations(enabled:boolean,request:Request){
 const [data,setData]=useState<Snapshot>();
 const [checked,setChecked]=useState<Date>();
 const [offline,setOffline]=useState(false);
 const [message,setMessage]=useState('');
 const [busy,setBusy]=useState(false);
 const loop=useRef<ReturnType<typeof recoveryLoop>|undefined>(undefined);
 const api=useRef(request);
 api.current=request;
 useEffect(()=>{
   if(!enabled){setData(undefined);return;}
   const sync=recoveryLoop(async signal=>{
     try{
       const snapshot=await api.current<Snapshot>('admin/operations',undefined,signal);
       if(!signal.aborted){setData(snapshot);setChecked(new Date());setOffline(false);}
     }catch{if(!signal.aborted)setOffline(true);return false;}
   },()=>document.visibilityState==='visible'&&navigator.onLine);
   loop.current=sync;
   const resume=()=>{
     if(!navigator.onLine){sync.pause();setOffline(true);}
     else if(document.hidden)sync.pause();
     else void sync.refresh();
   };
   sync.connection(true);
   if(!navigator.onLine)setOffline(true);
   window.addEventListener('online',resume);
   window.addEventListener('offline',resume);
   document.addEventListener('visibilitychange',resume);
   return ()=>{
     sync.stop();
     window.removeEventListener('online',resume);
     window.removeEventListener('offline',resume);
     document.removeEventListener('visibilitychange',resume);
   };
 },[enabled]);
 async function act(item:Incident){
   if(offline||busy)return;
   setBusy(true);setMessage('');
   try{
     await request('admin/operations',{kind:item.kind,version:item.version,state:item.state==='open'?'reviewing':'resolved'});
   }catch{setMessage('Update not confirmed. Check the latest incident before trying again.');}
   finally{await loop.current?.refresh();setBusy(false);}
 }
 return {data,checked,offline,message,busy,act,refresh:()=>{setMessage('');void loop.current?.refresh();},
   count:data?.incidents.filter(i=>i.state!=='resolved').length??0};
}

export function Operations({model}:{model:ReturnType<typeof useOperations>}){
 const {data,checked,offline,busy,message,act,count}=model;
 const [history,setHistory]=useState(false);
 return <section className="surface matching" style={{display:'grid',gap:18,minWidth:0}}>
   <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:10}}>
     <h2>{offline?'Check interrupted':data?'Latest check':'Connecting'}</h2>
     <button className="secondary" onClick={model.refresh}>Refresh</button>
   </div>
   {offline&&<p role="alert">Service check unavailable. Retrying automatically.</p>}
   {message&&<p role="alert">{message}</p>}
   {!data&&!offline&&<p role="status" style={{textAlign:'center'}}>Checking services…</p>}
   {data&&<>
     <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(145px,100%),1fr))',gap:12}}>
       {Object.entries({'API requests':data.requests,'API time · p95':data.p95===null?'—':data.p95+' ms',
          'Server errors':data.errors,'Database query':data.databaseMs+' ms','Active incidents':count,'Checked at':checked?.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit'})??'—'}).map(([title,value])=>
         <div key={title} style={{padding:16,borderRadius:16,background:'#f1f6f4'}}>
           <small>{title}</small><div style={{fontSize:24,fontWeight:700,marginTop:6}}>{offline?'—':value}</div>
         </div>)}
     </div>
     <p className="sub">Last 15 minutes · Up to 2,000 requests on this API instance. Incident counts cover all instances.</p>
     <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
       {['Incidents','Recent actions'].map((label,index)=><button key={label} aria-pressed={history===!!index}
         className={history===!!index?'primary':'secondary'} onClick={()=>setHistory(!!index)}>{label}</button>)}
     </div>
     {history?<>{!data.history.length&&<p>No actions recorded yet.</p>}
       {data.history.map((h,i)=><div key={i}><strong>{labels[h.kind]}</strong> · {h.state==='resolved'?'Resolved':'Under review'}<div className="sub">{h.staff} · {date(h.at)}</div></div>)}</>:
       <>{!data.incidents.length&&<p>No incidents recorded yet.</p>}
       {data.incidents.map(item=><div key={item.kind} style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:12,borderTop:'1px solid #dde6e2',paddingTop:16}}>
         <div style={{flex:'1 1 230px'}}><strong>{labels[item.kind]}</strong>
           <div className="sub">{item.occurrences} {item.occurrences===1?'event':'events'} · Latest {date(item.latest)}</div></div>
         <span className={'pill '+(item.state==='resolved'?'pill-ok':'pill-warn')}>{item.state==='open'?'Open':item.state==='reviewing'?'Under review':'Resolved'}</span>
         {item.state!=='resolved'&&<button className="secondary" disabled={busy||offline} onClick={()=>void act(item)}>
           {item.state==='open'?'Start review':'Resolve'}</button>}
       </div>)}</>}
   </>}
 </section>;
}
