import {test} from 'node:test';
import assert from 'node:assert/strict';
import proxy from '../api/dispatch.js';

test('release policy proxy permits only the list and review routes before authentication',async()=>{
  const old=process.env.VERCEL_TARGET_ENV;
  try{
    process.env.VERCEL_TARGET_ENV='staging';
    const check=async(path,method='GET')=>(await proxy.fetch(new Request('http://localhost/api/dispatch?path='+encodeURIComponent(path),{method}))).status;
    const path='admin/release-policy';
    assert.equal(await check(path),401);
    assert.equal(await check(path+'?page=2'),401);
    assert.equal(await check(path,'POST'),401);
    for(const suffix of ['?page=0','?page=2&extra=true','/other','?page=1#fragment'])assert.equal(await check(path+suffix),404);
    assert.equal(await check(path+'?page=2','POST'),404);
    assert.equal(await check(path,'DELETE'),404);
  }finally{
    if(old===undefined)delete process.env.VERCEL_TARGET_ENV;
    else process.env.VERCEL_TARGET_ENV=old;
  }
});
