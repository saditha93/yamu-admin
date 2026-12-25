import {useEffect,useState,type FormEvent} from 'react';
export type StaffScope='admin'|'dispatch'|'finance'|'support'|'verification';
const scopes=['dispatch','finance','support','verification'] as const;
const allPerms=['dispatch','finance','pricing','promotions','verification','analytics','broadcast','refunds','roles'] as const;
type CustomRole={code:string;name:string;description:string;permissions:string[]};
type Data={staff:{id:string;name:string;scope:StaffScope;enabled:boolean}[];invites:{id:string;name:string;email:string;scope:StaffScope;expiresAt:string;usedAt?:string;revokedAt?:string}[]};
type Request=<T>(path:string,body?:object)=>Promise<T>;
export function Staff({request}:{request:Request}){
 const [data,setData]=useState<Data>();
 const [roles,setRoles]=useState<CustomRole[]>([]);
 const [token,setToken]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 async function load(change?:object){
  setBusy(true);setError('');
  try{
   if(change){const result=await request<{token?:string}>('admin/staff',change);if(result.token)setToken(result.token);}
   const [staffData,roleList]=await Promise.all([request<Data>('admin/staff'),request<CustomRole[]>('admin/roles').catch(()=>[])]);
   setData(staffData);setRoles(roleList);
  }catch{setError('Could not update staff access. Try again.');}
  finally{setBusy(false);}
 }
 async function saveRole(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const form=new FormData(event.currentTarget);
  const permissions=allPerms.filter(p=>form.has('perm_'+p));
  if(!permissions.length){setError('Select at least one permission for this role.');return;}
  setBusy(true);setError('');
  try{
   setRoles(await request<CustomRole[]>('admin/roles',{
    code:String(form.get('code')||'').trim().toLowerCase(),
    name:String(form.get('name')||'').trim(),
    description:String(form.get('description')||'').trim(),
    permissions,
   }));
   event.currentTarget.reset();
  }catch(e){setError(e instanceof Error?e.message:'Could not create role.');}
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
  <h3>Roles &amp; permissions</h3>
  {roles.map(r=><div className="receipt" key={r.code}><strong>{r.name} ({r.code})</strong><span>{r.description||'Custom staff role'}</span><small>{r.permissions.join(' · ')}</small></div>)}
  <h3>Create custom role</h3>
  <form className="receipt" onSubmit={e=>void saveRole(e)}>
   <label>Role code<input name="code" placeholder="regional_lead" required pattern="[a-z][a-z0-9_-]{1,31}"/></label>
   <label>Role name<input name="name" placeholder="Regional Manager" required maxLength={60}/></label>
   <label>Description<input name="description" placeholder="Manages regional operations & pricing" maxLength={200}/></label>
   <div style={{display:'flex',flexWrap:'wrap',gap:'8px 14px'}}>
    {allPerms.map(perm=><label key={perm} style={{display:'inline-flex',alignItems:'center',gap:6}}><input type="checkbox" name={'perm_'+perm} defaultChecked={perm==='dispatch'||perm==='analytics'}/> {perm}</label>)}
   </div>
   <button disabled={busy} className="primary">Create role</button>
  </form>
 </div>;
}
