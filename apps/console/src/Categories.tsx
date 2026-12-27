import {useEffect,useState,type FormEvent} from 'react';

type Category={
  code:string;name:string;seats:number;multiplier:number;enabled:boolean;
  firstKmIncluded:number;firstKmMinor:number;extraKmMinor:number;perMinMinor:number;minFareMinor:number;
  promoBadge:string|null;imageUrl:string|null;sortOrder:number;
};
type Driver={driverId:string;name:string;vehicle:string;plate:string;categoryCode:string;status:string};
type Data={categories:Category[];drivers:Driver[]};
type Request=<T>(path:string,body?:object)=>Promise<T>;

const money=(minor:number)=>new Intl.NumberFormat('en-LK',{style:'currency',currency:'LKR',maximumFractionDigits:0}).format(minor/100);

const accentFor=(code:string)=>
  code==='tuk'?'#0F766E':
  code==='flex'||code==='economy'?'#0284C7':
  code==='van'||code==='xl'?'#6D28D9':'#B45309';

function VehicleThumb({code,imageUrl}:{code:string;imageUrl:string|null}){
  if(imageUrl){
    return <img src={imageUrl} alt={code} style={{width:62,height:42,objectFit:'cover',borderRadius:10,border:'1px solid #E5DFD3',background:'#FBF8F3'}}/>;
  }
  const color=accentFor(code);
  if(code==='tuk'){
    return <svg width="62" height="42" viewBox="0 0 64 42" style={{borderRadius:10,background:'#E6F4F1',padding:2}}>
      <path d="M12 29 L16 14 Q18 9 26 9 L44 9 Q50 9 52 16 L54 29 Z" fill={color}/>
      <rect x="20" y="13" width="13" height="8" rx="2" fill="#FBF8F3"/>
      <rect x="35" y="13" width="11" height="8" rx="2" fill="#E8A838"/>
      <circle cx="19" cy="31" r="5" fill="#172626"/><circle cx="19" cy="31" r="2" fill="#FBF8F3"/>
      <circle cx="47" cy="31" r="5" fill="#172626"/><circle cx="47" cy="31" r="2" fill="#FBF8F3"/>
    </svg>;
  }
  if(code==='xl'||code==='van'){
    return <svg width="62" height="42" viewBox="0 0 64 42" style={{borderRadius:10,background:'#EEF2FF',padding:2}}>
      <path d="M8 29 L10 13 Q11 9 16 9 L48 9 Q54 9 56 17 L57 29 Z" fill={color}/>
      <rect x="14" y="13" width="10" height="8" rx="2" fill="#FBF8F3"/>
      <rect x="27" y="13" width="10" height="8" rx="2" fill="#FBF8F3"/>
      <rect x="40" y="13" width="11" height="8" rx="2" fill="#FDE68A"/>
      <circle cx="18" cy="31" r="5" fill="#172626"/><circle cx="18" cy="31" r="2" fill="#FBF8F3"/>
      <circle cx="47" cy="31" r="5" fill="#172626"/><circle cx="47" cy="31" r="2" fill="#FBF8F3"/>
    </svg>;
  }
  return <svg width="62" height="42" viewBox="0 0 64 42" style={{borderRadius:10,background:'#FEF3C7',padding:2}}>
    <path d="M9 28 L13 20 L21 12 L43 12 L51 20 L56 28 Z" fill={color}/>
    <path d="M22 15 L31 15 L31 20 L16 20 Z" fill="#FBF8F3"/>
    <path d="M33 15 L42 15 L48 20 L33 20 Z" fill="#FBF8F3"/>
    <circle cx="19" cy="30" r="5" fill="#172626"/><circle cx="19" cy="30" r="2" fill="#FBF8F3"/>
    <circle cx="46" cy="30" r="5" fill="#172626"/><circle cx="46" cy="30" r="2" fill="#FBF8F3"/>
  </svg>;
}

function estimateCategoryFare(c:Category,km:number,mins:number,surgePct:number){
  const surge=surgePct/100;
  if(c.firstKmMinor>0||c.extraKmMinor>0){
    const extraKm=Math.max(0,km-c.firstKmIncluded);
    const raw=Math.round((c.firstKmMinor+extraKm*c.extraKmMinor+mins*c.perMinMinor)*surge);
    return Math.max(c.minFareMinor,raw);
  }
  // Fallback preview using standard baseline LKR 200 + 100/km
  return Math.round((20000+km*10000)*(c.multiplier/100)*surge);
}

const PRESETS = [
  {label:'Tuk Preset',code:'tuk',name:'Yamu Tuk',seats:3,multiplier:75,firstKmIncluded:1,firstKmLkr:120,extraKmLkr:85,perMinLkr:2,minFareLkr:120,promoBadge:'Budget',sortOrder:10},
  {label:'Flex Preset',code:'flex',name:'Yamu Flex',seats:3,multiplier:88,firstKmIncluded:1,firstKmLkr:180,extraKmLkr:110,perMinLkr:3,minFareLkr:180,promoBadge:'A/C Value',sortOrder:20},
  {label:'Standard Preset',code:'standard',name:'Yamu Standard',seats:4,multiplier:100,firstKmIncluded:1,firstKmLkr:250,extraKmLkr:140,perMinLkr:4,minFareLkr:250,promoBadge:'Popular',sortOrder:30},
  {label:'XL Van Preset',code:'xl',name:'Yamu XL Van',seats:6,multiplier:150,firstKmIncluded:1,firstKmLkr:400,extraKmLkr:195,perMinLkr:5,minFareLkr:400,promoBadge:'Group',sortOrder:40},
];

export function Categories({request}:{request:Request}){
  const [data,setData]=useState<Data>();
  const [error,setError]=useState('');
  const [savedNotice,setSavedNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [simKm,setSimKm]=useState(6);
  const [simMin,setSimMin]=useState(15);
  const [simSurge,setSimSurge]=useState(100);
  const [preset,setPreset]=useState(PRESETS[0]);

  async function load(body?:object,msg?:string){
    setBusy(true);setError('');setSavedNotice('');
    try{
      setData(await request<Data>('admin/categories',body));
      if(msg)setSavedNotice(msg);
    }catch(e){
      setError(e instanceof Error?e.message:'Could not load categories.');
    }finally{setBusy(false);}
  }
  useEffect(()=>{void load();},[]);

  function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    const code=String(form.get('code')??'').trim().toLowerCase();
    const name=String(form.get('name')??'').trim();
    void load({
      action:'save',
      code,
      name,
      seats:Number(form.get('seats')),
      multiplier:Number(form.get('multiplier')||100),
      enabled:form.has('enabled'),
      firstKmIncluded:Number(form.get('firstKmIncluded')||1),
      firstKmMinor:Math.round(Number(form.get('firstKmLkr')||0)*100),
      extraKmMinor:Math.round(Number(form.get('extraKmLkr')||0)*100),
      perMinMinor:Math.round(Number(form.get('perMinLkr')||0)*100),
      minFareMinor:Math.round(Number(form.get('minFareLkr')||0)*100),
      promoBadge:String(form.get('promoBadge')??'').trim()||null,
      imageUrl:String(form.get('imageUrl')??'').trim()||null,
      sortOrder:Number(form.get('sortOrder')||10),
    },`Saved pricing & settings for ${name}.`);
  }

  return <details open className="surface matching">
    <summary>Vehicle Categories &amp; Tiered Pricing Studio</summary>
    <p>Configure independent <strong>First km price</strong>, <strong>Extra km rate</strong>, <strong>Per-minute rate</strong>, <strong>Minimum fare</strong>, promo badges, and custom vehicle images for each category. Set First km &amp; Extra km to <code>0</code> to fall back to route multiplier %.</p>
    {error&&<p role="alert" className="error">{error}</p>}
    {savedNotice&&<p style={{padding:'10px 14px',borderRadius:10,background:'#E4F3EB',color:'#0F3D3E',fontWeight:700}}>{savedNotice}</p>}
    {!data&&!error&&<div className="dashboard-loading" role="status"><span aria-hidden="true"/><p>Loading vehicle categories…</p></div>}

    {/* Live Fare Simulator */}
    <div style={{background:'#FBF8F3',border:'1px solid #E5DFD3',borderRadius:14,padding:16,marginBottom:18}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:12,marginBottom:12}}>
        <strong style={{color:'#0F3D3E',fontSize:15}}>Live Fare Calculator Preview</strong>
        <div style={{display:'flex',gap:12,flexWrap:'wrap',alignItems:'center'}}>
          <label style={{display:'flex',alignItems:'center',gap:6,fontSize:13}}>Distance (km)
            <input type="number" min={0.5} max={200} step={0.5} value={simKm} onChange={e=>setSimKm(Number(e.target.value)||0)} style={{width:72}}/>
          </label>
          <label style={{display:'flex',alignItems:'center',gap:6,fontSize:13}}>Time (min)
            <input type="number" min={0} max={600} step={1} value={simMin} onChange={e=>setSimMin(Number(e.target.value)||0)} style={{width:68}}/>
          </label>
          <label style={{display:'flex',alignItems:'center',gap:6,fontSize:13}}>Surge (%)
            <input type="number" min={100} max={200} step={10} value={simSurge} onChange={e=>setSimSurge(Number(e.target.value)||100)} style={{width:72}}/>
          </label>
        </div>
      </div>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(175px,1fr))',gap:10}}>
        {data?.categories.map(c=>{
          const est=estimateCategoryFare(c,simKm,simMin,simSurge);
          const custom=c.firstKmMinor>0||c.extraKmMinor>0;
          return <div key={'sim-'+c.code} style={{background:'#fff',border:'1px solid #E5DFD3',borderTop:`3px solid ${accentFor(c.code)}`,borderRadius:12,padding:'10px 12px',display:'flex',alignItems:'center',gap:10}}>
            <VehicleThumb code={c.code} imageUrl={c.imageUrl}/>
            <div style={{minWidth:0}}>
              <div style={{fontWeight:700,fontSize:13,color:'#0F3D3E'}}>{c.name} {!c.enabled&&<span style={{color:'#991B1B',fontSize:11}}>(Off)</span>}</div>
              <div style={{fontWeight:800,fontSize:15,color:'#0A2B2C'}}>{money(est)}</div>
              <div style={{fontSize:11,color:'#526666'}}>{custom?`1st ${c.firstKmIncluded}km ${money(c.firstKmMinor)} + ${money(c.extraKmMinor)}/km`:`Route × ${c.multiplier}%`}</div>
            </div>
          </div>;
        })}
      </div>
    </div>

    {/* Category Cards */}
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(320px,1fr))',gap:16}}>
      {data?.categories.map(c=><form key={c.code+JSON.stringify(c)} className="receipt category-card" style={{borderTop:`4px solid ${accentFor(c.code)}`,display:'grid',gap:10}} onSubmit={save}>
        <input type="hidden" name="code" value={c.code}/>
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10}}>
          <div style={{display:'flex',alignItems:'center',gap:10}}>
            <VehicleThumb code={c.code} imageUrl={c.imageUrl}/>
            <div>
              <strong style={{fontSize:16,color:'#0F3D3E'}}>{c.name}</strong>
              <div style={{fontSize:12,color:'#526666'}}>code: <code>{c.code}</code> · {c.seats} seats {c.promoBadge?`· 🏷️ ${c.promoBadge}`:''}</div>
            </div>
          </div>
          <span className={c.enabled?'category-pill active':'category-pill'}>{c.enabled?'Live':'Disabled'}</span>
        </div>

        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8}}>
          <label>Display Name<input name="name" defaultValue={c.name} required maxLength={50}/></label>
          <label>Seats<input name="seats" type="number" min={1} max={12} defaultValue={c.seats} required/></label>
          <label>First km Included<input name="firstKmIncluded" type="number" min={0} max={50} step="0.5" defaultValue={c.firstKmIncluded??1}/></label>
          <label>First km Price (LKR)<input name="firstKmLkr" type="number" min={0} max={100000} step="5" defaultValue={(c.firstKmMinor??0)/100}/></label>
          <label>Extra km Rate (LKR/km)<input name="extraKmLkr" type="number" min={0} max={50000} step="5" defaultValue={(c.extraKmMinor??0)/100}/></label>
          <label>Time Rate (LKR/min)<input name="perMinLkr" type="number" min={0} max={5000} step="1" defaultValue={(c.perMinMinor??0)/100}/></label>
          <label>Minimum Fare (LKR)<input name="minFareLkr" type="number" min={0} max={100000} step="10" defaultValue={(c.minFareMinor??0)/100}/></label>
          <label>Fallback Multiplier (%)<input name="multiplier" type="number" min={50} max={400} defaultValue={c.multiplier} required/></label>
          <label>Promo Badge (optional)<input name="promoBadge" placeholder="Popular / 15% OFF" maxLength={32} defaultValue={c.promoBadge??''}/></label>
          <label>Sort Order<input name="sortOrder" type="number" min={0} max={999} defaultValue={c.sortOrder??10}/></label>
        </div>
        <label>Vehicle Image URL (optional HTTPS — leave blank for built-in art)
          <input name="imageUrl" placeholder="https://..." defaultValue={c.imageUrl??''}/>
        </label>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10}}>
          <label style={{display:'flex',alignItems:'center',gap:6}}><input name="enabled" type="checkbox" defaultChecked={c.enabled}/> Available to riders</label>
          <button disabled={busy} className="primary">Save {c.name}</button>
        </div>
      </form>)}

      {/* Add New Category Card with 1-Click Sri Lanka Presets */}
      <form key={'new-'+preset.code} className="receipt category-card category-card-new" style={{borderTop:'4px solid #E8A838',display:'grid',gap:10}} onSubmit={save}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
          <strong style={{fontSize:16,color:'#0F3D3E'}}>+ Add New Vehicle Category</strong>
          <span className="category-pill">New tier</span>
        </div>
        <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
          {PRESETS.map(p=><button key={p.code} type="button" className="secondary" style={{padding:'4px 10px',fontSize:12}} onClick={()=>setPreset(p)}>{p.label}</button>)}
        </div>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8}}>
          <label>Code<input name="code" defaultValue={preset.code} required pattern="[a-z][a-z0-9-]{1,23}"/></label>
          <label>Display Name<input name="name" defaultValue={preset.name} required maxLength={50}/></label>
          <label>Seats<input name="seats" type="number" min={1} max={12} defaultValue={preset.seats} required/></label>
          <label>First km Included<input name="firstKmIncluded" type="number" min={0} max={50} step="0.5" defaultValue={preset.firstKmIncluded}/></label>
          <label>First km Price (LKR)<input name="firstKmLkr" type="number" min={0} max={100000} step="5" defaultValue={preset.firstKmLkr}/></label>
          <label>Extra km Rate (LKR/km)<input name="extraKmLkr" type="number" min={0} max={50000} step="5" defaultValue={preset.extraKmLkr}/></label>
          <label>Time Rate (LKR/min)<input name="perMinLkr" type="number" min={0} max={5000} step="1" defaultValue={preset.perMinLkr}/></label>
          <label>Minimum Fare (LKR)<input name="minFareLkr" type="number" min={0} max={100000} step="10" defaultValue={preset.minFareLkr}/></label>
          <label>Fallback Multiplier (%)<input name="multiplier" type="number" min={50} max={400} defaultValue={preset.multiplier} required/></label>
          <label>Promo Badge<input name="promoBadge" defaultValue={preset.promoBadge} maxLength={32}/></label>
        </div>
        <label>Vehicle Image URL (optional)<input name="imageUrl" placeholder="https://..."/></label>
        <input type="hidden" name="sortOrder" value={preset.sortOrder}/>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
          <label style={{display:'flex',alignItems:'center',gap:6}}><input name="enabled" type="checkbox" defaultChecked/> Enable immediately</label>
          <button className="primary" disabled={busy}>Create Category</button>
        </div>
      </form>
    </div>

    <h3 style={{marginTop:24}}>Assign Verified Drivers to Categories</h3>
    <div className="category-grid">
      {data?.drivers.map(d=><form className="receipt category-card" key={d.driverId+d.categoryCode} onSubmit={e=>{e.preventDefault();void load({action:'assign',driverId:d.driverId,code:new FormData(e.currentTarget).get('category')},`Assigned ${d.name}.`);}}>
        <strong>{d.name} · {d.vehicle} · {d.plate}</strong>
        <label>Category<select name="category" defaultValue={d.categoryCode} disabled={d.status!=='approved'}>{data.categories.map(c=><option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
        <button className="secondary" disabled={busy||d.status!=='approved'}>Assign category</button>
      </form>)}
    </div>
  </details>;
}
