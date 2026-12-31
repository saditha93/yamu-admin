import {test} from 'node:test';
import assert from 'node:assert/strict';
import {receiptState} from '../src/receipt.ts';

test('only completed cash collections count as cash',()=>{
 const trip={status:'completed',cashRecordedAt:'2026-12-01T08:00:00Z',paymentMethod:'cash'};
 assert.equal(receiptState(trip),'cash');
 for(const change of [{status:'cancelled'},{cashRecordedAt:null},{paymentMethod:undefined}]){
   assert.equal(receiptState({...trip,...change}),'unconfirmed');
 }
 for(const paymentMethod of ['wallet','card','lankaqr']){
   for(const paymentStatus of ['paid','failed','refunded','pending',null]){
     assert.equal(receiptState({...trip,paymentMethod,paymentStatus}),paymentStatus??'pending');
   }
 }
});
