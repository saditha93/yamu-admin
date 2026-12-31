export function download(name:string,rows:string[][]){
  const csv=rows.map(row=>row.map(value=>{
    const safe=/^[\s\u0000-\u001f]*[=+@-]/.test(value)&&!/^-[0-9]+\.\d{2}$/.test(value)?"'"+value:value;
    return '"'+safe.replaceAll('"','""')+'"';
  }).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');
  link.href=url;
  link.download='yamu-'+name+'.csv';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export const fields=['Reference','Currency','Amount','Status'];
export function parsePayments(raw:string){
  const lines=raw.trim().split(/\r?\n/);
  function columns(row:string){
    const matches=row.match(/(?:"(?:[^"]|"")*"|[^",]+)(?=,|$)/g);
    if(!matches||matches.length!==4||matches.join(',')!==row)throw Error('Use four columns per row with no blank fields.');
    return matches.map(cell=>cell.replace(/^"|"$/g,'').replaceAll('""','"').trim());
  }
  if(columns(lines.shift()!).join(',')!==fields.join(',')||!lines.length||lines.length>500)
    throw Error('Use the template header and 1–500 payment rows.');
  return lines.map((row,index)=>{
    const [reference,currency,amount,status]=columns(row);
    if(!reference||reference.length>120||!['LKR','USD'].includes(currency)||!/^\d{1,8}(\.\d{1,2})?$/.test(amount)||
      Number(amount)<=0||!['paid','failed','pending','refunded','reversed'].includes(status))
      throw Error('Check reference, currency, amount and status on line '+(index+2)+'.');
    return {reference,currency,amountMinor:Math.round(Number(amount)*100),status};
  });
}
