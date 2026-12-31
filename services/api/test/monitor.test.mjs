import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {monitor} from '../dist/operations.js';

test('server alerts categorize failures without storing paths or request data',()=>{
 const alerts=[];
 const record=monitor({pool:{query:async(_,values)=>alerts.push(values)}});
 for(const [url,statusCode] of [['/v1/trips',503],['/v1/payments/trips/private/checkout',502],['/v1/me?secret=private',500],['/v1/trips',409],['/health',500]]){
   const response=Object.assign(new EventEmitter(),{statusCode});
   record({url,method:'POST'},response,()=>response.emit('finish'));
 }
 assert.deepEqual(alerts,[['request'],['checkout'],['api']]);
});
