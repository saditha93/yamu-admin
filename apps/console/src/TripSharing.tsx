import {useEffect,useState} from 'react';
type Share={role:string;createdAt:string;expiresAt:string};
export function TripSharing({id,request}:{id:string;request:(path:string,body?:object)=>Promise<unknown>}){
  const [shares,setShares]=useState<Share[]>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  async function load(){
    setError('');setBusy(true);
    try{setShares((await request('admin/trips/'+id+'/sharing') as {shares:Share[]}).shares);}
    catch(e){setError(e instanceof Error?e.message:'Could not check trip sharing.');}
    finally{setBusy(false);}
  }
  useEffect(()=>{void load();},[id]);
  async function revoke(){
    setBusy(true);setError('');
    try{await request('admin/trips/'+id+'/sharing',{});await load();}
    catch(e){setError(e instanceof Error?e.message:'Could not revoke links.');}
    finally{setBusy(false);}
  }
  return <section className="receipt"><strong>Trip sharing</strong>
    <span>{shares===undefined?'Checking links…':shares.length+' active links'}</span>
    {shares?.map(s=><span key={s.role}>{s.role} · expires {new Date(s.expiresAt).toLocaleTimeString()}</span>)}
    <button className="secondary" disabled={busy} onClick={()=>void load()}>Refresh sharing</button>
    {!!shares?.length&&<button className="secondary" disabled={busy} onClick={()=>void revoke()}>Revoke all trip links</button>}
    {!!error&&<p role="alert" className="error">{error}</p>}
  </section>;
}
