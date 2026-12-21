import { createRemoteJWKSet, jwtVerify } from 'jose';
import {del} from '@vercel/blob';
import { roles, versions, reply, sign, maximumApkBytes } from '../lib/releases.js';
const issuer='https://token.actions.githubusercontent.com';
const keys=createRemoteJWKSet(new URL(issuer+'/.well-known/jwks'));
export default {async fetch(req){
  if(req.method!=='POST') return reply({},405);
  let claims;
  try {
    claims=(await jwtVerify(req.headers.get('authorization')?.replace(/^Bearer /,'')||'',keys,{
      issuer,audience:'https://downloads.yamu.taxi',algorithms:['RS256'],requiredClaims:['exp','iat']
    })).payload;
  } catch {return reply({},401)}
  const role=roles.find(r=>claims.repository==='saditha93/yamu-'+r);
  if(!role || claims.event_name!=='push' ||
     !/^refs\/(heads\/staging|tags\/apk-staging-[\w.-]+)$/.test(claims.ref) ||
     claims.workflow_ref!==claims.repository+'/.github/workflows/android-staging.yml@'+claims.ref ||
     claims.workflow_sha!==claims.sha) return reply({},403);
  try{
    const version=Number(claims.run_number)+1;
    const {sha256,size,complete}=await req.json();
    if(!Number.isSafeInteger(version)||version<2||!Number.isInteger(size)||size<1000000||size>maximumApkBytes||
       typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256)) return reply({},400);
    const pathname=role+'/'+version+'-'+sha256+'/Yamu-'+role+'-staging.apk';
    const builds=await versions(role);
    if(builds[0]?.version>=version){
      if(builds[0].pathname!==pathname||builds[0].size!==size) return reply({},409);
      // Retain the current build and one previous version for rollback.
      if(builds.length>2) await del(builds.slice(2).map(b=>b.pathname));
      return reply({ready:true});
    }
    if(complete) return reply({},409);
    return reply({url:await sign('put',pathname,size)});
  } catch {return reply({},503)}
}};
