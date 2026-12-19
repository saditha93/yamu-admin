const roles = ['rider','driver'];
const selected = location.pathname.slice(1);
if(selected==='driver') roles.reverse();
const apps = document.querySelector('#apps');
for(const role of roles){
  const name=role==='driver'?'Driver':'Rider';
  const card=document.querySelector('template').content.firstElementChild.cloneNode(true);
  card.id=role;
  card.querySelector('h2').textContent='Yamu '+name;
  card.querySelector('p').textContent=role==='driver'?'Manage your availability, accept rides and view earnings.':'Book a taxi, follow your driver and share your trip.';
  const features=role==='driver'?['Clear ride offers','One-tap directions','Simple PIN and cash confirmation']:['Easy pickup and destination','Live ride tracking','Safety and trusted contacts'];
  const list=card.querySelector('.feature-list');
  for(const feature of features){const row=document.createElement('div');row.textContent='✓  '+feature;list.append(row);}
  const link=card.querySelector('a');
  link.href='/'+role+'.apk';
  link.textContent='↓  Download '+name+' APK';
  const img=card.querySelector('img');
  img.src='/'+role+'.png';
  img.alt='QR code for Yamu '+name;
  const share=card.querySelector('button');
  share.setAttribute('aria-label','Share '+name+' link');
  share.onclick=async()=>{
    const url='https://downloads.yamu.taxi/'+role;
    try{
      if(navigator.share) await navigator.share({title:'Yamu '+name+' for Android',url});
      else {await navigator.clipboard.writeText(url);share.textContent='Link copied';}
    } catch(e){if(e.name!=='AbortError') window.prompt('Copy this link',url);}
  };
  card.querySelector('details').hidden=true;
  apps.append(card);
}
fetch('/api/apps').then(r=>r.json()).then(data=>{
  for(const app of data){
    const card=document.getElementById(app.role);
    card.querySelector('.meta').textContent=app.version ? 'Latest build · v'+app.version+'  ·  '+(app.size/1048576).toFixed(1)+' MiB' : 'Awaiting first build';
    if(!app.version){card.querySelector('a').removeAttribute('href');continue;}
    card.querySelector('code').textContent=app.sha256;
    card.querySelector('details').hidden=false;
  }
}).catch(()=>document.querySelectorAll('.meta').forEach(el=>el.textContent='Version details unavailable'));
