import {getVercelOidcToken} from '@vercel/oidc';
export default {async fetch(req){
  const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'};
  if(req.method!=='POST')return Response.json({}, {status:405,headers});
  try{
    const text=await req.text();
    if(text.length>160)return Response.json({}, {status:400,headers});
    const body=JSON.parse(text);
    if(typeof body.token!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(body.token))return Response.json({}, {status:404,headers});
    const res=await fetch('https://api-staging.yamu.taxi/v1/public/trip-share',{
      method:'POST',headers:{'Content-Type':'application/json','x-vercel-trusted-oidc-idp-token':await getVercelOidcToken()},
      body:JSON.stringify({token:body.token}),redirect:'manual',signal:AbortSignal.timeout(6000)
    });
    if(res.ok)return Response.json(await res.json(),{headers});
    if(res.status===404)return Response.json({}, {status:404,headers});
  }catch{}
  return Response.json({}, {status:503,headers});
}};
