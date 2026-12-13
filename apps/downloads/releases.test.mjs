import test from 'node:test';
import assert from 'node:assert/strict';
import {parse} from './lib/releases.js';
import publish from './api/publish.js';
import apps from './api/apps.js';
const path='rider/4-'+'a'.repeat(64)+'/Yamu-rider-staging.apk';
test('match only role-specific APK paths with an integer version and digest',()=>{
  assert.equal(parse({pathname:path,size:78000000})[0].version,4);
  for(const pathname of [path.replace('rider','driver'),path.replace('/4-','/0-'),path+'x',path.slice(1)])
    assert.deepEqual(parse({pathname,size:78000000}),[]);
  assert.deepEqual(parse({pathname:path,size:0}),[]);
});
test('unknown app and unauthenticated publication fail closed',async()=>{
  assert.equal((await apps.fetch(new Request('https://downloads.yamu.taxi/api/apps?download=admin'))).status,404);
  assert.equal((await publish.fetch(new Request('https://downloads.yamu.taxi/api/publish',{method:'POST'}))).status,401);
});
