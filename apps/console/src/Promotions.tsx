import {useEffect,useState,type FormEvent} from 'react';

type Campaign={
  code:string;enabled:boolean;percent:number;fixed_minor:number;expires_at:string;
  max_uses:number;per_rider:number;budget_minor:string;first_ride:boolean;
  category_code:string|null;route_id:string|null;uses:number;reserved:number;completed:number;
};
type Data={
  campaigns:Campaign[];
  referralPolicy:{enabled:boolean;reward_minor:number;budget_minor:string};
  referralStats:{total:number;awarded:number;reserved:number};
  rewardCodes:{code:string;enabled:boolean;fixed_minor:number;expires_at:string}[];
};

const money=(n:number)=>new Intl.NumberFormat('en-LK',{style:'currency',currency:'LKR',maximumFractionDigits:0}).format(n/100);

const PROMO_PRESETS = [
  {label:'Welcome 20%',code:'WELCOME20',percent:20,fixedLkr:0,maxUses:500,perRider:1,budgetLkr:50000,firstRide:true,category:''},
  {label:'Tuk LKR 100 Off',code:'TUK100',percent:0,fixedLkr:100,maxUses:300,perRider:3,budgetLkr:30000,firstRide:false,category:'tuk'},
  {label:'Weekend 15%',code:'WEEKEND15',percent:15,fixedLkr:0,maxUses:400,perRider:2,budgetLkr:40000,firstRide:false,category:''},
];

export function Promotions({request}:{request:<T>(path:string,body?:object)=>Promise<T>}){
  const [choices,setChoices]=useState<{categories:{code:string;name:string}[];routes:{id:string;pickup:string;dropoff:string}[]}>();
  const [choicesError,setChoicesError]=useState(false);
  const [data,setData]=useState<Data>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [preset,setPreset]=useState(PROMO_PRESETS[0]);

  async function load(body?:object,msg?:string){
    setBusy(true);setError('');setNotice('');
    try{
      setData(await request<Data>('admin/promotions',body));
      if(msg)setNotice(msg);
    }catch(e){
      setError(e instanceof Error?e.message:'Campaigns unavailable');
    }finally{setBusy(false);}
  }

  useEffect(()=>{
    let current=true;
    void load();
    void Promise.all([
      request<{categories:{code:string;name:string}[]}>('admin/categories'),
      request<{id:string;pickup:string;dropoff:string}[]>('admin/map-settings'),
    ]).then(([vehicles,routes])=>{if(current)setChoices({categories:vehicles.categories,routes});})
      .catch(()=>{if(current)setChoicesError(true);});
    return()=>{current=false;};
  },[]);

  function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const f=new FormData(e.currentTarget);
    const code=String(f.get('code')??'').trim().toUpperCase();
    void load({
      code,
      enabled:f.has('enabled'),
      percent:Number(f.get('percent')),
      fixedMinor:Math.round(Number(f.get('fixed'))*100),
      expiresAt:new Date(String(f.get('expiry'))).toISOString(),
      maxUses:Number(f.get('max')),
      perRider:Number(f.get('per')),
      budgetMinor:Math.round(Number(f.get('budget'))*100),
      firstRide:f.has('first'),
      categoryCode:f.get('category')||null,
      routeId:f.get('route')||null,
    },`Saved promotion ${code}.`);
  }

  function quickToggle(p:Campaign){
    void load({
      code:p.code,
      enabled:!p.enabled,
      percent:p.percent,
      fixedMinor:p.fixed_minor,
      expiresAt:p.expires_at,
      maxUses:p.max_uses,
      perRider:p.per_rider,
      budgetMinor:Number(p.budget_minor),
      firstRide:p.first_ride,
      categoryCode:p.category_code,
      routeId:p.route_id,
    },`${p.code} ${!p.enabled?'activated':'paused'}.`);
  }

  const activeCount=data?.campaigns.filter(c=>c.enabled&&Date.parse(c.expires_at)>Date.now()).length??0;
  const totalUses=data?.campaigns.reduce((s,c)=>s+c.uses,0)??0;
  const totalSpend=data?.campaigns.reduce((s,c)=>s+c.completed,0)??0;

  function renderForm(p?:Campaign){
    const expired=p?Date.parse(p.expires_at)<=Date.now():false;
    const statusLabel=!p?'New':expired?'Expired':p.enabled?'Active':'Paused';
    const statusBg=!p?'#FEF3C7':expired?'#FEE2E2':p.enabled?'#D1FAE5':'#F3F4F6';
    const statusColor=!p?'#92400E':expired?'#991B1B':p.enabled?'#065F46':'#374151';
    const usePct=p?Math.min(100,Math.round((p.uses/Math.max(1,p.max_uses))*100)):0;
    const budPct=p?Math.min(100,Math.round((p.completed/Math.max(1,Number(p.budget_minor)))*100)):0;
    const defaultExpiry=new Date(Date.parse(p?.expires_at??new Date(Date.now()+14*86400000).toISOString())-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16);

    return <form key={p?JSON.stringify(p):'new-'+preset.code} className="receipt" style={{borderTop:`4px solid ${p?(p.enabled&&!expired?'#0F766E':'#9CA3AF'):'#E8A838'}`,display:'grid',gap:10}} onSubmit={save}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8}}>
        <div>
          <strong style={{fontSize:16,color:'#0F3D3E'}}>{p?p.code:'+ Create New Campaign'}</strong>
          {p&&<div style={{fontSize:13,fontWeight:700,color:'#B45309'}}>{p.fixed_minor>0?`${money(p.fixed_minor)} OFF`:`${p.percent}% OFF`}{p.category_code?` · ${p.category_code}`:' · All rides'}{p.first_ride?' · First ride':''}</div>}
        </div>
        <div style={{display:'flex',gap:6,alignItems:'center'}}>
          <span style={{background:statusBg,color:statusColor,padding:'3px 10px',borderRadius:999,fontSize:12,fontWeight:700}}>{statusLabel}</span>
          {p&&!expired&&<button type="button" className="secondary" disabled={busy} style={{padding:'4px 10px',fontSize:12}} onClick={()=>quickToggle(p)}>{p.enabled?'Pause':'Activate'}</button>}
        </div>
      </div>

      {!p&&<div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
        {PROMO_PRESETS.map(pr=><button key={pr.code} type="button" className="secondary" style={{padding:'4px 10px',fontSize:12}} onClick={()=>setPreset(pr)}>{pr.label}</button>)}
      </div>}

      {p&&<div style={{background:'#FBF8F3',borderRadius:10,padding:'8px 10px',display:'grid',gap:6,fontSize:12}}>
        <div style={{display:'flex',justifyContent:'space-between'}}><span>Uses: <strong>{p.uses} / {p.max_uses}</strong></span><span>{usePct}%</span></div>
        <div style={{height:6,borderRadius:99,background:'#E5DFD3',overflow:'hidden'}}><div style={{width:`${usePct}%`,height:'100%',background:'#0F766E'}}/></div>
        <div style={{display:'flex',justifyContent:'space-between'}}><span>Spend: <strong>{money(p.completed)} / {money(Number(p.budget_minor))}</strong> (Reserved {money(p.reserved)})</span><span>{budPct}%</span></div>
        <div style={{height:6,borderRadius:99,background:'#E5DFD3',overflow:'hidden'}}><div style={{width:`${budPct}%`,height:'100%',background:'#E8A838'}}/></div>
      </div>}

      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8}}>
        <label>Promo Code<input name="code" defaultValue={p?.code??preset.code} readOnly={!!p} required pattern="[A-Za-z0-9]{3,24}"/></label>
        <label>Expiry (local time)<input name="expiry" type="datetime-local" required defaultValue={defaultExpiry}/></label>
        <label>% Discount<input name="percent" type="number" min="0" max="100" defaultValue={p?.percent??preset.percent} required/></label>
        <label>Fixed Discount (LKR)<input name="fixed" type="number" min="0" max="100000" step="1" defaultValue={p?p.fixed_minor/100:preset.fixedLkr} required/></label>
        <label>Total Uses Cap<input name="max" type="number" min="1" max="100000" defaultValue={p?.max_uses??preset.maxUses} required/></label>
        <label>Uses Per Rider<input name="per" type="number" min="1" max="100" defaultValue={p?.per_rider??preset.perRider} required/></label>
        <label>Total Budget (LKR)<input name="budget" type="number" min="1" step="10" defaultValue={p?Number(p.budget_minor)/100:preset.budgetLkr} required/></label>
        <label>Vehicle Category<select name="category" defaultValue={p?.category_code??preset.category}>
          <option value="">All categories</option>
          {p?.category_code&&!choices?.categories.some(c=>c.code===p.category_code)&&<option value={p.category_code}>Current category</option>}
          {choices?.categories.map(c=><option key={c.code} value={c.code}>{c.name}</option>)}
        </select></label>
      </div>
      <label>Service Area / Route<select name="route" defaultValue={p?.route_id??''}>
        <option value="">All service areas</option>
        {p?.route_id&&!choices?.routes.some(r=>r.id===p.route_id)&&<option value={p.route_id}>Current route</option>}
        {choices?.routes.map(r=><option key={r.id} value={r.id}>{r.pickup} → {r.dropoff}</option>)}
      </select></label>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:10}}>
        <div style={{display:'flex',gap:14}}>
          <label style={{display:'flex',alignItems:'center',gap:5}}><input name="first" type="checkbox" defaultChecked={p?p.first_ride:preset.firstRide}/> First ride only</label>
          <label style={{display:'flex',alignItems:'center',gap:5}}><input name="enabled" type="checkbox" defaultChecked={p?p.enabled:true}/> Active</label>
        </div>
        <button className="primary" disabled={busy||!choices}>{p?'Save Changes':'Launch Campaign'}</button>
      </div>
    </form>;
  }

  return <details open className="surface matching">
    <summary>Promotions, Discounts &amp; Referrals</summary>
    {choicesError&&<p className="error" role="alert">Could not load vehicle categories or routes. Refresh the page before editing campaigns.</p>}
    {error&&<p className="error" role="alert">{error}</p>}
    {notice&&<p style={{padding:'10px 14px',borderRadius:10,background:'#E4F3EB',color:'#0F3D3E',fontWeight:700}}>{notice}</p>}
    {!data&&!error&&<div className="dashboard-loading" role="status"><span aria-hidden="true"/><p>Loading promotions…</p></div>}

    {/* Summary KPI Strip */}
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:10,marginBottom:16}}>
      <div style={{background:'#FBF8F3',border:'1px solid #E5DFD3',borderRadius:12,padding:'12px 14px'}}>
        <div style={{fontSize:12,color:'#526666'}}>Active Campaigns</div>
        <div style={{fontSize:22,fontWeight:800,color:'#0F3D3E'}}>{activeCount}</div>
      </div>
      <div style={{background:'#FBF8F3',border:'1px solid #E5DFD3',borderRadius:12,padding:'12px 14px'}}>
        <div style={{fontSize:12,color:'#526666'}}>Total Redemptions</div>
        <div style={{fontSize:22,fontWeight:800,color:'#0F3D3E'}}>{totalUses}</div>
      </div>
      <div style={{background:'#FBF8F3',border:'1px solid #E5DFD3',borderRadius:12,padding:'12px 14px'}}>
        <div style={{fontSize:12,color:'#526666'}}>Discount Funded</div>
        <div style={{fontSize:22,fontWeight:800,color:'#B45309'}}>{money(totalSpend)}</div>
      </div>
      <div style={{background:'#FBF8F3',border:'1px solid #E5DFD3',borderRadius:12,padding:'12px 14px'}}>
        <div style={{fontSize:12,color:'#526666'}}>Referrals Awarded</div>
        <div style={{fontSize:22,fontWeight:800,color:'#0F766E'}}>{data?.referralStats.awarded??0} / {data?.referralStats.total??0}</div>
      </div>
    </div>

    <div style={{marginBottom:12}}>
      <button className="secondary" disabled={busy} onClick={()=>void load()}>Refresh campaigns</button>
    </div>

    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(320px,1fr))',gap:16}}>
      {data?.campaigns.map(renderForm)}
      {renderForm()}
    </div>

    {data&&<div style={{marginTop:24}}>
      <h3>Referral Wallet Rewards</h3>
      <form className="receipt" style={{maxWidth:540,display:'grid',gap:10,borderTop:'4px solid #0F3D3E'}} key={JSON.stringify(data.referralPolicy)} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void load({action:'referral',enabled:f.has('enabled'),rewardMinor:Math.round(Number(f.get('reward'))*100),budgetMinor:Math.round(Number(f.get('budget'))*100)},'Saved referral reward policy.');}}>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10}}>
          <label>Reward per Referral (LKR)<input name="reward" type="number" min="1" max="5000" step="10" defaultValue={data.referralPolicy.reward_minor/100} required/></label>
          <label>Total Referral Budget (LKR)<input name="budget" type="number" min="1" step="100" defaultValue={Number(data.referralPolicy.budget_minor)/100} required/></label>
        </div>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
          <label style={{display:'flex',alignItems:'center',gap:6}}><input type="checkbox" name="enabled" defaultChecked={data.referralPolicy.enabled}/> Enable automatic referral credits</label>
          <button className="primary" disabled={busy}>Save Referral Policy</button>
        </div>
        <p style={{margin:0,fontSize:13,color:'#526666'}}>{data.referralStats.total} registered · {data.referralStats.awarded} awarded · Reserved {money(data.referralStats.reserved)}</p>
      </form>
      {data.rewardCodes.length>0&&<div style={{marginTop:10,display:'flex',gap:8,flexWrap:'wrap'}}>
        {data.rewardCodes.map(r=><span key={r.code} style={{background:'#FBF8F3',border:'1px solid #E5DFD3',borderRadius:10,padding:'6px 10px',fontSize:12}}>{r.code} · <strong>{money(r.fixed_minor)}</strong> · exp {new Date(r.expires_at).toLocaleDateString()}</span>)}
      </div>}
    </div>}
  </details>;
}
