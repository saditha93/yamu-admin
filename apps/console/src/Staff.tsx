import {useEffect,useState,type FormEvent} from 'react';

export type StaffScope='admin'|'dispatch'|'finance'|'support'|'verification';
const scopes:{value:StaffScope;label:string;desc:string}[]=[
  {value:'admin',label:'Administrator (Full Access)',desc:'All operations, pricing, finance, staff & roles'},
  {value:'dispatch',label:'Dispatch Operator',desc:'Live fleet, trips, offers, broadcast & schedules'},
  {value:'finance',label:'Finance Officer',desc:'Commission ledger, payouts, settlements & refunds'},
  {value:'support',label:'Customer Support',desc:'Rider CRM, feedback, lost items & SOS safety'},
  {value:'verification',label:'KYC Verification',desc:'Driver & vehicle document review and approvals'},
];

const PERM_META:{key:string;label:string;desc:string}[]=[
  {key:'dispatch',label:'Dispatch & Trips',desc:'Assign drivers, monitor active rides & schedules'},
  {key:'finance',label:'Finance & Payouts',desc:'Commission ledger, settlements & driver payouts'},
  {key:'pricing',label:'Pricing & Categories',desc:'Vehicle tiers, surge zones, geofences & packages'},
  {key:'promotions',label:'Promotions & Referrals',desc:'Create discount codes & referral reward budgets'},
  {key:'verification',label:'Driver KYC Review',desc:'Approve or reject driver & vehicle documents'},
  {key:'analytics',label:'Analytics & Reports',desc:'View KPIs, revenue charts & completion metrics'},
  {key:'broadcast',label:'Driver Broadcasts',desc:'Send targeted announcements to drivers'},
  {key:'refunds',label:'Refunds & Wallet',desc:'Issue card refunds & rider wallet credits'},
  {key:'roles',label:'Staff & Roles',desc:'Invite admins/staff & manage role permissions'},
];

const ROLE_PRESETS=[
  {label:'Super Admin',code:'super_admin',name:'Super Admin',description:'Full platform access across all operations, finance, and settings',permissions:PERM_META.map(p=>p.key)},
  {label:'Operations Lead',code:'ops_lead',name:'Operations Manager',description:'Manages live dispatch, pricing, surge, and broadcasts',permissions:['dispatch','pricing','analytics','broadcast']},
  {label:'Finance Manager',code:'finance_mgr',name:'Finance Manager',description:'Manages commission ledger, payouts, refunds, and analytics',permissions:['finance','refunds','analytics']},
  {label:'Support Specialist',code:'support_lead',name:'Support Specialist',description:'Handles rider support, lost items, and wallet refunds',permissions:['refunds','analytics','broadcast']},
  {label:'KYC Officer',code:'kyc_officer',name:'KYC Verification Officer',description:'Reviews and approves driver & vehicle onboarding documents',permissions:['verification','analytics']},
];

type CustomRole={code:string;name:string;description:string;permissions:string[]};
type Data={
  staff:{id:string;name:string;scope:StaffScope;enabled:boolean}[];
  invites:{id:string;name:string;email:string;scope:StaffScope;expiresAt:string;usedAt?:string;revokedAt?:string}[];
};
type Request=<T>(path:string,body?:object)=>Promise<T>;

const slugify=(raw:string)=>raw.toLowerCase().replace(/[^a-z0-9_-]+/g,'_').replace(/^[^a-z]+/,'').slice(0,32);

export function Staff({request}:{request:Request}){
  const [data,setData]=useState<Data>();
  const [roles,setRoles]=useState<CustomRole[]>([]);
  const [token,setToken]=useState('');
  const [copied,setCopied]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');

  // Controlled Role Editor state (fixes React synthetic event reset + auto-slugifies uppercase/spaces)
  const [roleCode,setRoleCode]=useState('');
  const [roleName,setRoleName]=useState('');
  const [roleDesc,setRoleDesc]=useState('');
  const [selectedPerms,setSelectedPerms]=useState<string[]>(['dispatch','analytics']);

  async function load(change?:object,msg?:string){
    setBusy(true);setError('');setNotice('');
    try{
      if(change){
        const result=await request<{token?:string}>('admin/staff',change);
        if(result.token){setToken(result.token);setCopied(false);}
      }
      const [staffData,roleList]=await Promise.all([
        request<Data>('admin/staff'),
        request<CustomRole[]>('admin/roles').catch(()=>[]),
      ]);
      setData(staffData);setRoles(roleList);
      if(msg)setNotice(msg);
    }catch(e){
      setError(e instanceof Error?e.message:'Could not update staff access. Try again.');
    }finally{setBusy(false);}
  }

  useEffect(()=>{void load();},[]);

  async function invite(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const formEl=event.currentTarget;
    const form=new FormData(formEl);
    const name=String(form.get('name')||'').trim();
    const email=String(form.get('email')||'').trim();
    const scope=String(form.get('scope')||'dispatch');
    await load({action:'invite',name,email,scope},`Invitation created for ${name} (${scope}).`);
    formEl.reset();
  }

  async function saveRole(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const cleanCode=slugify(roleCode||roleName);
    const cleanName=roleName.trim();
    if(cleanCode.length<2){setError('Role code must start with a letter and have at least 2 characters (e.g. admin, ops_lead).');return;}
    if(cleanName.length<2){setError('Enter a role name (at least 2 characters).');return;}
    if(!selectedPerms.length){setError('Select at least one permission for this role.');return;}
    setBusy(true);setError('');setNotice('');
    try{
      const updated=await request<CustomRole[]>('admin/roles',{
        code:cleanCode,
        name:cleanName,
        description:roleDesc.trim(),
        permissions:selectedPerms,
      });
      setRoles(updated);
      setNotice(`Saved role "${cleanName}" (${cleanCode}).`);
      setRoleCode('');setRoleName('');setRoleDesc('');setSelectedPerms(['dispatch','analytics']);
    }catch(e){
      setError(e instanceof Error?e.message:'Could not save role. Check the fields and try again.');
    }finally{setBusy(false);}
  }

  function togglePerm(key:string){
    setSelectedPerms(prev=>prev.includes(key)?prev.filter(p=>p!==key):[...prev,key]);
  }

  function applyPreset(p:typeof ROLE_PRESETS[number]){
    setRoleCode(p.code);setRoleName(p.name);setRoleDesc(p.description);setSelectedPerms([...p.permissions]);setError('');
  }

  function editRole(r:CustomRole){
    setRoleCode(r.code);setRoleName(r.name);setRoleDesc(r.description||'');setSelectedPerms([...r.permissions]);setError('');setNotice(`Editing role "${r.name}" — update permissions below and click Save Role.`);
  }

  function copyToken(){
    void navigator.clipboard?.writeText(token).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),2500);}).catch(()=>{});
  }

  const adminCount=data?.staff.filter(s=>s.scope==='admin'&&s.enabled).length??0;
  const pendingInvites=data?.invites.filter(i=>!i.usedAt&&!i.revokedAt&&Date.parse(i.expiresAt)>Date.now()).length??0;

  return <div className="surface matching" style={{display:'grid',gap:20}}>
    <div>
      <h2 style={{margin:'0 0 4px',color:'#0F3D3E'}}>Staff, Admins &amp; Role Access Control</h2>
      <p style={{margin:0,color:'#526666',fontSize:14}}>Invite new Administrators or scoped staff members, manage active access, and create custom permission roles.</p>
    </div>

    {/* KPI Strip */}
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:10}}>
      <div style={{background:'#FBF8F3',border:'1px solid #E5DFD3',borderRadius:12,padding:'12px 14px'}}>
        <div style={{fontSize:12,color:'#526666'}}>Total Staff</div>
        <div style={{fontSize:22,fontWeight:800,color:'#0F3D3E'}}>{data?.staff.length??0}</div>
      </div>
      <div style={{background:'#FBF8F3',border:'1px solid #E5DFD3',borderRadius:12,padding:'12px 14px'}}>
        <div style={{fontSize:12,color:'#526666'}}>Active Admins</div>
        <div style={{fontSize:22,fontWeight:800,color:'#0F766E'}}>{adminCount}</div>
      </div>
      <div style={{background:'#FBF8F3',border:'1px solid #E5DFD3',borderRadius:12,padding:'12px 14px'}}>
        <div style={{fontSize:12,color:'#526666'}}>Pending Invites</div>
        <div style={{fontSize:22,fontWeight:800,color:'#B45309'}}>{pendingInvites}</div>
      </div>
      <div style={{background:'#FBF8F3',border:'1px solid #E5DFD3',borderRadius:12,padding:'12px 14px'}}>
        <div style={{fontSize:12,color:'#526666'}}>Custom Roles</div>
        <div style={{fontSize:22,fontWeight:800,color:'#0F3D3E'}}>{roles.length}</div>
      </div>
    </div>

    {error&&<p className="error" role="alert" style={{margin:0}}>{error}</p>}
    {notice&&<p role="status" style={{margin:0,padding:'10px 14px',borderRadius:10,background:'#E4F3EB',color:'#0F3D3E',fontWeight:700}}>{notice}</p>}
    {!data&&!error&&<div className="dashboard-loading" role="status"><span aria-hidden="true"/><p>Loading staff &amp; roles…</p></div>}

    {/* Invite Admin / Staff Card */}
    <form className="receipt" style={{borderTop:'4px solid #0F3D3E',display:'grid',gap:12}} onSubmit={e=>void invite(e)}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:8}}>
        <strong style={{fontSize:16,color:'#0F3D3E'}}>+ Invite Admin or Staff Member</strong>
        <span style={{fontSize:12,color:'#526666'}}>Single-use 24h code · Requires MFA sign-in</span>
      </div>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(200px,1fr))',gap:10}}>
        <label>Full Name<input name="name" placeholder="e.g. Kamal Perera" required maxLength={100}/></label>
        <label>Verified Work Email<input name="email" type="email" placeholder="name@yamu.taxi" required/></label>
        <label>Access Level / Scope
          <select name="scope" defaultValue="admin">
            {scopes.map(s=><option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </label>
      </div>
      <div style={{display:'flex',justifyContent:'flex-end'}}>
        <button disabled={busy} className="primary">Generate Invitation Code</button>
      </div>
    </form>

    {token&&<div role="status" style={{background:'#FEF3C7',border:'1.5px solid #E8A838',borderRadius:14,padding:16,display:'grid',gap:10}}>
      <strong style={{color:'#0F3D3E'}}>Single-Use Staff Invitation Code (Expires in 24h)</strong>
      <p style={{margin:0,fontSize:13,color:'#526666'}}>Share this code privately with the invited person. They sign in to <code>admin-staging.yamu.taxi</code> with their invited email + MFA, then paste this code to activate access.</p>
      <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        <input readOnly value={token} aria-label="Invitation code" style={{flex:1,minWidth:240,fontFamily:'monospace',fontWeight:700}}/>
        <button type="button" className="primary" onClick={copyToken}>{copied?'Copied ✓':'Copy Code'}</button>
        <button type="button" className="secondary" onClick={()=>setToken('')}>Dismiss</button>
      </div>
    </div>}

    {/* Active Staff List */}
    <div>
      <h3 style={{margin:'0 0 10px',color:'#0F3D3E'}}>Active Staff &amp; Administrators</h3>
      <div style={{display:'grid',gap:10}}>
        {data?.staff.map(row=><div className="receipt" key={row.id} style={{display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:12,borderLeft:`4px solid ${row.scope==='admin'?'#0F3D3E':row.enabled?'#0F766E':'#DC2626'}`}}>
          <div>
            <strong style={{fontSize:15,color:'#0F3D3E'}}>{row.name}</strong>
            <div style={{display:'flex',gap:8,alignItems:'center',marginTop:4}}>
              <span style={{padding:'2px 9px',borderRadius:99,fontSize:11,fontWeight:700,background:row.enabled?'#D1FAE5':'#FEE2E2',color:row.enabled?'#065F46':'#991B1B'}}>{row.enabled?'Enabled':'Suspended'}</span>
              <span style={{padding:'2px 9px',borderRadius:99,fontSize:11,fontWeight:700,background:row.scope==='admin'?'#FEF3C7':'#E0F2FE',color:row.scope==='admin'?'#92400E':'#075985'}}>{row.scope==='admin'?'Administrator':row.scope}</span>
            </div>
          </div>
          <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
            <select aria-label={'Role for '+row.name} value={row.scope} disabled={busy} onChange={e=>void load({action:'scope',id:row.id,scope:e.target.value},`Updated ${row.name} to ${e.target.value}.`)}>
              {scopes.map(s=><option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
            <button className="secondary" disabled={busy} onClick={()=>void load({action:'access',id:row.id,enabled:!row.enabled},`${row.name} ${row.enabled?'suspended':'restored'}.`)}>{row.enabled?'Suspend':'Restore'}</button>
          </div>
        </div>)}
      </div>
    </div>

    {/* Invitations */}
    {!!data?.invites.length&&<div>
      <h3 style={{margin:'0 0 10px',color:'#0F3D3E'}}>Recent Invitations</h3>
      <div style={{display:'grid',gap:8}}>
        {data.invites.map(row=>{
          const pending=!row.usedAt&&!row.revokedAt&&Date.parse(row.expiresAt)>Date.now();
          const label=row.usedAt?'Accepted':row.revokedAt?'Revoked':pending?'Awaiting acceptance':'Expired';
          return <div className="receipt" key={row.id} style={{display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:10}}>
            <div>
              <strong>{row.name}</strong> <span style={{color:'#526666',fontSize:13}}>({row.email})</span>
              <div style={{fontSize:12,color:'#526666'}}>Role: <strong>{row.scope}</strong> · Status: <strong>{label}</strong></div>
            </div>
            {pending&&<button className="secondary" disabled={busy} onClick={()=>void load({action:'revoke',id:row.id},`Revoked invitation for ${row.email}.`)}>Revoke</button>}
          </div>;
        })}
      </div>
    </div>}

    {/* Custom Roles & Permissions Studio */}
    <div>
      <h3 style={{margin:'0 0 10px',color:'#0F3D3E'}}>Custom Roles &amp; Permissions Matrix</h3>
      {roles.length>0&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(270px,1fr))',gap:12,marginBottom:16}}>
        {roles.map(r=><div className="receipt" key={r.code} style={{borderTop:'4px solid #E8A838',display:'grid',gap:8}}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:8}}>
            <div>
              <strong style={{fontSize:15,color:'#0F3D3E'}}>{r.name}</strong>
              <div style={{fontSize:12,color:'#526666'}}>code: <code>{r.code}</code></div>
            </div>
            <button type="button" className="secondary" style={{padding:'4px 10px',fontSize:12}} onClick={()=>editRole(r)}>Edit</button>
          </div>
          {!!r.description&&<p style={{margin:0,fontSize:13,color:'#526666'}}>{r.description}</p>}
          <div style={{display:'flex',flexWrap:'wrap',gap:5}}>
            {r.permissions.map(p=><span key={p} style={{background:'#E4F3EB',color:'#0F3D3E',padding:'2px 8px',borderRadius:99,fontSize:11,fontWeight:700}}>{p}</span>)}
          </div>
        </div>)}
      </div>}

      <form className="receipt" style={{borderTop:'4px solid #0F766E',display:'grid',gap:12}} onSubmit={e=>void saveRole(e)}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:8}}>
          <strong style={{fontSize:16,color:'#0F3D3E'}}>{roles.some(r=>r.code===slugify(roleCode))?'Edit Custom Role':'+ Create Custom Role'}</strong>
          <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
            {ROLE_PRESETS.map(p=><button key={p.code} type="button" className="secondary" style={{padding:'4px 10px',fontSize:12}} onClick={()=>applyPreset(p)}>{p.label}</button>)}
          </div>
        </div>

        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(200px,1fr))',gap:10}}>
          <label>Role Name
            <input value={roleName} onChange={e=>{const v=e.target.value;setRoleName(v);if(!roleCode||roleCode===slugify(roleName))setRoleCode(slugify(v));}} placeholder="e.g. Regional Admin" required maxLength={60}/>
          </label>
          <label>Role Code (auto-formatted lowercase)
            <input value={roleCode} onChange={e=>setRoleCode(slugify(e.target.value))} placeholder="e.g. regional_admin" required maxLength={32}/>
          </label>
          <label>Description
            <input value={roleDesc} onChange={e=>setRoleDesc(e.target.value)} placeholder="What this role manages" maxLength={200}/>
          </label>
        </div>

        <div>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
            <strong style={{fontSize:13,color:'#0F3D3E'}}>Permissions ({selectedPerms.length} / {PERM_META.length} selected)</strong>
            <div style={{display:'flex',gap:8}}>
              <button type="button" className="secondary" style={{padding:'3px 10px',fontSize:12}} onClick={()=>setSelectedPerms(PERM_META.map(p=>p.key))}>Select All</button>
              <button type="button" className="secondary" style={{padding:'3px 10px',fontSize:12}} onClick={()=>setSelectedPerms([])}>Clear</button>
            </div>
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(210px,1fr))',gap:8}}>
            {PERM_META.map(perm=>{
              const active=selectedPerms.includes(perm.key);
              return <label key={perm.key} style={{display:'flex',alignItems:'flex-start',gap:8,padding:'9px 11px',borderRadius:10,cursor:'pointer',border:`1.5px solid ${active?'#0F766E':'#E5DFD3'}`,background:active?'#E4F3EB':'#FBF8F3'}}>
                <input type="checkbox" checked={active} onChange={()=>togglePerm(perm.key)} style={{marginTop:2}}/>
                <div>
                  <div style={{fontWeight:700,fontSize:13,color:'#0F3D3E'}}>{perm.label}</div>
                  <div style={{fontSize:11,color:'#526666'}}>{perm.desc}</div>
                </div>
              </label>;
            })}
          </div>
        </div>

        <div style={{display:'flex',justifyContent:'flex-end',gap:8}}>
          {!!(roleCode||roleName)&&<button type="button" className="secondary" onClick={()=>{setRoleCode('');setRoleName('');setRoleDesc('');setSelectedPerms(['dispatch','analytics']);}}>Reset</button>}
          <button disabled={busy} className="primary">Save Role</button>
        </div>
      </form>
    </div>
  </div>;
}
