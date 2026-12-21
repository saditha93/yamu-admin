import {useEffect,useState,type FormEvent} from 'react';
export type StaffScope='admin'|'dispatch'|'finance'|'support'|'verification';
const scopes=['dispatch','finance','support','verification'] as const;
type Data={staff:{id:string;name:string;scope:StaffScope;enabled:boolean}[];invites:{id:string;name:string;email:string;scope:StaffScope;expiresAt:string;usedAt?:string;revokedAt?:string}[]};
type Request=<T>(path:string,body?:object)=>Promise<T>;
export function Staff({request}:{request:Request}){
 const [data,setData]=useState<Data>();
 const [token,setToken]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 async function load(change?:object){
  setBusy(true);setError('');
  try{
   if(change){const result=await request<{token?:string}>('admin/staff',change);if(result.token)setToken(result.token);}
   setData(await request<Data>('admin/staff'));
  }catch{setError('Could not update staff access. Try again.');}
  finally{setBusy(false);}
 }
 useEffect(()=>{void load();},[]);
 function invite(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const form=new FormData(event.currentTarget);
  void load({action:'invite',name:form.get('name'),email:form.get('email'),scope:form.get('scope')});
 }
 return <div className="surface matching">
  <h3>Invite staff</h3>
  <form onSubmit={invite}>
   <label>Full name<input name="name" required maxLength={100}/></label>
   <label>Verified work email<input name="email" type="email" required/></label>
   <label>Role<select name="scope">{scopes.map(scope=><option key={scope}>{scope}</option>)}</select></label>
   <button disabled={busy} className="primary">Create invitation</button>
  </form>
  {token&&<div role="status"><p>Share this single-use code privately with the invited staff member. It expires in 24 hours.</p><input readOnly value={token} aria-label="Invitation code"/><button className="secondary" onClick={()=>setToken('')}>Dismiss</button></div>}
  {error&&<p className="error" role="alert">{error}</p>}
  <h3>Staff access</h3>
  {data?.staff.map(row=><div className="receipt" key={row.id}><strong>{row.name}</strong><span>{row.enabled?'Enabled':'Disabled'}</span>
   {row.scope==='admin'?<span>Administrator</span>:<select aria-label={'Role for '+row.name} value={row.scope} disabled={busy} onChange={e=>void load({action:'scope',id:row.id,scope:e.target.value})}>{scopes.map(scope=><option key={scope}>{scope}</option>)}</select>}
   {row.scope!=='admin'&&<button className="secondary" disabled={busy} onClick={()=>void load({action:'access',id:row.id,enabled:!row.enabled})}>{row.enabled?'Suspend access':'Restore access'}</button>}
  </div>)}
  <h3>Invitations</h3>
  {data?.invites.map(row=><div className="receipt" key={row.id}><strong>{row.name}</strong><span>{row.email} · {row.scope}</span>
   <span>{row.usedAt?'Accepted':row.revokedAt?'Revoked':Date.parse(row.expiresAt)<=Date.now()?'Expired':'Awaiting acceptance'}</span>
   {!row.usedAt&&!row.revokedAt&&Date.parse(row.expiresAt)>Date.now()&&<button className="secondary" disabled={busy} onClick={()=>void load({action:'revoke',id:row.id})}>Revoke</button>}
  </div>)}
 </div>;
}
