// Run against the isolated local preview with dummy Supabase and API ports.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome'});
try{
 const page=await browser.newPage();
 page.setDefaultTimeout(5000);
 let reads=0, writes=0;
 const url='http://127.0.0.1:4719';
 await page.route('**/*',route=>{
   const request=route.request(), target=new URL(request.url());
   if(target.origin===url)return route.continue();
   if(target.origin!=='http://127.0.0.1:58811')return route.abort();
   const headers={'Access-Control-Allow-Origin':url,'Access-Control-Allow-Headers':'authorization,content-type'};
   if(request.method()==='OPTIONS')return route.fulfill({headers,status:204});
   if(request.method()!=='GET')writes++;
   if(target.pathname==='/v1/admin/trips')reads++;
   return route.fulfill({headers,json:target.pathname==='/v1/me'?{role:'dispatcher',scope:'dispatch'}:[]});
 });
 await page.addInitScript(()=>{
   const exp=Math.floor(Date.now()/1000)+3600;
   const encode=v=>btoa(JSON.stringify(v)).replace(/=/g,'');
   const access_token=[encode({alg:'HS256'}),encode({aal:'aal2',sub:'qa',exp}),'dGVzdA'].join('.');
   sessionStorage.setItem('sb-127-auth-token',JSON.stringify({user:{id:'qa',factors:[]},expires_at:exp,access_token,refresh_token:'qa'}));
   sessionStorage.setItem('yamu-dispatch-activity-local',String(Date.now()));
 });
 await page.clock.install({time:new Date()});
 await page.goto(url);
 const online=page.locator('.live-pill').filter({hasText:'0 Online'});
 await online.waitFor();
 const before=reads;
 await page.context().setOffline(true);
 await page.getByText('Offline',{exact:true}).first().waitFor();
 await page.context().setOffline(false);
 await online.waitFor();
 assert.ok(reads>before);
 assert.equal(writes,0);
 console.log('Admin offline warning, fresh read and online recovery passed');
 await page.clock.fastForward(29*60*1000);
 assert.ok(await online.isVisible());
 await page.clock.fastForward(61*1000);
 await page.getByText('Sign in to Yamu Admin',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>sessionStorage.getItem('yamu-dispatch-activity-local')),null);
 assert.equal(await page.evaluate(()=>sessionStorage.getItem('sb-127-auth-token')),null);
 console.log('Admin stayed signed in at 29 minutes and cleared the idle session by 30:01');
}finally{await browser.close();}
