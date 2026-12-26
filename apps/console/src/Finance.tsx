import {useEffect,useState,useRef,type FormEvent} from 'react';
import {icons} from './heritageAssets';
type Balance={driverId:string;name:string;grossMinor:number;commissionMinor:number;discountMinor:number;paidMinor:number;netMinor:number;settledMinor:number;adjustedMinor:number;balanceMinor:number};
type Entry={id:string;driverId:string;actorId:string;kind:string;amountMinor:number;reference:string;createdAt:string};
type Data={commissionLimitMinor?:number;balances:Balance[];rates:{code:string;name:string;bps:number}[];entries:Entry[];changes:{code:string;actorId:string;previousBps:number;newBps:number;createdAt:string}[]};
const money=(n:number)=>new Intl.NumberFormat('en-LK',{style:'currency',currency:'LKR'}).format(n/100);
export function Finance({request}:{request:<T>(path:string,body?:object)=>Promise<T>}){
 const [data,setData]=useState<Data>();const [busy,setBusy]=useState(false);const [error,setError]=useState('');
 const [tab,setTab]=useState<'balances'|'rates'|'history'>('balances');
 const [query,setQuery]=useState('');
 const [page,setPage]=useState(1);
 const [expanded,setExpanded]=useState('');
 const pending=useRef<{id:string;key:string}|undefined>(undefined);
 async function load(body?:object){
  setBusy(true);setError('');
  try{setData(await request<Data>('admin/finance',body));return true;}
  catch(e){setError(e instanceof Error?e.message:'Finance unavailable');return false;}
  finally{setBusy(false);}
 }
 useEffect(()=>{void load();},[]);
 async function record(e:FormEvent<HTMLFormElement>,driverId:string){
  e.preventDefault();const form=e.currentTarget;const values=new FormData(form);
  const entry={action:'entry',driverId,kind:String(values.get('kind')),amountMinor:Math.round(Number(values.get('amount'))*100),reference:String(values.get('reference'))};
  if(!window.confirm('Record this financial transaction? '+money(entry.amountMinor)))return;
  const key=JSON.stringify(entry);
  if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
  if(await load({...entry,id:pending.current.id})){pending.current=undefined;form.reset();}
 }
 function exportReport(){
  if(!data)return;
  const rows=[['Driver','Gross LKR','Commission LKR','Net LKR','Settled LKR','Adjustments LKR','Balance LKR'],...data.balances.map(b=>[b.name,...[b.grossMinor,b.commissionMinor,b.netMinor,b.settledMinor,b.adjustedMinor,b.balanceMinor].map(n=>(n/100).toFixed(2))])];
  const csv=rows.map(row=>row.map(value=>'"'+(/^[=+@\-]/.test(value)&&isNaN(Number(value))?"'"+value:value).replaceAll('"','""')+'"').join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));const link=document.createElement('a');link.href=url;link.download='yamu-driver-balances.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 const filtered=data?.balances.filter(b=>b.name.toLowerCase().includes(query.trim().toLowerCase()))??[];
 const pageCount=Math.max(1,Math.ceil(filtered.length/10)),currentPage=Math.min(page,pageCount);
 const balances=filtered.slice((currentPage-1)*10,currentPage*10);
 const sum=(key:keyof Pick<Balance,'grossMinor'|'commissionMinor'|'netMinor'|'balanceMinor'>)=>data?.balances.reduce((total,b)=>total+b[key],0)??0;
 const metrics=[['Gross cash fares',sum('grossMinor'),'sky','cash'],['Commission',sum('commissionMinor'),'amber','receipt'],['Driver net earnings',sum('netMinor'),'emerald','chart'],['Net outstanding balance',sum('balanceMinor'),'coral','cash']] as const;
 return <section className="finance-page">
 <div className="finance-toolbar">
   <div><h2>Driver commissions &amp; settlements</h2><p>Commission applies when cash is confirmed. Existing receipts retain their recorded fees.</p></div>
   <div className="finance-tools">
     <button className="secondary admin-icon-button" aria-label="Refresh finance" title="Refresh finance" disabled={busy} onClick={()=>void load()}><span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{__html:icons.refresh}}/></button>
     <button className="secondary" disabled={!data||busy} onClick={exportReport}><span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{__html:icons.download}}/> Download CSV</button>
   </div>
 </div>
 {error&&<p role="alert" className="error">{error}</p>}
 <dl className="kpi-grid">
 {metrics.map(([label,value,tone,icon])=><div key={label} className={'surface kpi-card kpi-'+tone}><dt className="kpi-top">{label}<span className={'kpi-icon '+tone} aria-hidden="true" dangerouslySetInnerHTML={{__html:icons[icon]}}/></dt><dd className="kpi-value">{data?money(value):'—'}</dd></div>)}
 </dl>
 <div className="finance-tabs" role="group" aria-label="Finance views">{([{id:'balances',label:'Driver balances',icon:'cash'},{id:'rates',label:'Commission rates',icon:'settings'},{id:'history',label:'Transaction history',icon:'receipt'}] as const).map(item=><button key={item.id} type="button" className={tab===item.id?'primary':'secondary'} aria-pressed={tab===item.id} onClick={()=>setTab(item.id)}><span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{__html:icons[item.icon]}}/> {item.label}</button>)}</div>
 {!data&&busy&&<div className="dashboard-loading" role="status"><span aria-hidden="true"/>Loading finance…</div>}
 {data&&tab==='rates'&&<div className="finance-rate-grid">
 {data.rates.map(r=><form key={r.code+':'+r.bps} className="surface finance-card" onSubmit={e=>{e.preventDefault();const values=new FormData(e.currentTarget);void load({action:'rate',code:r.code,bps:Math.round(Number(values.get('rate'))*100)});}}>
 <h3>{r.name}</h3><label>Commission %<input name="rate" type="number" required min="0" max="100" step="0.01" defaultValue={r.bps/100}/></label>
 <button className="primary" disabled={busy}>Save commission</button></form>)}
 </div>}
 {data&&tab==='balances'&&<section className="surface finance-card">
 <label>Search drivers<input type="search" placeholder="Driver name" value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}}/></label>
 {!balances.length&&<p className="empty">No matching driver balances.</p>}
 {balances.map(b=>{
 const limit=data.commissionLimitMinor??150000;
 const ridesHidden=limit>0&&b.balanceMinor>=limit;
 return <div className="finance-balance" key={b.driverId}>
 <div className="finance-toolbar"><div><h3>{b.name} {ridesHidden&&<span style={{marginLeft:8,padding:'2px 8px',borderRadius:99,fontSize:11,background:'#FEE2E2',color:'#B91C1C',fontWeight:700}}>Rides Hidden (Unpaid)</span>}</h3><p>{b.balanceMinor<0?'Platform owes driver':'Outstanding'} · <strong>{money(Math.abs(b.balanceMinor))}</strong>{limit>0&&b.balanceMinor>0?` · Limit ${money(limit)}`:''}</p></div>
 <button className="secondary" aria-expanded={expanded===b.driverId} onClick={()=>setExpanded(v=>v===b.driverId?'':b.driverId)}>{expanded===b.driverId?'Close':'Record transaction'}</button></div>
 <dl className="finance-breakdown">{([['Gross',b.grossMinor],['Commission',b.commissionMinor],['Net',b.netMinor],['Platform-funded discounts',b.discountMinor],['Paid',b.paidMinor],['Settled',b.settledMinor],['Adjustments',b.adjustedMinor]] as const).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl>
 {expanded===b.driverId&&<form className="finance-card finance-entry-form" onSubmit={e=>void record(e,b.driverId)}>
 <label>Transaction<select name="kind"><option value="settlement">Cash settlement received</option><option value="payout">Platform payout recorded</option><option value="adjustment">Balance adjustment</option></select></label>
 <label>Amount (LKR)<input name="amount" type="number" step="0.01" required/></label>
 <label>Receipt reference or adjustment reason<input name="reference" required minLength={3} maxLength={200}/></label>
 <button className="primary" disabled={busy}>Record transaction</button></form>}
 </div>;})}
 {filtered.length>10&&<nav className="queue-pages" aria-label="Driver balance pages"><span>Page {currentPage} of {pageCount}</span><div><button className="secondary" disabled={currentPage===1} onClick={()=>setPage(currentPage-1)}>Previous</button><button className="secondary" disabled={currentPage===pageCount} onClick={()=>setPage(currentPage+1)}>Next</button></div></nav>}
 </section>}
 {data&&tab==='history'&&<div className="finance-history">
 <section className="surface finance-card"><h3>Recent transactions</h3>
 {!data.entries.length&&<p className="empty">No transactions recorded.</p>}
 {data.entries.map(e=><div className="finance-history-row" key={e.id}><span><strong>{data.balances.find(b=>b.driverId===e.driverId)?.name??'Driver'}</strong><small>{e.kind==='payout'?'Platform payout':e.kind==='settlement'?'Cash settlement':'Adjustment'} · {e.reference}</small><small>{new Date(e.createdAt).toLocaleString()}</small></span><strong>{money(e.amountMinor)}</strong></div>)}
 </section>
 <section className="surface finance-card"><h3>Rate change history</h3>
 {!data.changes.length&&<p className="empty">No rate changes recorded.</p>}
 {data.changes.map((c,i)=><div className="finance-history-row" key={i}><span><strong>{data.rates.find(rate=>rate.code===c.code)?.name??'Vehicle category'}</strong><small>{new Date(c.createdAt).toLocaleString()}</small></span><span>{c.previousBps/100}% → {c.newBps/100}%</span></div>)}
 </section></div>}
 </section>;
}
