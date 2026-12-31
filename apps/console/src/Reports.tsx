import {useEffect,useState} from 'react';
import {download,fields,parsePayments} from './reportCsv';

type Props={request:<T>(path:string,body?:object)=>Promise<T>};
type Line={reference:string;currency:string;amountMinor:number;status:string};
type Order=Line&{driver?:string;operator?:string;at:string};
type Run={id:string;closed:boolean;at:string;author:string};
type Comparison={id:string;revision:number;closed:boolean;note:string;reviewer?:string;
 rows:{reference:string;local:Line[];external:Line[];result:string}[]};
type Statement={period:string;name:string;openingCash:number;openingOnline:number;closingCash:number;closingOnline:number;
 entries:{at:string;cash:number;online:number;kind:string;reference:string}[]};
const local=(date:string)=>new Date(date).toLocaleString('en-GB',{timeZone:'Asia/Colombo',hour12:false});
const month=()=>new Date(Date.now()+19800000).toISOString().slice(0,7);
const decimal=(v:number)=>(v/100).toFixed(2);
const describe=(lines:Line[])=>lines.map(l=>[l.currency,decimal(l.amountMinor),l.status].join(' ')).join(' / ')||'—';
const labels:Record<string,string>={cash:'Cash commission less discount',ride:'Online earnings',refund:'Refund',offset:'Commission offset',
 transfer:'Bank payout',adjustment:'Adjustment',settlement:'Commission payment',payout:'Credit paid out'};
const path='admin/finance/reports';

function Grid({rows,name}:{rows:string[][];name:string}){
 const [page,setPage]=useState(0);
 const count=Math.ceil((rows.length-1)/10);
 const current=Math.max(0,Math.min(page,count-1));
 return <>
  <div className="finance-toolbar">
   <strong>{rows.length-1} {rows.length===2?'record':'records'}</strong>
   {count>1&&<div><button className="secondary" disabled={!current} onClick={()=>setPage(current-1)}>Previous</button> {current+1} / {count} <button className="secondary" disabled={current+1>=count} onClick={()=>setPage(current+1)}>Next</button></div>}
   <button className="secondary" disabled={!count} onClick={()=>download(name,rows)}>Export CSV</button>
  </div>
  <div style={{overflowX:'auto'}}><table><thead><tr>{rows[0].map(v=><th key={v}>{v}</th>)}</tr></thead>
   <tbody>{rows.slice(1+current*10,11+current*10).map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody></table></div>
 </>;
}

export function Statements({request}:Props){
 const [drivers,setDrivers]=useState<{driverId:string;name:string;plate:string}[]>([]);
 const [driverId,select]=useState('');
 const [period,setPeriod]=useState(month);
 const [data,set]=useState<Statement>();
 const [error,fail]=useState('');
 const [busy,wait]=useState(false);
 async function load(){
  wait(true);fail('');set(undefined);
  try{
   if(!driverId){
    const result=await request<{balances:typeof drivers}>('admin/finance');
    setDrivers(result.balances);select(result.balances[0]?.driverId||'');
   }else set(await request<Statement>('admin/finance/statement',{driverId,period}));
  }catch{fail('Could not load statements. Please retry.');}finally{wait(false);}
 }
 useEffect(()=>{void load();},[]);
 return <section className="surface finance-card report">
  <h2>Driver settlement statements</h2>
  <div className="finance-toolbar">
   <label>Driver<select name="statementDriver" disabled={busy} value={driverId} onChange={e=>{select(e.target.value);set(undefined);}}>
    {drivers.map(d=><option key={d.driverId} value={d.driverId}>{d.name} {d.plate}</option>)}</select></label>
   <label>Month in Sri Lanka<input type="month" min="2000-01" max={month()} disabled={busy} value={period} onChange={e=>{setPeriod(e.target.value);set(undefined);}}/></label>
   <button className="primary" disabled={busy||!period||(!driverId&&!error)} onClick={load}>{busy?'Loading…':'View statement'}</button>
  </div>
  {error&&<p role="alert">{error}</p>}
  {data&&<>
   <h3>{data.name} · {data.period}</h3>
   <p>Positive commission is owed by the driver. Positive online earnings are owed to the driver. Negative values show credits or reversals.</p>
   <Grid key={period+driverId} name={'statement-'+period} rows={[
    ['Driver','Sri Lanka time','Entry','Reference','Commission due LKR','Online balance LKR'],
    [data.name,period,'Opening balance','',decimal(data.openingCash),decimal(data.openingOnline)],
    ...data.entries.map(e=>[data.name,local(e.at),labels[e.kind],e.reference,decimal(e.cash),decimal(e.online)]),
    [data.name,period,'Closing balance','',decimal(data.closingCash),decimal(data.closingOnline)]
   ]}/>
  </>}
 </section>;
}

export function Reports({request}:Props){
 const [source,choose]=useState('bank');
 const [period,change]=useState(month);
 const [data,set]=useState<{rows:Order[];runs:Run[]}>();
 const [run,show]=useState<Comparison>();
 const [note,edit]=useState('');
 const [raw,paste]=useState('');
 const [error,fail]=useState('');
 const [busy,wait]=useState(false);
 const [exceptions,filter]=useState(false);
 async function load(action='list',params:object={}){
  wait(true);fail('');
  try{
   if(action!=='list'){
    const input=action==='compare'?{source,period,items:parsePayments(raw)}:params;
    const result=await request<Comparison>(path,{action,...input});
    show(result);edit('');filter(false);
    if(action==='compare')paste('');
   }else show(undefined);
   set(await request(path,{action:'list',source,period}));
  }catch(e){fail(e instanceof Error?e.message:'Could not load payments.');}finally{wait(false);}
 }
 useEffect(()=>{void load();},[period,source]);
 const mismatch=run?.rows.filter(r=>r.result!=='Matched')??[];
 const name=source+'-'+period;
 return <section className="surface finance-card report">
  <h2>Payment reconciliation</h2>
  <p>Compare orders created during the Sri Lankan calendar month using their current status. Bank payouts exclude internal commission offsets.</p>
  <div className="finance-toolbar">
   <label>Source<select name="source" value={source} disabled={busy} onChange={e=>{choose(e.target.value);paste('');set(undefined);show(undefined);}}>
    {Object.entries({bank:'Bank payouts',payhere:'PayHere',lankaqr:'LankaQR',stripe:'Stripe',paypal:'PayPal'}).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
   <label>Month<input name="period" type="month" min="2000-01" max={month()} value={period} disabled={busy} onChange={e=>{if(e.target.value){change(e.target.value);paste('');set(undefined);show(undefined);}}}/></label>
   <button className="secondary" disabled={busy} onClick={()=>load()}>{busy?'Loading…':'Refresh records'}</button>
  </div>
  {error&&<p role="alert" className="error">{error}</p>}
  {data&&<>
   <Grid key={name} name={name} rows={[
    ['Sri Lanka time',...fields,...(source==='bank'?['Driver','Recorded by']:[])],
    ...data.rows.map(r=>[local(r.at),r.reference,r.currency,decimal(r.amountMinor),r.status,...(source==='bank'?[r.driver||'',r.operator||'']:[])])
   ]}/>
   <h3>External statement</h3>
   <p>Use the order or bank reference, LKR or USD, a positive decimal amount and paid, pending, failed, reversed or refunded. Include the full month, up to 500 rows. Exclude account numbers. Comparing saves a snapshot without changing balances.</p>
   <div className="finance-toolbar">
    <button className="secondary" onClick={()=>download('template',[fields])}>Download template</button>
    <label>Import CSV<input type="file" accept=".csv" disabled={busy} onChange={async e=>{
      const file=e.target.files?.[0];e.target.value='';if(!file)return;
      paste('');fail('');wait(true);
      try{if(file.size>90000)throw Error();paste(await file.text());}catch{fail('Choose a readable CSV under 90 KB.');}finally{wait(false);}
    }}/></label>
   </div>
   <textarea name="payments" rows={4} aria-label="External payment rows" value={raw} disabled={busy} placeholder={fields.join(',')} onChange={e=>paste(e.target.value)}/>
   <div className="finance-toolbar">
    <button className="primary" disabled={busy||!raw.trim()} onClick={()=>load('compare')}>Compare & save</button>
    {!!data.runs.length&&<label>Saved comparisons<select disabled={busy} name="runs" value={run?.id||''} onChange={e=>e.target.value?load('view',{id:e.target.value}):show(undefined)}>
     <option value="">Choose a snapshot</option>
     {data.runs.map(r=><option key={r.id} value={r.id}>{local(r.at)} · {r.author} · {r.closed?'Closed':'Open'}</option>)}
    </select></label>}
   </div>
   {run&&<>
    <div className="finance-toolbar"><h3>{run.rows.length-mismatch.length} matched · {mismatch.length} exceptions</h3>
     <button className="secondary" onClick={()=>filter(!exceptions)}>{exceptions?'Show all':'Exceptions only'}</button></div>
    <Grid key={run.id+exceptions} name={'comparison-'+name} rows={[
      ['Reference','Yamu','External','Result'],...(exceptions?mismatch:run.rows).map(r=>[r.reference,describe(r.local),describe(r.external),r.result])
    ]}/>
    {run.note&&<p>{run.closed?'Closed':'Reopened'} by {run.reviewer} · {run.note}</p>}
    <label>Review note<input name="note" value={note} disabled={busy} maxLength={300} onChange={e=>edit(e.target.value)} placeholder="Explain how discrepancies were handled"/></label>
    <button className="secondary" disabled={busy||note.trim().length<4} onClick={()=>load('review',{id:run.id,revision:run.revision,closed:!run.closed,note})}>{run.closed?'Reopen review':'Close review'}</button>
   </>}
  </>}
 </section>;
}
