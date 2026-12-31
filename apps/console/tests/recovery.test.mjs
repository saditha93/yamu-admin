import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recoveryLoop} from '../src/recovery.ts';

test('realtime bursts keep one trailing read and never overlap',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let calls=0,resolve;
 const loop=recoveryLoop(()=>{calls++;return new Promise(done=>{resolve=done;});},()=>true);
 const first=loop.refresh();
 loop.connection(true);
 for(let i=0;i<50;i++)void loop.refresh();
 assert.equal(calls,1);
 resolve(true);
 await first;
 t.mock.timers.tick(1);
 assert.equal(calls,2);
 loop.stop();
 resolve(true);
 await Promise.resolve();
 t.mock.timers.tick(60000);
 assert.equal(calls,2);
});
test('retry backs off, resets on recovery and stops on background or teardown',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let reads=0,visible=true;
 const loop=recoveryLoop(async()=>++reads>2,()=>visible);
 await loop.refresh();
 for(const [delay,n] of [[2000,2],[4000,3],[5000,4]]){
   t.mock.timers.tick(delay-1);
   assert.equal(reads,n-1);
   t.mock.timers.tick(1);
   await Promise.resolve();
   assert.equal(reads,n);
 }
 visible=false;
 loop.pause();
 t.mock.timers.tick(60000);
 assert.equal(reads,4);
 visible=true;
 await loop.refresh();
 loop.stop();
 await loop.refresh();
 assert.equal(reads,5);
});
test('resume while aborted read unwinds starts a fresh read',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let reads=0;
 const loop=recoveryLoop(signal=>new Promise(resolve=>{
   reads++;
   signal.addEventListener('abort',()=>resolve(false));
 }),()=>true);
 const initial=loop.refresh();
 loop.pause();
 void loop.refresh();
 await initial;
 t.mock.timers.tick(1);
 assert.equal(reads,2);
 loop.stop();
});
