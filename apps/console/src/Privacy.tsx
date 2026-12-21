import {useEffect,useState} from 'react';
type Row={id:string;name:string;role:string;kind:'access'|'deletion';status:'pending'|'reviewing'|'closed';createdAt:string;note?:string};
type Request=<T>(path:string,body?:object)=>Promise<T>;
export function Privacy({request}:{request:Request}){
 const [rows,setRows]=useState<Row[]>([]);
 const [notes,setNotes]=useState<Record<string,string>>({});
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 async function load(change?:object){
  setBusy(true);setError('');
  try{setRows(await request<Row[]>('admin/privacy',change));}
  catch{setError('Could not load privacy requests. Try again.');}
  finally{setBusy(false);}
 }
 useEffect(()=>{void load();},[]);
 return <section className="surface matching">
  <div className="filters"><h3>Account privacy requests</h3><button className="secondary" disabled={busy} onClick={()=>void load()}>Refresh</button></div>
  {busy&&<p role="status">Updating…</p>}
  {error&&<p role="alert" className="error">{error}</p>}
  {!busy&&!rows.length&&<p>No requests yet.</p>}
  <div className="support-list">{rows.map(row=><article key={row.id}>
   <small>{new Date(row.createdAt).toLocaleDateString('en-LK')} · {row.role}</small>
   <h3>{row.name} · {row.kind==='access'?'Data access':'Account deletion'}</h3>
   <p>Status: {row.status}</p>{row.note&&<p>{row.note}</p>}
   {row.status!=='closed'&&<><label>Review note (visible to account holder)
     <textarea maxLength={1000} value={notes[row.id]??''} onChange={e=>setNotes(prev=>({...prev,[row.id]:e.target.value}))}/>
    </label>
    <button className="secondary" disabled={busy||(notes[row.id]?.trim().length??0)<3}
      onClick={()=>void load({id:row.id,action:row.status==='pending'?'reviewing':'closed',note:notes[row.id].trim()})}>
      {row.status==='pending'?'Start review':'Close request after handling'}
    </button></>}
  </article>)}</div>
 </section>;
}
