import { FleetMap, type FleetDriver } from './FleetMap';
import { AuditLog } from './AuditLog';
import { Riders } from './Riders';
import { Broadcast } from './Broadcast';
import { PlatformSettings } from './PlatformSettings';
import { Payouts } from './Payouts';
import { BackupAuthenticator } from './BackupAuthenticator';
import {Staff,type StaffScope} from './Staff';
import {CommandPalette,type CommandItem} from './CommandPalette';
import { Privacy } from './Privacy';
import {Promotions} from './Promotions';
import {ConcurrentRides} from './ConcurrentRides';
import {PickupPolicy} from './PickupPolicy';
import {Finance} from './Finance';
import {Categories} from './Categories';
import {Safety} from './Safety';
import {TripSharing} from './TripSharing';
import { Schedules } from './Schedules';
import { PlaceSettings } from './PlaceSettings';
import { Support } from './Support';
import { Verification } from './Verification';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useRef, useState, useCallback, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {icons,logo} from './heritageAssets';
import './heritage.css';
import './style.css';

type TripStatus = 'requested' | 'assigned' | 'arrived' | 'in_progress' | 'completed' | 'cancelled';
type Trip = {refundSupported?:boolean;originalFareMinor?:number;discountMinor?:number; waitingMinor?:number;cancellationMinor?:number;arrivedAt?:string; guestName?: string; categoryCode?:string;categoryName?:string; pickupAt?:string; declinedDrivers?: { id: string; name: string }[]; cancellationReason?: string; searchUntil?: string; pickupIdentity?: { name: string; plate: string; colour: string; vehicle: string }; completedStops?:number; mapDetails?: { stops?:{latitude:number;longitude:number}[]; distanceSource?:string; pickup?:{latitude:number;longitude:number}; dropoff?:{latitude:number;longitude:number}; meters: number; baseMinor: number; perKmMinor: number }; id: string; pickup: string; dropoff: string; fareMinor: number; tipMinor?: number; paymentMethod?: 'cash' | 'lankaqr' | 'card' | 'wallet'; paymentStatus?: 'pending' | 'paid' | 'failed' | 'refunded'; cashRecordedAt: string | null; status: TripStatus; updatedAt: string; version: number };
type Driver = FleetDriver;
const statuses: Record<TripStatus, string> = {
  requested: 'Waiting for driver', assigned: 'Driver assigned', arrived: 'At pickup',
  in_progress: 'On trip', completed: 'Completed', cancelled: 'Cancelled',
};
const apiUrl = import.meta.env.VITE_API_URL;
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const environment = import.meta.env.VITE_APP_ENV ?? 'local';
const currency = new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 2 });
const receiptTime = new Intl.DateTimeFormat('en-LK', {
  timeZone: 'Asia/Colombo', dateStyle: 'medium', timeStyle: 'short',
});
const time = new Intl.DateTimeFormat('en-LK', { timeZone: 'Asia/Colombo', hour: 'numeric', minute: '2-digit' });

function locationLabel(value:string,fallback:string){
  const trimmed=value.trim();
  if(!trimmed||/^(unknown|undefined|null)( address)?$/i.test(trimmed)||/^[-+]?\d+(\.\d+)?,\s*[-+]?\d+(\.\d+)?$/.test(trimmed))return fallback;
  const cleaned=trimmed.replace(/^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}(?:,\s*|\s+)/i,'').trim();
  return cleaned||trimmed;
}
function Sparkline({values,stroke}:{values:number[];stroke:string}){
  if(values.length<2)return null;
  const max=Math.max(...values,1);
  const pts=values.map((v,i)=>`${((i/(values.length-1))*100).toFixed(1)},${(26-(v/max)*22).toFixed(1)}`).join(' ');
  return <svg className="kpi-sparkline" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
    <polyline fill="none" stroke={stroke} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" points={pts}/>
  </svg>;
}

function Glyph({name}:{name:keyof typeof icons}){
  return <span className="heritage-icon" aria-hidden="true" dangerouslySetInnerHTML={{__html:icons[name]}}/>;
}

function EnvironmentLabel(){
  if(environment==='production')return null;
  return <span className="environment-label"><span aria-hidden="true"/> {environment==='staging'?'Staging':'Local'}</span>;
}

function Brand() {
  return <div className="brand"><span className="brand-logo-slot" aria-hidden="true" dangerouslySetInnerHTML={{__html:logo}}/><strong>yamu.taxi</strong><span>Dispatch</span></div>;
}

class DispatchAccessError extends Error {}

async function call<T>(auth: SupabaseClient, path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const { data } = await auth.auth.getSession();
  if (!data.session) throw new Error('Sign in to continue.');
  const endpoint = environment !== 'staging'
    ? new URL('/v1/' + path, apiUrl)
    : import.meta.env.DEV ? '/v1/' + path : '/api/dispatch?path=' + encodeURIComponent(path);
  const response = await fetch(endpoint, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(7000)]) : AbortSignal.timeout(7000),
    headers: { Authorization: 'Bearer ' + data.session.access_token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if(response.status===403&&path!=='me')throw new Error('You do not have permission for this action.');
  if(response.status===401||response.status===403){window.dispatchEvent(new Event('yamu-dispatch-denied'));throw new DispatchAccessError('Sign in to continue.');}
  if(response.status>=500)throw new Error('Dispatch is temporarily unavailable. Try again shortly.');
  const result = await response.json().catch(()=>undefined);
  if (!response.ok) throw new Error(typeof result?.message === 'string' ? result.message : 'Could not load dispatch.');
  if(result===undefined)throw new Error('Could not load dispatch. Try again.');
  return result;
}

function AuthenticatorCode(){
  const [value,setValue]=useState('');
  const remaining=()=>30-Math.floor(Date.now()/1000)%30;
  const [seconds,setSeconds]=useState(remaining);
  useEffect(()=>{
    const timer=window.setInterval(()=>setSeconds(remaining()),500);
    return()=>window.clearInterval(timer);
  },[]);
  return <label className="auth-code">
    Six-digit authenticator code
    <span className="auth-code-control">
      <input name="code" value={value} onChange={event=>setValue(event.target.value.replace(/\D/g,'').slice(0,6))}
        inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required />
      <span className="auth-code-cells" aria-hidden="true">
        {Array.from({length:6},(_,index)=><span key={index} data-current={index===value.length}>{value[index]??'•'}</span>)}
      </span>
    </span>
    <span className="auth-code-time" aria-hidden="true">
      <progress max={30} value={seconds}/><span>{seconds}s</span>
    </span>
  </label>;
}

function SignIn({ auth, onReady }: { auth: SupabaseClient; onReady: (scope:StaffScope) => void }) {
  const [showPassword,setShowPassword]=useState(false);
  const [invite,setInvite]=useState('');
  const [inviteMode,setInviteMode]=useState(false);
  const [factor, setFactor] = useState<{ id: string; qr?: string; secret?: string; name?:string }>();
  const [verifiedFactors,setVerifiedFactors]=useState<{id:string;name?:string}[]>([]);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function prepareAuthenticator() {
    const { data, error } = await auth.auth.mfa.listFactors();
    if (error) throw new Error('Could not check your authenticator. Please sign in again.');
    if (data.totp.length) {
      const factors=data.totp.map(item=>({id:item.id,name:item.friendly_name}));
      setVerifiedFactors(factors);
      setFactor(factors[0]);
      return;
    }
    const name = 'Yamu Dispatch ' + environment;
    // A reload can leave an unfinished setup with the same name.
    const pending = data.all.find(item => item.factor_type === 'totp' &&
      item.status === 'unverified' && item.friendly_name === name);
    if (pending) {
      const result = await auth.auth.mfa.unenroll({ factorId: pending.id });
      if (result.error) throw new Error('Could not restart setup. Please sign in again.');
    }
    const enrollment = await auth.auth.mfa.enroll({ factorType: 'totp', friendlyName: name, issuer: name });
    if (enrollment.error) throw new Error('Could not set up an authenticator. Contact your administrator.');
    const { id, totp } = enrollment.data;
    setFactor({ id, qr: totp.qr_code, secret: totp.secret });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setShowPassword(false);
    if (busy) return;
    const input = new FormData(event.currentTarget);
    setError('');
    setBusy(true);
    try {
      if (!factor) {
        const outcome = await auth.auth.signInWithPassword({
          email: String(input.get('email')).trim(), password: String(input.get('password')),
        });
        if (outcome.error) throw new Error('Check your email and password, then try again.');
        await prepareAuthenticator();
        return;
      }
      if (!verified) {
        const { error } = await auth.auth.mfa.challengeAndVerify({
          factorId: factor.id, code: String(input.get('code')).replace(/\s/g,''),
        });
        if (error) {
          const code=error.code;
          if (['session_not_found','session_expired','refresh_token_not_found','bad_jwt','no_authorization','mfa_factor_not_found'].includes(code??'') || error.status===401) {
            await auth.auth.signOut({scope:'local'});
            setFactor(undefined);setVerified(false);
            throw new Error('Your sign-in session expired. Enter your email and password again.');
          }
          if(code==='mfa_verification_failed'||code==='mfa_verification_rejected'){
            throw new Error('Code rejected. Use the current code for Yamu Dispatch '+environment+', and check automatic date and time on your phone.');
          }
          if(code==='mfa_challenge_expired'||code==='otp_expired')throw new Error('Verification expired. Wait for a new code and try again.');
          if(error.status===429||code==='over_request_rate_limit')throw new Error('Too many attempts. Wait a minute before trying again.');
          throw new Error('Authenticator service could not verify your session. Try again.');
        }
        setFactor({ id: factor.id });
        setVerified(true);
      }
      if(inviteMode&&invite.trim()){await call(auth,'staff/redeem',{token:invite.trim()});setInvite('');}
      const user = await call<{ role: string;scope:StaffScope }>(auth, 'me').catch(() => {
        throw new Error('Could not confirm dispatch access. Retry when the service is available.');
      });
      if (user.role !== 'dispatcher') throw new Error('This account does not have dispatch access.');
      onReady(user.scope);
    } catch (failure) {
      if (!factor) await auth.auth.signOut({ scope: 'local' });
      setError(failure instanceof Error ? failure.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="access">
    <main className="ent-auth-shell">
      <section className="ent-showcase">
        <div><Brand/><h1>Admin &amp; Dispatch Gateway</h1></div>
        <div className="security-pillars">
          <div className="security-pillar"><Glyph name="shield"/><div><strong>Two-factor authentication</strong><p>Verify your staff sign-in with a six-digit authenticator code.</p></div></div>
          <div className="security-pillar"><Glyph name="users"/><div><strong>Staff access</strong><p>Manage dispatch, vehicle approvals, and safety incidents from your staff account.</p></div></div>
          <div className="security-pillar"><Glyph name="lock"/><div><strong>Trip and settlement records</strong><p>Review ride receipts and driver settlements.</p></div></div>
        </div>
        <footer className="admin-auth-footer"><EnvironmentLabel/></footer>
      </section>
      <section className="ent-stage">
      <form className="ent-card access-form" onSubmit={submit}>
        {verified ? <h2>Authenticator verified</h2> : factor ? <>
          <h2>{factor.qr ? 'Set up your authenticator' : 'Verify your sign-in'}</h2>
          {verifiedFactors.length>1&&!factor.qr&&<label>Authenticator<select value={factor.id} disabled={busy} onChange={event=>{
            const selected=verifiedFactors.find(item=>item.id===event.target.value);
            if(selected){setFactor(selected);setError('');}
          }}>{verifiedFactors.map((item,index)=><option key={item.id} value={item.id}>{item.name||'Authenticator '+(index+1)}</option>)}</select></label>}
          {!factor.qr&&<p>Use the current code for {factor.name??('Yamu Dispatch '+environment)}.</p>}
          {factor.qr && <div className="enrollment">
            <p>In Google Authenticator, tap <strong>+</strong>, choose <strong>Scan a QR code</strong> and scan this image.</p>
            <img src={factor.qr} alt="QR code for your Yamu Dispatch authenticator" />
            <details><summary>Can’t scan? Use a setup key</summary>
              <p>Choose a time-based key and enter this private key in your authenticator.</p>
              <code>{factor.secret}</code>
            </details>
          </div>}
          <AuthenticatorCode key={factor.id}/>
        </> : <>
          <div className="filters"><button type="button" className="secondary" aria-pressed={!inviteMode} onClick={()=>setInviteMode(false)}>Sign in</button><button type="button" className="secondary" aria-pressed={inviteMode} onClick={()=>setInviteMode(true)}>Staff invitation</button></div>
          <h2>{inviteMode?'Accept staff invitation':'Sign in to Yamu Admin'}</h2>
          {inviteMode&&<label>Invitation code<input value={invite} onChange={e=>setInvite(e.target.value)} required minLength={43} maxLength={43}/></label>}
          <p>Use your invited staff account. New staff access is issued by your administrator.</p>
          {inviteMode&&<p>Confirm your work email and set your password with your administrator before redeeming an invitation.</p>}
          <label>Work email<input type="email" name="email" autoComplete="username" placeholder="dispatcher@yamu.taxi" required /></label>
          <div className="password-field">
            <label htmlFor="staff-password">Password</label>
            <div>
              <input id="staff-password" type={showPassword?'text':'password'} name="password" autoComplete="current-password" placeholder="Enter your password" required />
              <button className="secondary password-visibility" type="button" aria-controls="staff-password"
                aria-label={showPassword?'Hide password':'Show password'} title={showPassword?'Hide password':'Show password'}
                onClick={()=>setShowPassword(visible=>!visible)}>
                <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none"
                  stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2 12Q6 5 12 5T22 12Q18 19 12 19T2 12Z" />
                  <circle cx="12" cy="12" r="3" />
                  {showPassword && <path d="M3 3L21 21" />}
                </svg>
              </button>
            </div>
          </div>
        </>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}><Glyph name={factor?'shield':'lock'}/> {busy ? 'Checking…' : verified ? 'Retry dispatch access' : factor ? 'Verify' : 'Continue'}</button>
        {factor&&!verified&&<p>Lost your authenticator? Contact your administrator for identity verification and a secure reset.</p>}
        {factor && <button className="secondary" type="button" disabled={busy} onClick={async () => {
          await auth.auth.signOut({ scope: 'local' }); setFactor(undefined); setVerifiedFactors([]); setVerified(false); setError('');
        }}>Back to sign-in</button>}
      </form>
      </section>
    </main>
  </div>;
}

type MatchingRoute = { id: string; pickup: string; dropoff: string; configured: boolean; enabled: boolean };

type MapRate = { routeChangesEnabled?:boolean; id: string; pickup: string; dropoff: string; enabled: boolean; baseLkr: number; kmLkr: number; radiusKm: number; geofencePolygon?: [number, number][] | null };
type LandmarkRow = { id: string; routeId: string; routeName: string; name: string; category: string; latitude: number; longitude: number; enabled: boolean };

function FareSimulator({auth}:{auth:SupabaseClient}){
  const [data,setData]=useState<{routes:MapRate[];categories:{code:string;name:string;multiplier:number;enabled:boolean}[]}>();
  const [error,setError]=useState(false);
  const [routeId,setRouteId]=useState('');
  const [distance,setDistance]=useState('5');
  useEffect(()=>{
    const controller=new AbortController();
    void Promise.all([
      call<MapRate[]>(auth,'admin/map-settings',undefined,controller.signal),
      call<{categories:{code:string;name:string;multiplier:number;enabled:boolean}[]}>(auth,'admin/categories',undefined,controller.signal),
    ]).then(([routes,vehicles])=>{
      if(!controller.signal.aborted)setData({routes,categories:vehicles.categories});
    }).catch(()=>{if(!controller.signal.aborted)setError(true);});
    return()=>controller.abort();
  },[auth]);
  if(error)return <p className="error" role="alert">Could not load fares. Reopen the simulator to try again.</p>;
  if(!data)return <Loading label="Loading fares…"/>;
  const route=data.routes.find(item=>item.id===routeId)??data.routes[0];
  if(!route)return <p className="empty">Add a service area to estimate fares.</p>;
  const meters=Math.round(Number(distance)*1000);
  return <section className="surface matching fare-simulator">
    <div className="simulator-inputs">
      <label>Service route<select value={route.id} onChange={event=>setRouteId(event.target.value)}>
        {data.routes.map(item=><option key={item.id} value={item.id}>{item.pickup} → {item.dropoff}</option>)}
      </select></label>
      <label>Trip distance (km)<input type="number" min=".1" max="500" step=".1" value={distance} onChange={event=>setDistance(event.target.value)}/></label>
    </div>
    <div className="simulator-results">
      {data.categories.map(category=>{
        const valid=meters>=100&&meters<=500000;
        const base=Math.round(route.baseLkr*category.multiplier);
        const perKm=Math.round(route.kmLkr*category.multiplier);
        const icon=category.code==='tuk'?'tuk':category.code==='xl'||category.code==='van'?'van':'car';
        return <article className="receipt" key={category.code}>
          <strong><Glyph name={icon}/> {category.name}</strong>
          <span>{category.enabled?'Available for quotes':'Currently unavailable'}</span>
          <strong>{valid?currency.format((base+Math.round(meters*perKm/1000))/100):'Enter a valid distance'}</strong>
        </article>;
      })}
    </div>
    <p>Estimate from configured fares and the entered distance.</p>
  </section>;
}

function MapRates({ auth }: { auth: SupabaseClient }) {
  const [usage,setUsage] = useState<{today:number;month:number;enabled:boolean;dailyLimit:number;monthlyLimit:number;traffic:{today:number;month:number;dailyLimit:number;monthlyLimit:number};geocoding:{today:number;month:number;enabled:boolean;dailyLimit:number;monthlyLimit:number}}>();
  const [rates, setRates] = useState<MapRate[]>();
  const [landmarks, setLandmarks] = useState<LandmarkRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function load(change?: object) {
    setBusy(true);
    setMessage('');
    try {
      setUsage(await call(auth,'admin/google-maps-usage'));
      setRates(await call<MapRate[]>(auth, 'admin/map-settings', change));
      setLandmarks(await call<LandmarkRow[]>(auth, 'admin/landmarks'));
      if (change) setMessage('Saved. New quotes use these settings.');
    } catch { setMessage('Unable to confirm map settings. Refresh before editing.'); setRates(undefined); }
    finally { setBusy(false); }
  }
  return <details className="surface matching" onToggle={e=>{if(e.currentTarget.open && !busy) void load();}}>
    <summary>Map bookings and fares</summary>
    <p>Both pins must be inside the radius around the pickup. Road-distance fares apply when Google Routes is enabled. Preset fares stay unchanged.</p>
    {usage && <p>Google Routes {usage.enabled?'enabled':'disabled'} · {usage.today}/{usage.dailyLimit} requests today · {usage.month}/{usage.monthlyLimit} monthly maximum</p>}
    {usage?.traffic && <p>Traffic ETA · {usage.traffic.today}/{usage.traffic.dailyLimit} today · {usage.traffic.month}/{usage.traffic.monthlyLimit} monthly maximum</p>}
    {usage && <p>Address search {usage.geocoding.enabled?'enabled':'disabled'} · {usage.geocoding.today}/{usage.geocoding.dailyLimit} today · {usage.geocoding.month}/{usage.geocoding.monthlyLimit} monthly maximum</p>}
    {message && <p role="status">{message}</p>}
    {!rates && <button className="secondary" disabled={busy} onClick={()=>void load()}>Refresh settings</button>}
    {rates?.length === 0 && <p>Configure pickup coordinates to add a service area.</p>}
    {rates?.map(rate=>{const surge=(rate as MapRate & {surgePercent?:number}).surgePercent??100;return <form className="map-rate" key={JSON.stringify(rate)} onSubmit={event=>{
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const polyRaw = String(fields.get('polygon') || '').trim();
      let geofencePolygon: [number, number][] | null | undefined = undefined;
      if (polyRaw === '') geofencePolygon = null;
      else {
        try {
          const parsed = JSON.parse(polyRaw);
          if (!Array.isArray(parsed) || parsed.length < 3) throw new Error('Polygon needs at least 3 [lat, lng] pairs.');
          geofencePolygon = parsed;
        } catch (err) {
          setMessage(err instanceof Error ? err.message : 'Invalid polygon JSON.');
          return;
        }
      }
      void load({ routeId:rate.id, enabled:fields.has('enabled'),routeChangesEnabled:fields.has('routeChangesEnabled'), baseLkr:Number(fields.get('base')),
        kmLkr:Number(fields.get('km')), radiusKm:Number(fields.get('radius')), surgePercent:Number(fields.get('surge')||100), geofencePolygon });
    }}>
      <div className="category-card-head"><strong>{rate.pickup} → {rate.dropoff}</strong><span className={surge>100?'category-pill active':'category-pill'}>{(surge/100).toFixed(2)}x {surge>100?'Peak':'Normal'}</span></div>
      <label><input type="checkbox" name="enabled" defaultChecked={rate.enabled} /> Allow map bookings</label>
      <label><input type="checkbox" name="routeChangesEnabled" defaultChecked={rate.routeChangesEnabled??true}/> Allow active route changes</label>
      <label>Radius (km)<input type="number" required min="1" max="100" name="radius" defaultValue={rate.radiusKm}/></label>
      <label>Base (LKR)<input type="number" required min="0" max="10000" name="base" defaultValue={rate.baseLkr}/></label>
      <label>Per km (LKR)<input type="number" required min="1" max="10000" name="km" defaultValue={rate.kmLkr}/></label>
      <label>Surge % (100–200)<input type="number" required min="100" max="200" step="5" name="surge" defaultValue={surge}/></label>
      <label>Custom polygon geofence JSON (optional `[[lat,lng],...]`)<input name="polygon" defaultValue={rate.geofencePolygon ? JSON.stringify(rate.geofencePolygon) : ''} placeholder="[[6.98,81.04],[7.00,81.04],[7.00,81.07]]"/></label>
      <div style={{display:'flex',gap:'8px',flexWrap:'wrap'}}>
        <button disabled={busy} className="primary">Save map fares</button>
        {surge>100&&<button type="button" disabled={busy} className="secondary" onClick={()=>void load({routeId:rate.id,enabled:rate.enabled,routeChangesEnabled:rate.routeChangesEnabled??true,baseLkr:rate.baseLkr,kmLkr:rate.kmLkr,radiusKm:rate.radiusKm,surgePercent:100})}>Reset to 1.00x</button>}
      </div>
    </form>;})}
    {rates && rates.length > 0 && <div className="map-rate">
      <div className="category-card-head"><strong>Quick pickup landmarks &amp; entrances</strong><span className="category-pill">{landmarks.length} saved</span></div>
      <form style={{display:'grid',gap:'8px'}} onSubmit={async event=>{
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        setBusy(true); setMessage('');
        try {
          setLandmarks(await call<LandmarkRow[]>(auth, 'admin/landmarks', {
            routeId: String(fields.get('routeId')),
            name: String(fields.get('name') || '').trim(),
            category: String(fields.get('category') || 'landmark').trim(),
            latitude: Number(fields.get('latitude')),
            longitude: Number(fields.get('longitude')),
          }));
          form.reset();
          setMessage('Pickup landmark added.');
        } catch (e) { setMessage(e instanceof Error ? e.message : 'Could not add landmark.'); }
        finally { setBusy(false); }
      }}>
        <label>Service zone<select name="routeId" required>{rates.map(r=><option key={r.id} value={r.id}>{r.pickup} → {r.dropoff}</option>)}</select></label>
        <label>Landmark / Entrance name<input name="name" placeholder="Badulla Bus Stand Gate 1" required maxLength={80}/></label>
        <label>Category<input name="category" defaultValue="gate" placeholder="gate / station / hotel" maxLength={30}/></label>
        <label>Latitude<input name="latitude" type="number" step="0.0001" required placeholder="6.9896"/></label>
        <label>Longitude<input name="longitude" type="number" step="0.0001" required placeholder="81.0558"/></label>
        <button disabled={busy} className="primary">Add pickup landmark</button>
      </form>
      {landmarks.length > 0 && <ul style={{listStyle:'none',padding:0,margin:'8px 0 0',display:'grid',gap:'6px'}}>
        {landmarks.map(l=><li key={l.id} style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:'8px'}}>
          <span><strong>{l.name}</strong> <small>({l.routeName} · {l.category})</small></span>
          <button type="button" className="secondary" disabled={busy} onClick={async()=>{
            setBusy(true);
            try { setLandmarks(await call<LandmarkRow[]>(auth, 'admin/landmarks', { id: l.id, enabled: !l.enabled })); }
            finally { setBusy(false); }
          }}>{l.enabled ? 'Disable' : 'Enable'}</button>
        </li>)}
      </ul>}
    </div>}
    <form className="map-rate" onSubmit={async event=>{
      event.preventDefault();
      const form=event.currentTarget;
      const fields=new FormData(form);
      setBusy(true);setMessage('');
      try{
        await call(auth,'admin/pricing-plans',{
          pickup:String(fields.get('pickup')||'').trim(),
          dropoff:String(fields.get('dropoff')||'').trim(),
          latitude:Number(fields.get('latitude')),
          longitude:Number(fields.get('longitude')),
          baseLkr:Number(fields.get('base')),
          kmLkr:Number(fields.get('km')),
          radiusKm:Number(fields.get('radius')),
          surgePercent:Number(fields.get('surge')||100),
        });
        form.reset();
        await load();
        setMessage('New pricing plan created and enabled.');
      }catch(e){setMessage(e instanceof Error?e.message:'Could not create pricing plan.');setBusy(false);}
    }}>
      <div className="category-card-head"><strong>Create pricing plan / service zone</strong><span className="category-pill">New plan</span></div>
      <label>Zone / Pickup hub<input name="pickup" placeholder="Galle Fort" required maxLength={80}/></label>
      <label>Default destination<input name="dropoff" placeholder="Unawatuna" required maxLength={80}/></label>
      <label>Center latitude<input name="latitude" type="number" step="0.0001" defaultValue="6.9271" required/></label>
      <label>Center longitude<input name="longitude" type="number" step="0.0001" defaultValue="79.8612" required/></label>
      <label>Radius (km)<input name="radius" type="number" min="1" max="100" defaultValue="25" required/></label>
      <label>Base fare (LKR)<input name="base" type="number" min="0" max="10000" defaultValue="250" required/></label>
      <label>Per km (LKR)<input name="km" type="number" min="1" max="10000" defaultValue="110" required/></label>
      <label>Surge % (100–200)<input name="surge" type="number" min="100" max="200" step="5" defaultValue="100" required/></label>
      <button disabled={busy} className="primary">Create pricing plan</button>
    </form>
  </details>;
}

function Matching({ auth }: { auth: SupabaseClient }) {
  const [routes, setRoutes] = useState<MatchingRoute[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function load(route?: MatchingRoute) {
    setBusy(true);
    setError('');
    try {
      const change = route ? { routeId: route.id, enabled: !route.enabled } : undefined;
      setRoutes(await call<MatchingRoute[]>(auth, 'admin/matching', change));
    } catch { setError('Could not confirm automatic offers. Refresh settings.'); }
    finally { setBusy(false); }
  }
  return <details className="surface matching" onToggle={event => {
    if (event.currentTarget.open && !busy) void load();
  }}>
    <summary>Automatic driver offers</summary>
    <p>Offer rides to available drivers within 5 km. For the first 5 minutes, fresh location updates can trigger another offer if none is pending. Drivers have 45 seconds to accept. You can still dispatch manually.</p>
    <button className="secondary" disabled={busy} onClick={() => void load()}>Refresh settings</button>
    {error && <p role="alert">{error}</p>}
    {routes.map(route => <div key={route.id}>
      <span>{route.pickup} → {route.dropoff}</span>
      <button className="secondary" disabled={busy || !!error || !route.configured}
        onClick={() => void load(route)}>{!route.configured ? 'Pickup coordinates required' :
          route.enabled ? 'Pause automatic offers' : 'Enable automatic offers'}</button>
    </div>)}
  </details>;
}

function SectionTabs({id,label,tabs}:{id:string;label:string;tabs:{label:string;icon:keyof typeof icons;content:ReactNode}[]}){
  const [selected,setSelected]=useState(0);
  const openPanel=useCallback((panel:HTMLDivElement|null)=>{
    const disclosure=panel?.querySelector<HTMLDetailsElement>(':scope > details');
    if(disclosure)disclosure.open=true;
  },[]);
  return <>
    <div className="section-tabs" role="tablist" aria-label={label}>
      {tabs.map((tab,index)=><button key={tab.label} type="button" id={id+'-tab-'+index}
        role="tab" aria-selected={selected===index} aria-controls={id+'-panel'} tabIndex={selected===index?0:-1}
        onClick={()=>setSelected(index)} onKeyDown={event=>{
          const target=event.key==='ArrowRight'?(index+1)%tabs.length:event.key==='ArrowLeft'?(index+tabs.length-1)%tabs.length:event.key==='Home'?0:event.key==='End'?tabs.length-1:null;
          if(target===null)return;
          event.preventDefault();setSelected(target);
          document.getElementById(id+'-tab-'+target)?.focus();
        }}><Glyph name={tab.icon}/>{tab.label}</button>)}
    </div>
    <div id={id+'-panel'} role="tabpanel" aria-labelledby={id+'-tab-'+selected} key={selected} className="section-tab-panel" ref={openPanel}>
      {tabs[selected].content}
    </div>
  </>;
}

function CancellationFee({trip,waive}:{trip:Trip;waive:(reason:string)=>Promise<void>}){
  const [busy,setBusy]=useState(false);
  const [feedback,setFeedback]=useState('');
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(busy)return;
    const reason=String(new FormData(event.currentTarget).get('reason')??'').trim();
    if(reason.length<3){setFeedback('Enter a waiver reason.');return;}
    setBusy(true);setFeedback('');
    try{await waive(reason);setFeedback('Fee waived.');}
    catch{setFeedback('Could not waive the fee. Refresh the ride and try again.');}
    finally{setBusy(false);}
  }
  return <section className="receipt">
    <strong>Uncollected cancellation fee · {currency.format((trip.cancellationMinor??0)/100)}</strong>
    <details><summary>Waive fee</summary><form onSubmit={submit}>
      <label>Waiver reason<input name="reason" required minLength={3} maxLength={200}/></label>
      <button className="secondary" disabled={busy}>{busy?'Saving…':'Confirm waiver'}</button>
    </form></details>
    {feedback&&<p role="status">{feedback}</p>}
  </section>;
}

const dispatchPages=['overview','analytics','rides','drivers','riders','scheduled','pricing','finance','policies','safety','staff','audit','security'] as const;
type DispatchPage=typeof dispatchPages[number];
const dispatchTitles:Record<DispatchPage,string>={
  overview:'Overview',
  analytics:'Analytics',
  rides:'Ride dispatch',
  drivers:'Drivers & Verification',
  riders:'Riders CRM',
  scheduled:'Schedules',
  pricing:'Pricing and promotions',
  finance:'Finance',
  policies:'Zones, Surge & Rules',
  safety:'Safety, SOS & Support',
  staff:'Staff access',
  audit:'Audit log',
  security:'Account security',
};
function dispatchPage():DispatchPage{
  const page=window.location.hash.slice(1);
  return dispatchPages.find(item=>item===page)??'overview';
}

function Loading({label}:{label:string}){
  return <div className="dashboard-loading" role="status"><span aria-hidden="true"/><p>{label}</p></div>;
}

function exportTrips(trips:Trip[]){
  const rows=[['Pickup','Destination','Status','Vehicle category','Payment method','Fare (LKR)','Driver tip (LKR)','Updated at'],
    ...trips.map(trip=>[
      locationLabel(trip.pickup,'Pickup pin'),locationLabel(trip.dropoff,'Destination pin'),
      statuses[trip.status],trip.categoryName??'Standard taxi',(trip.paymentMethod??'cash').toUpperCase(),
      (trip.fareMinor/100).toFixed(2),((trip.tipMinor??0)/100).toFixed(2),
      receiptTime.format(new Date(trip.updatedAt)),
    ])];
  const csv=rows.map(row=>row.map(value=>'"'+(/^[\s]*[=+@-]/.test(value)?"'"+value:value).replaceAll('"','""')+'"').join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');
  link.href=url;link.download='yamu-recent-rides.csv';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function RideTrends({trips}:{trips:Trip[]}){
  const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Colombo',year:'numeric',month:'2-digit',day:'2-digit'});
  const labelFormat=new Intl.DateTimeFormat('en-LK',{month:'short',day:'numeric',timeZone:'UTC'});
  const today=dayFormat.format(new Date());
  const end=Date.parse(today+'T00:00:00Z');
  const days=Array.from({length:7},(_,index)=>{
    const date=new Date(end-(6-index)*86400000);
    const key=date.toISOString().slice(0,10);
    const matches=trips.filter(trip=>dayFormat.format(new Date(trip.updatedAt))===key);
    const cash=trips.filter(trip=>trip.cashRecordedAt&&dayFormat.format(new Date(trip.cashRecordedAt))===key);
    return {key,label:labelFormat.format(date),rides:matches.length,
      fare:cash.reduce((sum,t)=>sum+t.fareMinor,0)/100};
  });
  return <div className="analytics-trends">
    {([{title:'Recent ride activity',values:days.map(d=>d.rides),format:(n:number)=>String(n),color:'var(--brand-primary)'},
      {title:'Recorded cash fares (LKR)',values:days.map(d=>d.fare),format:(n:number)=>n.toLocaleString('en-LK',{maximumFractionDigits:2}),color:'var(--vivid-emerald)'}]).map(chart=>{
      const peak=Math.max(1,...chart.values);
      return <section className="surface trend-card" key={chart.title}>
        <h2>{chart.title}</h2><p className="muted">Last 7 days · recent dispatch records</p>
        <div className="trend-columns" role="group" aria-label={chart.title}>
          {days.map((day,index)=><div className="trend-column" key={day.key} title={day.label+' · '+chart.format(chart.values[index])}>
            <div className="trend-bar-area"><span aria-hidden="true" style={{height:Math.max(2,chart.values[index]/peak*100)+'%',background:chart.color}}/></div>
            <span className="trend-value">{chart.format(chart.values[index])}</span><span className="trend-label">{day.label}</span>
          </div>)}
        </div>
      </section>;
    })}
  </div>;
}

function InteractiveRevenueCharts({trips}:{trips:Trip[]}){
  const [selectedIdx,setSelectedIdx]=useState<number>(6);
  const days=Array.from({length:7},(_,i)=>{
    const d=new Date(Date.now()-(6-i)*86400000);
    const key=d.toISOString().slice(0,10);
    const label=d.toLocaleDateString('en-LK',{weekday:'short',day:'numeric'});
    let revenue=0,completed=0,cancelled=0;
    for(const t of trips){
      if((t.updatedAt||'').slice(0,10)===key){
        if(t.status==='completed'){completed++;revenue+=t.fareMinor;}
        else if(t.status==='cancelled'){cancelled++;}
      }
    }
    return {key,label,revenue,completed,cancelled};
  });
  const maxRev=Math.max(10000,...days.map(d=>d.revenue));
  const maxCnt=Math.max(1,...days.map(d=>d.completed+d.cancelled));
  const active=days[selectedIdx]??days[6];
  return <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(290px, 1fr))',gap:14}}>
    <section className="surface matching" style={{padding:16}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline',gap:8,marginBottom:10}}>
        <div><h2 style={{margin:0,fontSize:16}}>7-day revenue trend</h2><small style={{color:'var(--ink-secondary)'}}>{active.label}: <strong>{currency.format(active.revenue/100)}</strong> ({active.completed} rides)</small></div>
      </div>
      <svg viewBox="0 0 350 130" style={{width:'100%',height:140,display:'block'}} role="img" aria-label="7 day revenue bar chart">
        {days.map((d,i)=>{
          const h=Math.max(4,Math.round((d.revenue/maxRev)*88));
          const x=i*48+12;
          const isSel=i===selectedIdx;
          return <g key={d.key} style={{cursor:'pointer'}} onMouseEnter={()=>setSelectedIdx(i)} onClick={()=>setSelectedIdx(i)}>
            <rect x={x} y={100-h} width={30} height={h} rx={6} fill={isSel?'#E8A838':'#0F3D3E'} opacity={isSel?1:0.82}/>
            <text x={x+15} y={118} textAnchor="middle" fontSize="10" fill="#536761" fontWeight={isSel?'700':'500'}>{d.label.split(' ')[0]}</text>
          </g>;
        })}
      </svg>
    </section>
    <section className="surface matching" style={{padding:16}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline',gap:8,marginBottom:10}}>
        <div><h2 style={{margin:0,fontSize:16}}>Daily completion vs cancellations</h2><small style={{color:'var(--ink-secondary)'}}>{active.label}: <strong style={{color:'#047857'}}>{active.completed} done</strong> · <strong style={{color:'#E11D48'}}>{active.cancelled} cancelled</strong></small></div>
      </div>
      <svg viewBox="0 0 350 130" style={{width:'100%',height:140,display:'block'}} role="img" aria-label="7 day completion vs cancellation chart">
        {days.map((d,i)=>{
          const compH=Math.round((d.completed/maxCnt)*88);
          const cancH=Math.round((d.cancelled/maxCnt)*88);
          const x=i*48+12;
          const isSel=i===selectedIdx;
          return <g key={d.key} style={{cursor:'pointer'}} onMouseEnter={()=>setSelectedIdx(i)} onClick={()=>setSelectedIdx(i)}>
            {cancH>0&&<rect x={x} y={100-compH-cancH} width={30} height={cancH} rx={4} fill="#E11D48" opacity={isSel?1:0.78}/>}
            {compH>0&&<rect x={x} y={100-compH} width={30} height={compH} rx={4} fill="#10B981" opacity={isSel?1:0.85}/>}
            {compH===0&&cancH===0&&<rect x={x} y={96} width={30} height={4} rx={2} fill="#D5DDD9"/>}
            <text x={x+15} y={118} textAnchor="middle" fontSize="10" fill="#536761" fontWeight={isSel?'700':'500'}>{d.label.split(' ')[0]}</text>
          </g>;
        })}
      </svg>
    </section>
  </div>;
}

function Analytics({trips}:{trips:Trip[]}){
  const completed=trips.filter(trip=>trip.status==='completed');
  const cancelled=trips.filter(trip=>trip.status==='cancelled');
  const active=trips.length-completed.length-cancelled.length;
  const totalRevenueMinor=completed.reduce((sum,t)=>sum+t.fareMinor,0);
  const cashRevenueMinor=completed.filter(t=>(t.paymentMethod??'cash')==='cash').reduce((sum,t)=>sum+t.fareMinor,0);
  const cardRevenueMinor=completed.filter(t=>t.paymentMethod==='card'||t.paymentMethod==='lankaqr'||t.paymentMethod==='wallet').reduce((sum,t)=>sum+t.fareMinor,0);
  const totalTipsMinor=completed.reduce((sum,t)=>sum+(t.tipMinor??0),0);
  const totalDiscountsMinor=completed.reduce((sum,t)=>sum+(t.discountMinor??0),0);
  const completionRate=trips.length?Math.round((completed.length/trips.length)*100):0;
  const avgFareMinor=completed.length?Math.round(totalRevenueMinor/completed.length):0;
  const groups=[
    {label:'Completed',count:completed.length,color:'var(--vivid-emerald)'},
    {label:'In progress or waiting',count:active,color:'var(--vivid-sky)'},
    {label:'Cancelled',count:cancelled.length,color:'var(--vivid-coral)'},
  ];
  const categories=new Map<string,{count:number;revenue:number}>();
  for(const trip of trips){
    const category=trip.categoryName??'Standard taxi';
    const cur=categories.get(category)??{count:0,revenue:0};
    categories.set(category,{count:cur.count+1,revenue:cur.revenue+(trip.status==='completed'?trip.fareMinor:0)});
  }
  const reasons=new Map<string,number>();
  for(const trip of cancelled){
    const r=trip.cancellationReason||'Unspecified';
    reasons.set(r,(reasons.get(r)??0)+1);
  }
  return <>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:8}}>
      <p>Executive analytics across the latest {trips.length} rides.</p>
      {!!trips.length&&<button type="button" className="secondary" onClick={()=>exportTrips(trips)}>Export analytics CSV</button>}
    </div>
    <div className="kpi-grid">
      <article className="surface kpi-card"><span>Completion rate</span><strong>{completionRate}%</strong><small>{completed.length} of {trips.length} rides</small></article>
      <article className="surface kpi-card"><span>Gross ride revenue</span><strong>{currency.format(totalRevenueMinor/100)}</strong><small>Avg {currency.format(avgFareMinor/100)} / ride</small></article>
      <article className="surface kpi-card"><span>Cash vs Online / Card / QR</span><strong>{currency.format(cashRevenueMinor/100)}</strong><small>Online: {currency.format(cardRevenueMinor/100)}</small></article>
      <article className="surface kpi-card"><span>Driver tips &amp; discounts</span><strong>{currency.format(totalTipsMinor/100)}</strong><small>Promo discounts: {currency.format(totalDiscountsMinor/100)}</small></article>
    </div>
    <InteractiveRevenueCharts trips={trips}/>
    <RideTrends trips={trips}/>
    {!!trips.length&&<SectionTabs id="analytics-views" label="Analytics views" tabs={[
      {label:'Ride outcomes',icon:'chart',content:<section className="surface matching analytics-chart">
        <h2>Ride outcomes</h2>
        {groups.map(group=><div key={group.label}><div><strong>{group.label}</strong><span>{group.count}</span></div>
          <div className="analytics-bar" aria-hidden="true"><span style={{width:(group.count/trips.length*100)+'%',background:group.color}}/></div>
        </div>)}
      </section>},
      {label:'Vehicle categories',icon:'car',content:<section className="surface matching analytics-chart">
        <h2>Rides &amp; revenue by vehicle category</h2>
        {[...categories].sort((a,b)=>b[1].count-a[1].count).map(([name,stat])=><div key={name}>
          <div><strong>{name}</strong><span>{stat.count} rides · {currency.format(stat.revenue/100)}</span></div>
          <div className="analytics-bar" aria-hidden="true"><span style={{width:(stat.count/trips.length*100)+'%',background:'var(--vivid-violet)'}}/></div>
        </div>)}
      </section>},
      {label:'Cancellations',icon:'x',content:<section className="surface matching analytics-chart">
        <h2>Cancellation breakdown</h2>
        {reasons.size?[...reasons].sort((a,b)=>b[1]-a[1]).map(([reason,count])=><div key={reason}>
          <div><strong>{reason}</strong><span>{count}</span></div>
          <div className="analytics-bar" aria-hidden="true"><span style={{width:(count/Math.max(1,cancelled.length)*100)+'%',background:'var(--vivid-coral)'}}/></div>
        </div>):<p>No cancelled rides in this window.</p>}
      </section>},
    ]}/>}
  </>;
}

function Dispatch({ auth, onSignOut, scope }: { auth: SupabaseClient; onSignOut: () => void; scope:StaffScope }) {
  const [data, setData] = useState<{ trips: Trip[]; drivers: Driver[]; checkedAt: Date }>();
  const pages:ReadonlyArray<DispatchPage>=scope==='admin'?dispatchPages:scope==='dispatch'?['overview','analytics','rides','scheduled','security']:scope==='finance'?['finance','security']:scope==='verification'?['drivers','security']:['safety','security'];
  const allowedPage=()=>pages.includes(dispatchPage())?dispatchPage():pages[0];
  const [section,setSection]=useState(allowedPage);
  useEffect(()=>{
    function navigate(){setSection(allowedPage());window.scrollTo(0,0);}
    window.addEventListener('hashchange',navigate);
    return()=>window.removeEventListener('hashchange',navigate);
  },[]);
  const [connectionError, setConnectionError] = useState('');
  const [feedback, setFeedback] = useState<{ tripId: string; message: string; expiresAt?: number }>();
  const [selectedId, setSelectedId] = useState('');
  const rideDialog=useRef<HTMLDialogElement>(null);
  const [driverId, setDriverId] = useState('');
  const [page,setPage]=useState(1);
  const [search,setSearch]=useState('');
  const [cmdOpen,setCmdOpen]=useState(false);
  useEffect(()=>{
    const onKey=(e:KeyboardEvent)=>{
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){
        e.preventDefault();
        setCmdOpen(v=>!v);
      }
    };
    window.addEventListener('keydown',onKey);
    return()=>window.removeEventListener('keydown',onKey);
  },[]);
  const [filter, setFilter] = useState<'all' | 'waiting'>('all');
  const [refresh, setRefresh] = useState(0);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if(scope!=='admin'&&scope!=='dispatch')return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let connected = false;
    async function poll() {
      if (document.visibilityState === 'visible') {
        try {
          const [trips, drivers] = await Promise.all([
            call<Trip[]>(auth, 'admin/trips', undefined, controller.signal),
            call<Driver[]>(auth, 'admin/drivers', undefined, controller.signal),
          ]);
          if (!controller.signal.aborted) { setData({ trips, drivers, checkedAt: new Date() }); setConnectionError(''); }
        } catch (failure) {
          if (!controller.signal.aborted) setConnectionError(failure instanceof Error ? failure.message : 'Dispatch is unavailable.');
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, connected ? 15000 : 5000);
    }
    function refreshOnReturn() {
      if (document.visibilityState === 'visible') setRefresh(value => value + 1);
    }
    const channel = auth.channel('yamu:sync:dispatch')
      .on('broadcast', { event: 'sync' }, () => { clearTimeout(timer); void poll(); })
      .subscribe(status => { connected = status === 'SUBSCRIBED'; });
    document.addEventListener('visibilitychange', refreshOnReturn);
    void poll();
    return () => {
      document.removeEventListener('visibilitychange', refreshOnReturn);
      controller.abort();
      clearTimeout(timer);
      void auth.removeChannel(channel);
    };
  }, [auth, refresh,scope]);

  const trips = data?.trips ?? [];
  const waiting = trips.filter(trip => trip.status === 'requested').length;
  const active = trips.filter(trip => ['assigned', 'arrived', 'in_progress'].includes(trip.status)).length;
  const term=search.trim().toLocaleLowerCase();
  const shown=trips.filter(trip=>(filter==='all'||trip.status==='requested')&&
    (!term||[trip.pickup,trip.dropoff,trip.guestName,trip.categoryName,trip.pickupIdentity?.name]
      .some(value=>value?.toLocaleLowerCase().includes(term))));
  const pageSize=10;
  const pageCount=Math.max(1,Math.ceil(shown.length/pageSize));
  const currentPage=Math.min(page,pageCount);
  const first=(currentPage-1)*pageSize;
  const visibleRides=shown.slice(first,first+pageSize);
  const selected=trips.find(trip=>trip.id===selectedId);
  const showRideDetails=section==='rides'&&!!selected;
  useEffect(()=>{
    const dialog=rideDialog.current;
    if(showRideDetails&&!dialog?.open)dialog?.showModal();
    if(!showRideDetails&&dialog?.open)dialog.close();
  },[showRideDetails]);
  function changePage(next:number){
    setPage(next);setSelectedId('');setDriverId('');setFeedback(undefined);
  }
  const drivers = (data?.drivers ?? []).filter(driver => driver.available);

  const candidates = drivers.filter(driver => (!selected?.categoryCode||driver.categoryCode===selected.categoryCode) && !selected?.declinedDrivers?.some(d => d.id === driver.id));
  const declined = selected?.declinedDrivers ?? [];
  const canSend = candidates.some(driver => driver.id === driverId);

  useEffect(() => {
    if (!feedback?.expiresAt) return;
    const timer = setTimeout(() => setFeedback(undefined), Math.max(0, feedback.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [feedback]);

  async function sendOffer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !canSend || sending) return;
    setSending(true);
    setFeedback(undefined);
    try {
      const sent = await call<{ expiresAt: string }>(auth, 'admin/trips/' + selected.id + '/offers', { driverId });
      void auth.channel('yamu:sync:dispatch').send({ type: 'broadcast', event: 'sync', payload: { ts: Date.now() } }).catch(() => {});
      setFeedback({ tripId: selected.id, expiresAt: Date.parse(sent.expiresAt),
        message: 'Offer sent. It expires at ' + time.format(new Date(sent.expiresAt)) + '.' });
      setRefresh(value => value + 1);
    } catch (failure) {
      setFeedback({ tripId: selected.id, message: failure instanceof Error ? failure.message : 'Could not send the offer.' });
    } finally { setSending(false); }
  }

  return <div className="workspace">
    <div className="admin-shell">
      <aside className="admin-sidebar">
        <div className="brand-lockup">
          <span className="brand-logo-slot" aria-hidden="true" dangerouslySetInnerHTML={{__html:logo}}/>
          <div className="brand-wordmark"><strong>yamu.taxi</strong><span>Admin Command</span></div>
        </div>
        <nav className="admin-nav-group" aria-label="Dispatch sections">
          {[
            {label:'Live operations',links:[['overview','Overview','dashboard'],['analytics','Analytics','chart'],['rides','Recent rides','route'],['scheduled','Schedules','calendar']]},
            {label:'Fleet and trust',links:[['drivers','Drivers & Verification','fileCheck'],['riders','Riders CRM','users'],['safety','Safety, SOS & Support','shield']]},
            {label:'Staff',links:[['staff','Staff access','users'],['audit','Audit log','shield'],['security','Account security','lock']]},
            {label:'Pricing and policy',links:[['pricing','Pricing and promotions','cash'],['finance','Finance','chart'],['policies','Zones, Surge & Rules','settings']]},
          ].map(group=><div className="admin-nav-group" key={group.label}>
            <span className="admin-nav-label">{group.label}</span>
            {group.links.filter(([id])=>pages.includes(id as DispatchPage)).map(([id,label,icon])=><a className={'admin-nav-btn'+(section===id?' active':'')} href={'#'+id} key={id} aria-current={section===id?'page':undefined}>
              <span className="nav-left"><Glyph name={icon as keyof typeof icons}/>{label}</span>
              {id==='rides'&&active+waiting>0&&<span className="admin-nav-count" aria-label={`${active+waiting} open rides`}>{active+waiting}</span>}
            </a>)}
          </div>)}
        </nav>
        <footer className="admin-sidebar-footer">
          <div className="admin-staff-status">
            <EnvironmentLabel/>
            <span className="admin-mfa-status"><Glyph name="shield"/> MFA verified</span>
          </div>
          <button className="secondary" onClick={onSignOut}>Sign out</button>
        </footer>
      </aside>
      <div className="admin-main">
        <header className="admin-topbar">
          <div className="admin-topbar-title"><h1 id="dispatch-page-title">{dispatchTitles[section]}</h1></div>
          <div style={{display:'flex',alignItems:'center',gap:'10px',flexWrap:'wrap',flex:1,justifyContent:'flex-end'}}>
            <div style={{position:'relative',display:'flex',alignItems:'center',width:'clamp(250px, 34vw, 390px)',maxWidth:'100%'}}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#526666" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{position:'absolute',left:'12px',pointerEvents:'none'}}>
                <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
              </svg>
              <input
                type="search"
                aria-label="Global quick search"
                placeholder="Search rides, drivers, plates… (⌘K)"
                value={search}
                onChange={e=>{
                  setSearch(e.target.value);
                  if (e.target.value.trim() && section !== 'rides') {
                    setFilter('all');
                    changePage(1);
                  }
                }}
                onKeyDown={e=>{
                  if (e.key === 'Enter' && search.trim()) {
                    const q = search.trim().toLowerCase();
                    const hitDriver = data?.drivers.some(d => d.displayName.toLowerCase().includes(q) || (d.plate ?? '').toLowerCase().includes(q));
                    const hitTrip = trips.some(t => t.id.toLowerCase().includes(q) || t.pickup.toLowerCase().includes(q) || t.dropoff.toLowerCase().includes(q));
                    if (hitTrip) { setFilter('all'); changePage(1); window.location.hash = 'rides'; }
                    else if (hitDriver) { window.location.hash = 'drivers'; }
                    else { window.location.hash = 'riders'; }
                  }
                }}
                style={{width:'100%',padding:'8px 54px 8px 36px',borderRadius:'12px',border:'1.5px solid var(--border)',background:'#FBF8F3',fontSize:'13.5px',color:'#172626',outline:'none'}}
              />
              {search
                ? <button type="button" aria-label="Clear search" onClick={()=>setSearch('')} style={{position:'absolute',right:'8px',border:'none',background:'transparent',color:'#526666',cursor:'pointer',fontSize:'16px',lineHeight:1,padding:'4px'}}>×</button>
                : <button type="button" aria-label="Open command palette" onClick={()=>setCmdOpen(true)} style={{position:'absolute',right:'8px',border:'1px solid #D6CFC2',background:'#fff',color:'#526666',cursor:'pointer',fontSize:'11px',fontWeight:700,borderRadius:'6px',padding:'2px 6px'}}>⌘K</button>}
            </div>
            <CommandPalette
              open={cmdOpen}
              onClose={()=>setCmdOpen(false)}
              items={[
                ...pages.map((p): CommandItem => ({
                  id: 'nav-' + p,
                  group: 'Navigation',
                  title: dispatchTitles[p],
                  subtitle: `Open ${dispatchTitles[p]} section`,
                  onSelect: () => { window.location.hash = p; },
                })),
                ...(data?.drivers ?? []).slice(0, 8).map((d): CommandItem => ({
                  id: 'drv-' + d.id,
                  group: 'Drivers',
                  title: d.displayName,
                  subtitle: `${d.plate || 'No plate'} · ${d.online ? 'Online' : 'Offline'}`,
                  badge: d.available ? 'Available' : undefined,
                  onSelect: () => { setSearch(d.displayName); window.location.hash = 'drivers'; },
                })),
                ...trips.slice(0, 6).map((t): CommandItem => ({
                  id: 'trip-' + t.id,
                  group: 'Live Rides',
                  title: `${locationLabel(t.pickup, 'Pickup')} → ${locationLabel(t.dropoff, 'Dropoff')}`,
                  subtitle: `${statuses[t.status]} · LKR ${(t.fareMinor / 100).toFixed(0)}`,
                  badge: t.categoryName ?? 'Standard',
                  onSelect: () => { setSelectedId(t.id); window.location.hash = 'rides'; },
                })),
                {
                  id: 'act-refresh',
                  group: 'Quick Actions',
                  title: 'Refresh all live dispatch data',
                  subtitle: 'Sync latest trips, drivers, and KPIs',
                  onSelect: () => setRefresh(v => v + 1),
                },
                {
                  id: 'act-export',
                  group: 'Quick Actions',
                  title: 'Export rides report (CSV)',
                  subtitle: 'Download current trips table as CSV',
                  onSelect: () => exportTrips(trips),
                },
              ]}
            />
            {(section==='overview'||section==='rides')&&<div className="refresh">
              {section==='overview'&&<span>{data?'Updated at '+time.format(data.checkedAt):'Connecting…'}</span>}
              <button className="secondary admin-icon-button" aria-label="Refresh rides" title="Refresh rides" onClick={()=>setRefresh(value=>value+1)}><Glyph name="refresh"/></button>
            </div>}
          </div>
        </header>
        <main className="admin-content" id="dispatch-content">
      {section==='overview'&&<section aria-labelledby="dispatch-page-title">
      {connectionError && <p className="error" role="alert">{connectionError} {data && 'Showing the last update.'}</p>}
      <dl className="kpi-grid overview-metrics">
        {(() => {
          const days=Array.from({length:7},(_,i)=>{const d=new Date(Date.now()-(6-i)*864e5);return d.toISOString().slice(0,10);});
          const ridesByDay=days.map(day=>trips.filter(t=>t.updatedAt.slice(0,10)===day).length);
          const faresByDay=days.map(day=>trips.filter(t=>t.status==='completed'&&t.cashRecordedAt&&t.updatedAt.slice(0,10)===day).reduce((s,t)=>s+t.fareMinor,0));
          return [
            {label:'Active live rides',value:active,icon:'route',tone:'sky',spark:ridesByDay,stroke:'var(--vivid-sky)'},
            {label:'Online fleet',value:data?.drivers.filter(driver=>driver.online&&driver.available).length??0,icon:'car',tone:'emerald'},
            {label:'Waiting for driver',value:waiting,icon:'clock',tone:'amber'},
            {label:'Cash fares in recent rides',value:currency.format(trips.filter(trip=>trip.status==='completed'&&trip.cashRecordedAt).reduce((sum,trip)=>sum+trip.fareMinor,0)/100),icon:'cash',tone:'coral',spark:faresByDay,stroke:'var(--vivid-coral)'},
          ].map(metric=><div className={'surface kpi-card kpi-'+metric.tone} key={metric.label}>
            <dt className="kpi-top">{metric.label}<span className={'kpi-icon '+metric.tone}><Glyph name={metric.icon as keyof typeof icons}/></span></dt>
            <dd className="kpi-value">{data?metric.value:'—'}</dd>
            {data&&metric.spark&&<Sparkline values={metric.spark} stroke={metric.stroke!}/>}
          </div>);
        })()}
      </dl>
        {data&&<FleetMap drivers={data.drivers} trips={trips}/>}
        {data&&(scope==='admin'||scope==='dispatch')&&<Broadcast request={(path,body)=>call(auth,path,body)}/>}
        {data&&<RideTrends trips={trips}/>}
        <section className="surface overview-recent">
          <div className="panel-head"><h2>Recent dispatch activity</h2><a className="summary-link" href="#rides">View all <Glyph name="route"/></a></div>
          {!data?<Loading label="Loading recent rides…"/>:trips.length===0?<p className="empty">No rides yet.</p>:
            <ul className="overview-ride-list">{trips.slice(0,5).map(trip=><li key={trip.id}>
              <button type="button" onClick={()=>{setSelectedId(trip.id);setFilter('all');setSearch('');window.location.hash='rides';}}>
                <span className="overview-ride-icon"><Glyph name="route"/></span>
                <span><strong>{locationLabel(trip.pickup,'Pickup pin')} → {locationLabel(trip.dropoff,'Destination pin')}</strong><small>{receiptTime.format(new Date(trip.updatedAt))}</small></span>
                <span className={'status '+trip.status}>{statuses[trip.status]}</span>
              </button>
            </li>)}</ul>}
        </section>
      </section>}
      {section==='analytics'&&<section className="dispatch-group" aria-labelledby="dispatch-page-title">
        {connectionError&&<p className="error" role="alert">{connectionError}</p>}
        {data?<Analytics trips={trips}/>:!connectionError&&<Loading label="Loading analytics…"/>}
      </section>}
      {section==='rides'&&<section aria-labelledby="dispatch-page-title">
      <div className="ride-actions"><button className="secondary" disabled={!shown.length} onClick={()=>exportTrips(shown)}><Glyph name="download"/> Export CSV</button></div>
      {connectionError&&<p className="error" role="alert">{connectionError}</p>}
      <div className="ride-queue-layout">
        <section className="surface queue" aria-labelledby="queue-heading">
          <div className="panel-head">
            <div><h2 id="queue-heading">Recent rides</h2>{!!shown.length&&<small className="queue-subtotal">{shown.length} rides · {currency.format(shown.reduce((sum,t)=>sum+t.fareMinor,0)/100)}</small>}</div>
            <div className="filters" aria-label="Ride filter">
            <button aria-pressed={filter === 'all'} onClick={() => { setFilter('all'); changePage(1); }}>All rides</button>
            <button aria-pressed={filter === 'waiting'} onClick={() => { setFilter('waiting'); changePage(1); }}>Waiting</button>
          </div></div>
          <label className="ride-search"><span><Glyph name="search"/> Search recent rides</span>
            <input value={search} type="search" placeholder="Pickup, destination, passenger or driver" onChange={event=>{setSearch(event.target.value);changePage(1);}}/>
          </label>
          {visibleRides.length ? <div className="rides-table-wrap">
            <div className="rides-table-head" aria-hidden="true"><span>ID</span><span>Route</span><span>Category</span><span>Updated</span><span>Fare</span><span>Status</span></div>
            <ul className="trip-list rides-table-body">{visibleRides.map(trip => <li key={trip.id}>
              <button className="rides-table-row" aria-haspopup="dialog" onClick={() => { setSelectedId(trip.id); setFeedback(undefined); setDriverId(''); }}>
                <span className="ride-id-cell">#{trip.id.slice(0,8).toUpperCase()}</span>
                <span className="ride-route-cell"><strong>{locationLabel(trip.pickup,"Pickup pin")} → {locationLabel(trip.dropoff,"Destination pin")}</strong>{trip.pickupAt && <small>Scheduled · {receiptTime.format(new Date(trip.pickupAt))}</small>}</span>
                <span className="ride-cat-cell">{trip.categoryName??'Standard'}</span>
                <span className="ride-time-cell">{time.format(new Date(trip.updatedAt))}</span>
                <span className="ride-fare-cell">{currency.format(trip.fareMinor / 100)}{!!trip.tipMinor&&<small style={{display:'block',fontSize:'0.75rem',color:'var(--teal)'}}>+{currency.format(trip.tipMinor / 100)} tip</small>}</span>
                <span className={'status ' + trip.status}>{statuses[trip.status]}</span>
              </button>
            </li>)}</ul>
          </div> : <>{data||connectionError?<p className="empty">{data?'No rides in this view.':'Refresh to try again.'}</p>:<Loading label="Loading rides…"/>}</>}
          {!!shown.length&&<nav className="queue-pages" aria-label="Recent rides pages">
            <p role="status">{first+1}–{first+visibleRides.length} of {shown.length} recent rides</p>
            <div><button className="secondary admin-icon-button page-previous" aria-label="Previous page" title="Previous page" disabled={currentPage===1} onClick={()=>changePage(currentPage-1)}><Glyph name="navigation"/></button>
              <span>Page {currentPage} of {pageCount}</span>
              <button className="secondary admin-icon-button page-next" aria-label="Next page" title="Next page" disabled={currentPage===pageCount} onClick={()=>changePage(currentPage+1)}><Glyph name="navigation"/></button>
            </div>
          </nav>}
        </section>
        <dialog ref={rideDialog} className="surface ride-dialog" aria-labelledby="details-heading"
          onCancel={event=>{if(sending)event.preventDefault();}}
          onClose={()=>{if(section==='rides')setSelectedId('');}}>
          <div className="ride-dialog-heading">
            <h2 id="details-heading">Ride details</h2>
            <button type="button" className="secondary admin-icon-button" aria-label="Close ride details" disabled={sending}
              onClick={()=>rideDialog.current?.close()}><Glyph name="x"/></button>
          </div>
          {selected && <div className="details">
            <span className={'status ' + selected.status}>{statuses[selected.status]}</span>
            <dl className="route"><div><dt>Pickup</dt><dd>{locationLabel(selected.pickup,"Pickup pin")}</dd></div><div><dt>Drop-off</dt><dd>{locationLabel(selected.dropoff,"Destination pin")}</dd></div><div><dt>{(selected.paymentMethod??'cash').toUpperCase()} fare {selected.categoryName&&`· ${selected.categoryName}`}</dt><dd>{currency.format(selected.fareMinor / 100)}{!!selected.tipMinor&&` (+ ${currency.format(selected.tipMinor / 100)} tip)`}{selected.paymentStatus&&` · ${selected.paymentStatus.toUpperCase()}`}</dd></div></dl>
            {selected.paymentStatus==='paid'&&!selected.refundSupported&&['card','lankaqr'].includes(selected.paymentMethod??'')&&<p>Process refunds through the original payment provider.</p>}
            {selected.refundSupported&&selected.paymentStatus==='paid'&&<button type="button" className="secondary" disabled={sending} onClick={async()=>{
              setSending(true); setFeedback(undefined);
              try {
                await call(auth,`admin/payments/trips/${selected.id}/refund`,{});
                setFeedback({tripId:selected.id,message:'Online payment refunded.'});
                setRefresh(value=>value+1);
              } catch (e) { setFeedback({tripId:selected.id,message:e instanceof Error?e.message:'Could not refund online payment.'}); }
              finally { setSending(false); }
            }}>Refund online payment</button>}
            {!!selected.discountMinor&&<p>Original {currency.format((selected.originalFareMinor??selected.fareMinor)/100)} · Discount {currency.format(selected.discountMinor/100)}</p>}
            {selected.cancellationReason && <p>Cancellation reason · {selected.cancellationReason}</p>}
            {declined.length > 0 && <p>Declined · {declined.map(d => d.name).join(', ')}</p>}
            {selected.searchUntil && <p>Searching until {time.format(new Date(selected.searchUntil))}</p>}
            {selected.arrivedAt&&<p>Driver arrived · {time.format(new Date(selected.arrivedAt))}</p>}
            {!!selected.waitingMinor&&<p>Waiting fee · {currency.format(selected.waitingMinor/100)}</p>}
            {!!selected.cancellationMinor&&<CancellationFee key={selected.id} trip={selected} waive={async reason=>{
              await call(auth,'admin/pickup-policy',{action:'waive',tripId:selected.id,reason});
              setRefresh(value=>value+1);
            }}/> }
            {selected.guestName && <p>Guest passenger · {selected.guestName}</p>}
            {selected.pickupIdentity && <dl className="route">
              <div><dt>Driver at assignment</dt><dd>{selected.pickupIdentity.name}</dd></div>
              <div><dt>Vehicle</dt><dd>{selected.pickupIdentity.colour} {selected.pickupIdentity.vehicle}</dd></div>
              <div><dt>Registration plate</dt><dd><strong>{selected.pickupIdentity.plate}</strong></dd></div>
            </dl>}
            {selected.mapDetails?.pickup && selected.mapDetails.dropoff && <a target="_blank" rel="noreferrer" href={'https://www.google.com/maps/dir/?api=1&origin='+selected.mapDetails.pickup.latitude+','+selected.mapDetails.pickup.longitude+'&destination='+selected.mapDetails.dropoff.latitude+','+selected.mapDetails.dropoff.longitude+(selected.mapDetails.stops?.length?'&waypoints='+encodeURIComponent(selected.mapDetails.stops.map(p=>p.latitude+','+p.longitude).join('|')):'')}>View route in Google Maps</a>}
            {selected.mapDetails?.pickup && selected.mapDetails.dropoff && import.meta.env.VITE_GOOGLE_EMBED_KEY && <iframe title="Google Maps ride route" loading="lazy" referrerPolicy="strict-origin-when-cross-origin" style={{width:'100%',height:260,border:0}} src={'https://www.google.com/maps/embed/v1/directions?key='+encodeURIComponent(import.meta.env.VITE_GOOGLE_EMBED_KEY)+'&origin='+selected.mapDetails.pickup.latitude+','+selected.mapDetails.pickup.longitude+'&destination='+selected.mapDetails.dropoff.latitude+','+selected.mapDetails.dropoff.longitude+(selected.mapDetails.stops?.length?'&waypoints='+encodeURIComponent(selected.mapDetails.stops.map(p=>p.latitude+','+p.longitude).join('|')):'')}/>}
            {selected.mapDetails?.stops?.map((_,i)=><p key={i}>Stop {i+1}{i<(selected.completedStops??0)?' · Completed':''}</p>)}
            {selected.mapDetails && <p>{(selected.mapDetails.meters/1000).toFixed(3)} km {selected.mapDetails.distanceSource==="road"?"by road":"straight-line"} · {currency.format(selected.mapDetails.baseMinor/100)} base + {currency.format(selected.mapDetails.perKmMinor/100)} per km</p>}
            {['assigned','arrived','in_progress'].includes(selected.status) && <TripSharing key={selected.id} id={selected.id} request={(path,body)=>call(auth,path,body)}/>}
            {selected.status === 'completed' && (selected.cashRecordedAt ?
              <section className="receipt">
                <strong>Cash received</strong>
                <time dateTime={selected.cashRecordedAt}>{receiptTime.format(new Date(selected.cashRecordedAt))}</time>
                <span>Receipt #{selected.id.slice(0, 12).toUpperCase()}</span>
              </section> : <p className="error">No cash receipt recorded.</p>)}
            {selected.status === 'requested' && <form onSubmit={sendOffer}>
              <label>Eligible driver<select value={canSend ? driverId : ''} onChange={event => setDriverId(event.target.value)} required disabled={sending || !!connectionError}>
                <option value="">{candidates.length ? 'Choose a driver' : 'No drivers available'}</option>
                {candidates.map(driver => <option key={driver.id} value={driver.id}>{driver.displayName}</option>)}
              </select></label>
              <button className="primary" disabled={!canSend || sending || !!connectionError}>{sending ? 'Sending…' : 'Send offer'}</button>
            </form>}
            {selected.status === 'requested' && !declined.some(d => d.id === driverId) && feedback?.tripId === selected.id &&
              <p className="feedback" role="status">{feedback.message}</p>}
          </div>}
        </dialog>
      </div>
      </section>}
      {section==='drivers'&&scope==='verification'&&<Verification request={(path,body)=>call(auth,path,body)} onChange={()=>{}} embedded/>}
      {section==='security'&&<BackupAuthenticator auth={auth}/>}
      {section==='staff'&&scope==='admin'&&<Staff request={(path,body)=>call(auth,path,body)}/>}
      {section==='riders'&&(scope==='admin'||scope==='support')&&<Riders request={(path,body)=>call(auth,path,body)} canManage={scope==='admin'}/>}
      {section==='audit'&&scope==='admin'&&<AuditLog request={(path,body)=>call(auth,path,body)}/>}
      {section==='drivers'&&scope==='admin'&&<section className="dispatch-group" aria-labelledby="dispatch-page-title">
        <SectionTabs id="driver-views" label="Driver views" tabs={[
          {label:'Availability',icon:'car',content:<div className="surface matching">
            {!data?<Loading label="Loading drivers…"/>:!data.drivers.length?<p>No drivers available.</p>:
              <ul className="driver-status-list">{data.drivers.map(driver=><li key={driver.id}>
                <strong>{driver.displayName}</strong><span className="status">{driver.online?'Online':driver.available?'Manual dispatch only':'Offline or on trip'}</span>
              </li>)}</ul>}
          </div>},
          {label:'Document verification',icon:'fileCheck',content:<Verification request={(path,body)=>call(auth,path,body)} onChange={()=>setRefresh(value=>value+1)} embedded/>},
        ]}/>
      </section>}
      {section==='scheduled'&&<section className="dispatch-group" aria-labelledby="dispatch-page-title">
        <Schedules request={(path,body)=>call(auth,path,body)} />
      </section>}
      {section==='pricing'&&<section className="dispatch-group" aria-labelledby="dispatch-page-title">
        <SectionTabs id="pricing-views" label="Pricing views" tabs={[
          {label:'Vehicle categories',icon:'car',content:<Categories request={(path,body)=>call(auth,path,body)}/>},
          {label:'Map fares',icon:'mapPin',content:<MapRates auth={auth}/>},
          {label:'Fare simulator',icon:'car',content:<FareSimulator auth={auth}/>},
          {label:'Promotions and referrals',icon:'cash',content:<Promotions request={(path,body)=>call(auth,path,body)}/>},
        ]}/>
      </section>}
      {section==='finance'&&<section className="dispatch-group" aria-labelledby="dispatch-page-title">
        <SectionTabs id="finance-views" label="Finance views" tabs={[
          {label:'Cash commissions & settlements',icon:'cash',content:<Finance request={(path,body)=>call(auth,path,body)}/>},
          {label:'Driver online-ride payouts',icon:'chart',content:<Payouts request={(path,body)=>call(auth,path,body)}/>},
        ]}/>
      </section>}
      {section==='policies'&&<section className="dispatch-group" aria-labelledby="dispatch-page-title">
        <SectionTabs id="policy-views" label="Dispatch policy views" tabs={[
          {label:'Platform settings',icon:'settings',content:<PlatformSettings request={(path,body)=>call(auth,path,body)}/>},
          {label:'Driver offers',icon:'zap',content:<Matching auth={auth}/>},
          {label:'Waiting and cancellation',icon:'clock',content:<PickupPolicy request={(path,body)=>call(auth,path,body)}/>},
          {label:'Simultaneous rides',icon:'route',content:<ConcurrentRides request={(path,body)=>call(auth,path,body)} select={id=>{
            const position=trips.findIndex(trip=>trip.id===id);
            setSearch('');setFilter('all');changePage(position<0?1:Math.floor(position/pageSize)+1);
            setSelectedId(id);window.location.hash='rides';
          }}/>},
          {label:'Saved places',icon:'mapPin',content:<PlaceSettings request={(path,body)=>call(auth,path,body)}/>},
        ]}/>
      </section>}
      {section==='safety'&&<section className="dispatch-group" aria-labelledby="dispatch-page-title">
        <SectionTabs id="safety-views" label="Safety and support views" tabs={[
          {label:'Safety and SOS',icon:'shield',content:<Safety request={(path,body)=>call(auth,path,body)}/>},
          {label:'Support and reviews',icon:'support',content:<Support request={(path,body)=>call(auth,path,body)} embedded/>},
          {label:'Privacy requests',icon:'lock',content:<Privacy request={(path,body)=>call(auth,path,body)}/>},
        ]}/>
      </section>}
        </main>
      </div>
    </div>
  </div>;
}

const idleLimit = 30 * 60 * 1000;
const activityKey = 'yamu-dispatch-activity-' + environment;

function App({ auth }: { auth: SupabaseClient }) {
  const [scope,setScope]=useState<StaffScope>('admin');
  const [state,setState]=useState<'checking'|'signed-in'|'signed-out'>('checking');
  const [recoveryError,setRecoveryError]=useState('');
  const signOut=useCallback(()=>{
    sessionStorage.removeItem(activityKey);
    setState('checking');
    void auth.auth.signOut({scope:'local'}).finally(()=>setState('signed-out'));
  },[auth]);
  const recover=useCallback(async()=>{
    setRecoveryError('');
    const last=Number(sessionStorage.getItem(activityKey));
    if(!last||Date.now()-last>=idleLimit||last>Date.now()){signOut();return;}
    try{
      const {data,error}=await auth.auth.getSession();
      if(error||!data.session){signOut();return;}
      const assurance=await auth.auth.mfa.getAuthenticatorAssuranceLevel();
      if(assurance.error||assurance.data.currentLevel!=='aal2'){signOut();return;}
      const user=await call<{role:string;scope:StaffScope}>(auth,'me');
      if(user.role!=='dispatcher'){signOut();return;}
      if(Date.now()-Number(sessionStorage.getItem(activityKey))>=idleLimit){signOut();return;}
      setScope(user.scope);setState('signed-in');
    }catch(error){
      if(error instanceof DispatchAccessError){signOut();return;}
      setRecoveryError('Could not restore dispatch access. Retry when the connection is available.');
    }
  },[auth,signOut]);
  useEffect(()=>{void recover();},[recover]);
  useEffect(()=>{
    const {data:{subscription}}=auth.auth.onAuthStateChange(event=>{
      if(event==='SIGNED_OUT'){sessionStorage.removeItem(activityKey);setState('signed-out');}
    });
    return()=>subscription.unsubscribe();
  },[auth]);
  useEffect(()=>{
    if(state!=='signed-in')return;
    let timer:ReturnType<typeof setTimeout>;
    const check=()=>{
      clearTimeout(timer);
      const remaining=idleLimit-(Date.now()-Number(sessionStorage.getItem(activityKey)));
      if(remaining<=0){signOut();return;}
      timer=setTimeout(check,remaining);
    };
    const activity=(event:Event)=>{
      if(!event.isTrusted)return;
      const elapsed=Date.now()-Number(sessionStorage.getItem(activityKey));
      if(elapsed>=idleLimit){signOut();return;}
      sessionStorage.setItem(activityKey,String(Date.now()));check();
    };
    const denied=()=>signOut();
    window.addEventListener('yamu-dispatch-denied',denied);
    for(const event of ['pointerdown','keydown','wheel','touchstart'])window.addEventListener(event,activity,{passive:true});
    document.addEventListener('visibilitychange',check);
    check();
    return()=>{
      clearTimeout(timer);
      window.removeEventListener('yamu-dispatch-denied',denied);
      for(const event of ['pointerdown','keydown','wheel','touchstart'])window.removeEventListener(event,activity);
      document.removeEventListener('visibilitychange',check);
    };
  },[state,signOut]);
  if(state==='checking')return <main className="main"><Brand/><p>{recoveryError||'Restoring dispatch session…'}</p>{recoveryError&&<><button onClick={()=>void recover()}>Retry</button><button onClick={signOut}>Sign out</button></>}</main>;
  return state==='signed-in'?<Dispatch auth={auth} onSignOut={signOut} scope={scope}/>:<SignIn auth={auth} onReady={role=>{setScope(role);sessionStorage.setItem(activityKey,String(Date.now()));setState('signed-in');}}/>;
}

const root = createRoot(document.getElementById('root')!);
if (apiUrl && supabaseUrl && supabaseKey) {
  const auth = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: true, storage: window.sessionStorage, detectSessionInUrl: false } });
  root.render(<App auth={auth} />);
} else {
  root.render(<><header><Brand /></header><main className="main"><h1>Dispatch setup</h1><p>Connect this console to its API and Supabase project to sign in.</p></main></>);
}
