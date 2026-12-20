import {useEffect,useState,useRef,type FormEvent} from 'react';
type Balance={driverId:string;name:string;grossMinor:number;commissionMinor:number;discountMinor:number;paidMinor:number;netMinor:number;settledMinor:number;adjustedMinor:number;balanceMinor:number};
type Entry={id:string;driverId:string;actorId:string;kind:string;amountMinor:number;reference:string;createdAt:string};
type Data={balances:Balance[];rates:{code:string;name:string;bps:number}[];entries:Entry[];changes:{code:string;actorId:string;previousBps:number;newBps:number;createdAt:string}[]};
const money=(n:number)=>new Intl.NumberFormat('en-LK',{style:'currency',currency:'LKR'}).format(n/100);
export function Finance({request}:{request:<T>(path:string,body?:object)=>Promise<T>}){
 const [data,setData]=useState<Data>();const [busy,setBusy]=useState(false);const [error,setError]=useState('');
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
 return <details className="surface matching"><summary>Driver commissions &amp; settlements</summary>
 <p>Commission applies when cash is confirmed. Existing receipts retain their recorded fees.</p>
 {error&&<p role="alert" className="error">{error}</p>}
 <button disabled={busy} onClick={()=>void load()}>Refresh finance</button>
 <button disabled={!data||busy} onClick={exportReport}>Download balances CSV</button>
 <h3>Commission rates</h3>
 {data?.rates.map(r=><form key={r.code+':'+r.bps} className="receipt" onSubmit={e=>{e.preventDefault();const values=new FormData(e.currentTarget);void load({action:'rate',code:r.code,bps:Math.round(Number(values.get('rate'))*100)});}}>
 <strong>{r.name}</strong><label>Commission %<input name="rate" type="number" required min="0" max="100" step="0.01" defaultValue={r.bps/100}/></label>
 <button className="primary" disabled={busy}>Save commission</button></form>)}
 <h3>Driver balances</h3>{data?.balances.map(b=><form className="receipt" key={b.driverId} onSubmit={e=>void record(e,b.driverId)}>
 <strong>{b.name}</strong><p>Gross {money(b.grossMinor)} · Commission {money(b.commissionMinor)} · Net {money(b.netMinor)}</p><p>Platform-funded discounts {money(b.discountMinor)} · Paid {money(b.paidMinor)} · Settled {money(b.settledMinor)} · Adjustments {money(b.adjustedMinor)}</p><strong>{b.balanceMinor<0?'Platform owes driver':'Outstanding'} {money(Math.abs(b.balanceMinor))}</strong>
 <label>Transaction<select name="kind"><option value="settlement">Cash settlement received</option><option value="payout">Platform payout recorded</option><option value="adjustment">Balance adjustment</option></select></label>
 <label>Amount (LKR)<input name="amount" type="number" step="0.01" required/></label>
 <label>Receipt reference or adjustment reason<input name="reference" required minLength={3} maxLength={200}/></label>
 <button className="primary" disabled={busy}>Record transaction</button></form>)}
 <h3>Recent transactions</h3>{data?.entries.map(e=><p key={e.id}>{data.balances.find(b=>b.driverId===e.driverId)?.name} · {e.kind==='payout'?'Platform payout':e.kind==='settlement'?'Cash settlement':'Adjustment'} · {money(e.amountMinor)} · {e.reference} · {new Date(e.createdAt).toLocaleString()}</p>)}
 <h3>Rate change history</h3>{data?.changes.map((c,i)=><p key={i}>{data.rates.find(rate=>rate.code===c.code)?.name??'Vehicle category'} · {c.previousBps/100}% → {c.newBps/100}% · {new Date(c.createdAt).toLocaleString()}</p>)}
 </details>;
}
