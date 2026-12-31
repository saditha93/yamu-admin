// Run against the isolated local preview with dummy Supabase and API ports.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome'});
try{
 const page=await browser.newPage();
 page.setDefaultTimeout(5000);
 let reads=0, writes=0;
 const incident={kind:'payment',state:'open',version:1,occurrences:2,latest:new Date().toISOString()};
 let policy={ratings:true,reminders:true,checks:true,minutes:5,version:1,count:0,average:null};
 const history=[];
 const url='http://127.0.0.1:4719';
 await page.route('**/*',route=>{
   const request=route.request(), target=new URL(request.url());
   if(target.origin===url)return route.continue();
   if(target.origin!=='http://127.0.0.1:58811')return route.abort();
   const headers={'Access-Control-Allow-Origin':url,'Access-Control-Allow-Headers':'authorization,content-type'};
   if(request.method()==='OPTIONS')return route.fulfill({headers,status:204});
   if(request.method()!=='GET')writes++;
   if(target.pathname==='/v1/admin/audit')return route.fulfill({headers,json:Array.from({length:13},(_,i)=>({
     id:'internal-'+i,category:i===12?'finance':'policy',action:'pickup_policy',summary:'Change '+i,
     actorName:'QA staff',targetName:i===12?'Driver':'internal-target',recordedAt:incident.latest
   }))});
   if(target.pathname==='/v1/admin/trips'){
     reads++;
     const trips=['cash','card','wallet','lankaqr','card','card'].map((paymentMethod,i)=>({
       paymentMethod,paymentStatus:[null,'paid','paid','pending','failed','refunded'][i],
       pickup:'Station '+i,dropoff:'City Centre',fareMinor:100000,id:'internal-'+i,categoryName:'Car',
       status:'completed',cashRecordedAt:incident.latest,updatedAt:incident.latest
     }));
     return route.fulfill({headers,json:trips});
   }
   if(target.pathname==='/v1/admin/operations'){
     if(request.method()==='POST'){
       const body=request.postDataJSON();
       assert.equal(body.version,incident.version);
       incident.state=body.state;incident.version++;
       history.unshift({kind:incident.kind,state:incident.state,staff:'QA staff',at:incident.latest});
     }
     return route.fulfill({headers,json:{requests:42,p95:76,databaseMs:4,errors:0,incidents:[incident],history}});
   }
   if(target.pathname==='/v1/admin/safety-policy'){
     if(request.method()==='POST')policy={...policy,...request.postDataJSON(),version:2};
     return route.fulfill({headers,json:policy});
   }
   if(target.pathname==='/v1/admin/safety')return route.fulfill({headers,json:{incidents:[]}});
   if(target.pathname==='/v1/admin/finance')return route.fulfill({headers,json:{balances:[]}});
   return route.fulfill({headers,json:target.pathname==='/v1/me'?{role:'dispatcher',scope:'admin'}:[]});
 });
 await page.addInitScript(()=>{
   const exp=Math.floor(Date.now()/1000)+3600;
   const encode=v=>btoa(JSON.stringify(v)).replace(/=/g,'');
   const access_token=[encode({alg:'HS256'}),encode({aal:'aal2',sub:'qa',exp}),'dGVzdA'].join('.');
   sessionStorage.setItem('sb-127-auth-token',JSON.stringify({user:{id:'qa',factors:[]},expires_at:exp,access_token,refresh_token:'qa'}));
   sessionStorage.setItem('yamu-dispatch-activity-local',String(Date.now()));
 });
 await page.goto(url+'/#operations');
 await page.getByText('Failed payment',{exact:true}).waitFor();
 for(const width of [1440,390]){
   await page.setViewportSize({width,height:920});
   await page.waitForTimeout(350);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   if(process.env.SHOT_DIR)await page.screenshot({path:process.env.SHOT_DIR+'/health-'+width+'.png'});
 }
 await page.getByRole('button',{name:'Start review'}).click();
 await page.getByRole('button',{name:'Resolve',exact:true}).click();
 await page.getByText('Resolved',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Recent actions'}).click();
 assert.equal(await page.getByText(/QA staff/).count(),2);
 assert.equal(writes,2);
 await page.setViewportSize({width:1440,height:920});
 await page.goto(url+'/#overview');
 await page.getByText('1 cash receipt',{exact:true}).waitFor();
 await page.goto(url+'/#rides');
 const labels=['Cash received','Paid online','Paid online','Payment pending','Payment failed','Refunded'];
 for(const [i,label] of labels.entries()){
   await page.locator('.rides-table-row').filter({hasText:'Station '+i}).click();
   const details=page.getByRole('dialog');
   await details.getByText(label,{exact:true}).waitFor();
   assert.ok(!(await details.innerText()).includes('internal-'));
   await details.getByRole('button',{name:'Close ride details'}).click();
 }
 await page.goto(url+'/#audit');
 const audit=page.getByRole('region',{name:'Unified audit log'});
 await audit.locator('.audit-row').first().waitFor();
 assert.equal(await audit.locator('.audit-row').count(),10);
 await audit.getByRole('button',{name:'Next',exact:true}).click();
 assert.equal(await audit.locator('.audit-row').count(),3);
 await audit.getByRole('button',{name:/Policy/}).click();
 await audit.getByText('1 / 2',{exact:true}).waitFor();
 const download=page.waitForEvent('download');
 await audit.getByRole('button',{name:'Export CSV (12)'}).click();
 const file=await download;
 const content=await (await import('node:fs/promises')).readFile(await file.path(),'utf8');
 assert.equal(content.trim().split('\n').length,13);
 assert.doesNotMatch(content,/internal-|Change 12/);
 await page.goto(url+'/#safety');
 await page.getByText('Trip safeguards',{exact:true}).first().click();
 await page.getByLabel('Minutes stopped').fill('9');
 await page.getByLabel('Passenger ratings').uncheck();
 await page.getByRole('button',{name:'Save safeguards'}).click();
 await page.getByText('Safeguards saved').waitFor();
 assert.equal(policy.minutes,9);
 assert.equal(policy.ratings,false);
 assert.equal(policy.checks,true);
 console.log('Safety policy updates passed');
 console.log('Audit paging and filtered export passed');
 console.log('Admin cash totals and all six receipt scenarios passed');
 console.log('Service health review, resolution, history and layout passed');
}finally{await browser.close();}
