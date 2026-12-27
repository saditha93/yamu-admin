import {useEffect,useState,useRef,type FormEvent} from 'react';
import {icons} from './heritageAssets';

type Balance={driverId:string;name:string;grossMinor:number;commissionMinor:number;discountMinor:number;paidMinor:number;netMinor:number;settledMinor:number;adjustedMinor:number;balanceMinor:number;onlineGrossMinor?:number;onlinePaidMinor?:number;onlinePayableMinor?:number};
type Entry={id:string;driverId:string;actorId:string;kind:string;amountMinor:number;reference:string;createdAt:string};
type Data={commissionLimitMinor?:number;balances:Balance[];rates:{code:string;name:string;bps:number}[];entries:Entry[];changes:{code:string;actorId:string;previousBps:number;newBps:number;createdAt:string}[]};

const money=(n:number)=>new Intl.NumberFormat('en-LK',{style:'currency',currency:'LKR'}).format(n/100);
const RATE_PRESETS=[10,12,15,18,20];

export function Finance({request}:{request:<T>(path:string,body?:object)=>Promise<T>}){
  const [data,setData]=useState<Data>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [tab,setTab]=useState<'balances'|'net'|'rates'|'history'>('balances');
  const [query,setQuery]=useState('');
  const [balanceFilter,setBalanceFilter]=useState<'all'|'locked'|'owes'|'owed'>('all');
  const [page,setPage]=useState(1);
  const [expanded,setExpanded]=useState('');
  const [draftAmount,setDraftAmount]=useState('');
  const pending=useRef<{id:string;key:string}|undefined>(undefined);

  async function load(body?:object,msg?:string){
    setBusy(true);setError('');setNotice('');
    try{
      setData(await request<Data>('admin/finance',body));
      if(msg)setNotice(msg);
      return true;
    }catch(e){
      setError(e instanceof Error?e.message:'Finance unavailable');
      return false;
    }finally{setBusy(false);}
  }

  useEffect(()=>{void load();},[]);

  async function record(e:FormEvent<HTMLFormElement>,driverId:string,driverName:string){
    e.preventDefault();
    const form=e.currentTarget;
    const values=new FormData(form);
    const entry={action:'entry',driverId,kind:String(values.get('kind')),amountMinor:Math.round(Number(values.get('amount'))*100),reference:String(values.get('reference'))};
    if(!window.confirm(`Record ${entry.kind} of ${money(entry.amountMinor)} for ${driverName}?`))return;
    const key=JSON.stringify(entry);
    if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    if(await load({...entry,id:pending.current.id},`Recorded ${entry.kind} of ${money(entry.amountMinor)} for ${driverName}.`)){
      pending.current=undefined;
      form.reset();
      setExpanded('');
      setDraftAmount('');
    }
  }

  async function autoOffset(driverId:string,driverName:string,offsetMinor:number){
    if(!window.confirm(`Auto-offset ${money(offsetMinor)} from ${driverName}'s online earnings against their unpaid cash commission?`))return;
    setBusy(true);setError('');setNotice('');
    try{
      setData(await request<Data>('admin/finance/offset',{driverId}));
      setNotice(`Auto-offset ${money(offsetMinor)} for ${driverName} — cash commission reduced & online payout reconciled.`);
    }catch(e){
      setError(e instanceof Error?e.message:'Could not run auto-offset.');
    }finally{setBusy(false);}
  }

  function exportReport(){
    if(!data)return;
    const rows=[['Driver','Gross LKR','Commission LKR','Net LKR','Settled LKR','Adjustments LKR','Balance LKR','Status'],
      ...data.balances.map(b=>{
        const limit=data.commissionLimitMinor??150000;
        const status=limit>0&&b.balanceMinor>=limit?'Rides Hidden (Over Limit)':b.balanceMinor>0?'Owes Commission':b.balanceMinor<0?'Platform Owes':'Settled';
        return [b.name,...[b.grossMinor,b.commissionMinor,b.netMinor,b.settledMinor,b.adjustedMinor,b.balanceMinor].map(n=>(n/100).toFixed(2)),status];
      })];
    const csv=rows.map(row=>row.map(value=>'"'+(/^[=+@\-]/.test(value)&&isNaN(Number(value))?"'"+value:value).replaceAll('"','""')+'"').join(',')).join('\r\n');
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
    const link=document.createElement('a');link.href=url;link.download='yamu-driver-balances.csv';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  const limit=data?.commissionLimitMinor??150000;
  const allBalances=data?.balances??[];
  const lockedCount=allBalances.filter(b=>limit>0&&b.balanceMinor>=limit).length;
  const owesCount=allBalances.filter(b=>b.balanceMinor>0).length;
  const owedCount=allBalances.filter(b=>b.balanceMinor<0).length;

  const filtered=allBalances.filter(b=>{
    if(!b.name.toLowerCase().includes(query.trim().toLowerCase()))return false;
    if(balanceFilter==='locked')return limit>0&&b.balanceMinor>=limit;
    if(balanceFilter==='owes')return b.balanceMinor>0;
    if(balanceFilter==='owed')return b.balanceMinor<0;
    return true;
  });
  const pageCount=Math.max(1,Math.ceil(filtered.length/10));
  const currentPage=Math.min(page,pageCount);
  const balances=filtered.slice((currentPage-1)*10,currentPage*10);

  const sum=(key:keyof Pick<Balance,'grossMinor'|'commissionMinor'|'netMinor'|'balanceMinor'>)=>allBalances.reduce((total,b)=>total+b[key],0);
  const metrics=[
    ['Gross Cash Fares',sum('grossMinor'),'sky','cash'],
    ['Platform Commission',sum('commissionMinor'),'amber','receipt'],
    ['Driver Net Earnings',sum('netMinor'),'emerald','chart'],
    ['Outstanding Balance',sum('balanceMinor'),'coral','cash'],
  ] as const;

  return <section className="finance-page" style={{display:'grid',gap:16}}>
    <div className="finance-toolbar">
      <div>
        <h2 style={{margin:'0 0 4px',color:'#0F3D3E'}}>Cash Commissions &amp; Settlements</h2>
        <p style={{margin:0,color:'#526666',fontSize:14}}>Auto-lock hides incoming rides when unpaid commission reaches <strong>{money(limit)}</strong> (configurable in Platform Settings).</p>
      </div>
      <div className="finance-tools">
        <button className="secondary admin-icon-button" aria-label="Refresh finance" title="Refresh finance" disabled={busy} onClick={()=>void load()}><span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{__html:icons.refresh}}/></button>
        <button className="secondary" disabled={!data||busy} onClick={exportReport}><span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{__html:icons.download}}/> Export Ledger CSV</button>
      </div>
    </div>

    {error&&<p role="alert" className="error" style={{margin:0}}>{error}</p>}
    {notice&&<p role="status" style={{margin:0,padding:'10px 14px',borderRadius:10,background:'#E4F3EB',color:'#0F3D3E',fontWeight:700}}>{notice}</p>}

    <dl className="kpi-grid" style={{margin:0}}>
      {metrics.map(([label,value,tone,icon])=><div key={label} className={'surface kpi-card kpi-'+tone}>
        <dt className="kpi-top">{label}<span className={'kpi-icon '+tone} aria-hidden="true" dangerouslySetInnerHTML={{__html:icons[icon]}}/></dt>
        <dd className="kpi-value">{data?money(value):'—'}</dd>
      </div>)}
    </dl>

    <div className="finance-tabs" role="group" aria-label="Finance views">
      {([{id:'balances',label:`Driver Balances (${allBalances.length})`,icon:'cash'},{id:'net',label:'Net Settlement',icon:'chart'},{id:'rates',label:'Commission Rates',icon:'settings'},{id:'history',label:`Transactions (${data?.entries.length??0})`,icon:'receipt'}] as const).map(item=>
        <button key={item.id} type="button" className={tab===item.id?'primary':'secondary'} aria-pressed={tab===item.id} onClick={()=>setTab(item.id)}>
          <span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{__html:icons[item.icon]}}/> {item.label}
        </button>)}
    </div>

    {!data&&!error&&<div className="dashboard-loading" role="status"><span aria-hidden="true"/><p>Loading finance ledger…</p></div>}

    {data&&tab==='net'&&<section className="surface finance-card" style={{display:'grid',gap:14}}>
      <div>
        <h3 style={{margin:'0 0 4px',color:'#0F3D3E'}}>Unified Net Settlement (Online Earnings vs Cash Commission)</h3>
        <p style={{margin:0,fontSize:13.5,color:'#526666'}}>Automatically offset a driver's unpaid cash-ride commission against their online (Card / LankaQR / Wallet) earnings before disbursing payouts.</p>
      </div>
      {!allBalances.length&&<p className="empty">No driver accounts found.</p>}
      <div style={{display:'grid',gap:10}}>
        {allBalances.map(b=>{
          const cashDue=Math.max(0,b.balanceMinor);
          const onlinePayable=Math.max(0,b.onlinePayableMinor??0);
          const offsettable=Math.min(cashDue,onlinePayable);
          const netPos=onlinePayable-cashDue;
          return <div key={'net-'+b.driverId} style={{background:'#FBF8F3',border:'1px solid #E5DFD3',borderLeft:`4px solid ${offsettable>0?'#E8A838':netPos<0?'#DC2626':'#0F766E'}`,borderRadius:12,padding:14,display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:12}}>
            <div style={{display:'grid',gap:4}}>
              <strong style={{fontSize:15,color:'#0F3D3E'}}>{b.name}</strong>
              <div style={{display:'flex',gap:12,flexWrap:'wrap',fontSize:13,color:'#526666'}}>
                <span>Online Payable: <strong style={{color:'#065F46'}}>{money(onlinePayable)}</strong></span>
                <span>Cash Commission Due: <strong style={{color:cashDue>0?'#B45309':'#065F46'}}>{money(cashDue)}</strong></span>
                <span>Net Position: <strong style={{color:netPos>=0?'#065F46':'#B91C1C'}}>{netPos>=0?`Yamu pays ${money(netPos)}`:`Driver owes ${money(Math.abs(netPos))}`}</strong></span>
              </div>
            </div>
            {offsettable>0 ? (
              <button type="button" className="primary" disabled={busy} onClick={()=>void autoOffset(b.driverId,b.name,offsettable)}>
                Auto-Offset {money(offsettable)}
              </button>
            ) : (
              <span style={{padding:'4px 10px',borderRadius:99,fontSize:12,fontWeight:700,background:netPos>=0?'#E4F3EB':'#FEE2E2',color:netPos>=0?'#065F46':'#991B1B'}}>
                {cashDue===0&&onlinePayable===0?'Balanced':netPos>=0?'Ready for Payout':'Collect Cash / Card'}
              </span>
            )}
          </div>;
        })}
      </div>
    </section>}

    {data&&tab==='rates'&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(260px,1fr))',gap:14}}>
      {data.rates.map(r=><form key={r.code+':'+r.bps} className="surface finance-card" style={{borderTop:'4px solid #0F3D3E',display:'grid',gap:10}} onSubmit={e=>{e.preventDefault();const values=new FormData(e.currentTarget);void load({action:'rate',code:r.code,bps:Math.round(Number(values.get('rate'))*100)},`Updated ${r.name} commission to ${values.get('rate')}%.`);}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
          <h3 style={{margin:0,color:'#0F3D3E'}}>{r.name}</h3>
          <span style={{background:'#FEF3C7',color:'#92400E',padding:'3px 10px',borderRadius:99,fontWeight:800,fontSize:13}}>{(r.bps/100).toFixed(1)}%</span>
        </div>
        <label>Commission Rate (%)<input name="rate" type="number" required min="0" max="100" step="0.1" defaultValue={r.bps/100}/></label>
        <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
          {RATE_PRESETS.map(p=><button key={p} type="button" className="secondary" disabled={busy} style={{padding:'3px 9px',fontSize:12}} onClick={()=>void load({action:'rate',code:r.code,bps:p*100},`Set ${r.name} commission to ${p}%.`)}>{p}%</button>)}
        </div>
        <button className="primary" disabled={busy}>Save Rate</button>
      </form>)}
    </div>}

    {data&&tab==='balances'&&<section className="surface finance-card" style={{display:'grid',gap:14}}>
      <div style={{display:'flex',flexWrap:'wrap',gap:10,justifyContent:'space-between',alignItems:'center'}}>
        <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
          {([
            ['all',`All (${allBalances.length})`],
            ['locked',`Rides Hidden (${lockedCount})`],
            ['owes',`Owes Commission (${owesCount})`],
            ['owed',`Platform Owes (${owedCount})`],
          ] as const).map(([key,label])=>{
            const active=balanceFilter===key;
            return <button key={key} type="button" onClick={()=>{setBalanceFilter(key);setPage(1);}} style={{padding:'6px 12px',borderRadius:99,fontWeight:700,fontSize:12.5,border:active?'1.5px solid #0F3D3E':'1px solid #E5DFD3',background:active?'#0F3D3E':key==='locked'&&lockedCount>0?'#FEE2E2':'#FBF8F3',color:active?'#fff':key==='locked'&&lockedCount>0?'#991B1B':'#0F3D3E'}}>{label}</button>;
          })}
        </div>
        <div style={{position:'relative',display:'flex',alignItems:'center',width:'clamp(220px, 28vw, 320px)',maxWidth:'100%'}}>
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#526666" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{position:'absolute',left:11,pointerEvents:'none'}}><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          <input type="search" placeholder="Search driver name…" value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}} style={{width:'100%',padding:'7px 28px 7px 34px',borderRadius:10,border:'1.5px solid #E5DFD3',background:'#FBF8F3',fontSize:13.5}}/>
          {!!query&&<button type="button" onClick={()=>setQuery('')} style={{position:'absolute',right:8,border:'none',background:'transparent',cursor:'pointer',fontSize:16,color:'#526666'}}>×</button>}
        </div>
      </div>

      {!balances.length&&<p className="empty">No matching driver balances.</p>}
      <div style={{display:'grid',gap:12}}>
        {balances.map(b=>{
          const ridesHidden=limit>0&&b.balanceMinor>=limit;
          const pct=limit>0&&b.balanceMinor>0?Math.min(100,Math.round((b.balanceMinor/limit)*100)):0;
          const isOpen=expanded===b.driverId;
          return <div className="finance-balance" key={b.driverId} style={{borderLeft:`4px solid ${ridesHidden?'#DC2626':b.balanceMinor>0?'#E8A838':'#0F766E'}`,borderRadius:12,padding:14,background:'#FBF8F3',border:'1px solid #E5DFD3'}}>
            <div className="finance-toolbar">
              <div style={{minWidth:220}}>
                <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                  <h3 style={{margin:0,color:'#0F3D3E'}}>{b.name}</h3>
                  {ridesHidden&&<span style={{padding:'2px 9px',borderRadius:99,fontSize:11,background:'#FEE2E2',color:'#B91C1C',fontWeight:700}}>Rides Hidden (Unpaid)</span>}
                  {b.balanceMinor<0&&<span style={{padding:'2px 9px',borderRadius:99,fontSize:11,background:'#D1FAE5',color:'#065F46',fontWeight:700}}>Platform Owes Driver</span>}
                </div>
                <p style={{margin:'4px 0 0',fontSize:13,color:'#526666'}}>
                  {b.balanceMinor<0?'Platform owes driver':'Outstanding commission'}: <strong style={{color:'#0F3D3E',fontSize:15}}>{money(Math.abs(b.balanceMinor))}</strong>
                  {limit>0&&b.balanceMinor>0&&<span> · Limit {money(limit)} ({pct}%)</span>}
                </p>
                {limit>0&&b.balanceMinor>0&&<div style={{marginTop:6,height:6,maxWidth:280,borderRadius:99,background:'#E5DFD3',overflow:'hidden'}}>
                  <div style={{width:`${pct}%`,height:'100%',background:ridesHidden?'#DC2626':pct>=75?'#D97706':'#0F766E'}}/>
                </div>}
              </div>
              <button className={ridesHidden?'primary':'secondary'} aria-expanded={isOpen} onClick={()=>{setExpanded(isOpen?'':b.driverId);setDraftAmount(b.balanceMinor>0?(b.balanceMinor/100).toFixed(2):'');}}>
                {isOpen?'Close':ridesHidden?'Settle Now':'Record Transaction'}
              </button>
            </div>
            <dl className="finance-breakdown" style={{marginTop:10}}>{([['Gross',b.grossMinor],['Commission',b.commissionMinor],['Net',b.netMinor],['Promo Subsidies',b.discountMinor],['Paid',b.paidMinor],['Settled',b.settledMinor],['Adjustments',b.adjustedMinor]] as const).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl>
            {isOpen&&<form className="finance-card finance-entry-form" style={{marginTop:10,background:'#fff',borderRadius:12,padding:14,border:'1px solid #E5DFD3'}} onSubmit={e=>void record(e,b.driverId,b.name)}>
              <label>Transaction Type
                <select name="kind" defaultValue={b.balanceMinor<0?'payout':'settlement'}>
                  <option value="settlement">Cash settlement received (reduces driver debt)</option>
                  <option value="payout">Platform payout recorded</option>
                  <option value="adjustment">Manual balance adjustment</option>
                </select>
              </label>
              <label>Amount (LKR)
                <input name="amount" type="number" step="0.01" required value={draftAmount} onChange={e=>setDraftAmount(e.target.value)}/>
              </label>
              <label>Receipt Reference / Reason
                <input name="reference" placeholder="e.g. CASH-RCPT-2026-01 or Bank Transfer Ref" required minLength={3} maxLength={200}/>
              </label>
              <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
                {b.balanceMinor>0&&<button type="button" className="secondary" onClick={()=>setDraftAmount((b.balanceMinor/100).toFixed(2))}>Fill Full Due ({money(b.balanceMinor)})</button>}
                <button className="primary" disabled={busy}>Confirm Transaction</button>
              </div>
            </form>}
          </div>;
        })}
      </div>

      {filtered.length>10&&<nav className="queue-pages" aria-label="Driver balance pages"><span>Page {currentPage} of {pageCount}</span><div><button className="secondary" disabled={currentPage===1} onClick={()=>setPage(currentPage-1)}>Previous</button><button className="secondary" disabled={currentPage===pageCount} onClick={()=>setPage(currentPage+1)}>Next</button></div></nav>}
    </section>}

    {data&&tab==='history'&&<div className="finance-history">
      <section className="surface finance-card"><h3>Recent Transactions</h3>
        {!data.entries.length&&<p className="empty">No transactions recorded.</p>}
        {data.entries.map(e=><div className="finance-history-row" key={e.id}>
          <span><strong>{allBalances.find(b=>b.driverId===e.driverId)?.name??'Driver'}</strong><small>{e.kind==='payout'?'Platform payout':e.kind==='settlement'?'Cash settlement':'Adjustment'} · {e.reference}</small><small>{new Date(e.createdAt).toLocaleString()}</small></span>
          <strong>{money(e.amountMinor)}</strong>
        </div>)}
      </section>
      <section className="surface finance-card"><h3>Commission Rate History</h3>
        {!data.changes.length&&<p className="empty">No rate changes recorded.</p>}
        {data.changes.map((c,i)=><div className="finance-history-row" key={i}>
          <span><strong>{data.rates.find(rate=>rate.code===c.code)?.name??'Vehicle category'}</strong><small>{new Date(c.createdAt).toLocaleString()}</small></span>
          <strong>{c.previousBps/100}% → {c.newBps/100}%</strong>
        </div>)}
      </section>
    </div>}
  </section>;
}
