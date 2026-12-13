import {roles,versions,reply,sign} from '../lib/releases.js';
export default { async fetch(req) {
  try {
    if(req.method!=='GET') return reply({},405);
    const role=new URL(req.url).searchParams.get('download');
    if(role){
      if(!roles.includes(role)) return reply({},404);
      const latest=(await versions(role))[0];
      if(!latest) return reply({},404);
      return new Response(null,{status:302,headers:{Location:await sign('get',latest.pathname),'Cache-Control':'no-store'}});
    }
      const apps = await Promise.all(roles.map(async role=>{
        const latest=(await versions(role))[0];
        if(!latest) return {role};
        const {version,size,sha256}=latest;
        return {role,version,size,sha256};
      }));
      return Response.json(apps,{headers:{'Cache-Control':'public, max-age=0, s-maxage=30'}});
  } catch { return reply({},503); }
}};
