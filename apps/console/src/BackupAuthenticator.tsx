import {useState,type FormEvent} from 'react';
import type {SupabaseClient} from '@supabase/supabase-js';

export function BackupAuthenticator({auth}:{auth:SupabaseClient}){
  const [factor,setFactor]=useState<{id:string;qr:string}>();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [failed,setFailed]=useState(false);
  async function start(){
    setBusy(true);setMessage('');setFailed(false);
    try{
      const assurance=await auth.auth.mfa.getAuthenticatorAssuranceLevel();
      if(assurance.error||assurance.data.currentLevel!=='aal2')throw Error();
      const result=await auth.auth.mfa.enroll({factorType:'totp',friendlyName:'Yamu backup '+new Date().toISOString(),issuer:'Yamu Dispatch'});
      if(result.error)throw result.error;
      setFactor({id:result.data.id,qr:result.data.totp.qr_code});
    }catch{setFailed(true);setMessage('Could not start backup authenticator setup.');}
    finally{setBusy(false);}
  }
  async function verify(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!factor||busy)return;
    const code=String(new FormData(event.currentTarget).get('backupCode'));
    setBusy(true);setMessage('');setFailed(false);
    try{
      const result=await auth.auth.mfa.challengeAndVerify({factorId:factor.id,code});
      if(result.error)throw result.error;
      setFactor(undefined);setMessage('Backup authenticator verified.');
    }catch{setFailed(true);setMessage('Code could not be verified. Try the latest code.');}
    finally{setBusy(false);}
  }
  async function cancel(){
    if(!factor||busy)return;
    setBusy(true);setMessage('');setFailed(false);
    try{
      const result=await auth.auth.mfa.unenroll({factorId:factor.id});
      if(result.error)throw result.error;
      setFactor(undefined);
    }catch{setFailed(true);setMessage('Could not cancel setup. Try again.');}
    finally{setBusy(false);}
  }
  return <section className="surface matching">
    <h2>Backup authenticator</h2>
    <p>Set up a second device so you can still verify your sign-in if your primary device is unavailable.</p>
    {factor?<form className="access-form" onSubmit={verify}>
      <p>Scan this QR code with the authenticator on your backup device.</p>
      <div className="enrollment"><img src={factor.qr} alt="Backup authenticator setup QR code"/></div>
      <label>Six-digit code<input name="backupCode" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required/></label>
      <button className="primary" disabled={busy}>Verify backup authenticator</button>
      <button className="secondary" type="button" disabled={busy} onClick={()=>void cancel()}>Cancel setup</button>
    </form>:<button className="secondary" disabled={busy} onClick={()=>void start()}>Set up backup authenticator</button>}
    {message&&<p role={failed?'alert':'status'} className={failed?'error':undefined}>{message}</p>}
  </section>;
}
