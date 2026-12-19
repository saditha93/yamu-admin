const token=location.hash.slice(1);
const el=id=>document.getElementById(id);
let timer;
let loading=false;
let ended=false;
function clear(message){el('trip').hidden=true;el('map').hidden=true;el('map').removeAttribute('href');for(const id of ['route','status','vehicle','location','expires'])el(id).textContent='';el('message').textContent=message;}
async function update(){
  clearTimeout(timer);
  if(loading||ended||document.hidden)return;
  loading=true;
  try{
    if(!/^[A-Za-z0-9_-]{43}$/.test(token)){clear('This trip link is unavailable or expired.');ended=true;return;}
    const res=await fetch('/api/trip-share',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token}),cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(res.status===404){clear('This trip link has ended or expired.');ended=true;return;}
    if(!res.ok)throw Error();
    const trip=await res.json();
    el('status').textContent=({assigned:'Driver assigned',arrived:'At pickup',in_progress:'On the way'})[trip.status]||'Ride update';
    el('route').textContent=trip.pickup+' → '+trip.dropoff;
    el('vehicle').textContent=[trip.vehicle.colour,trip.vehicle.vehicle,trip.vehicle.plate].filter(Boolean).join(' · ');
    const p=trip.position;
    el('map').hidden=!p;
    if(p){el('location').textContent='Vehicle location updated at '+new Date(p.capturedAt).toLocaleTimeString();el('map').href='https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(p.latitude+','+p.longitude);}
    else{el('location').textContent='Waiting for a fresh vehicle location.';el('map').removeAttribute('href');}
    el('expires').textContent='Link expires at '+new Date(trip.expiresAt).toLocaleTimeString();
    el('message').textContent='Live trip status';el('trip').hidden=false;
  }catch{clear('Connection unavailable. Retrying shortly.');}
  finally{loading=false;if(!ended&&!document.hidden)timer=setTimeout(update,15000);}
}
document.addEventListener('visibilitychange',()=>{if(document.hidden){clearTimeout(timer);clear('Trip status paused.');}else void update();});
void update();
