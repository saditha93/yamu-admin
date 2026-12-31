// One read at a time. A burst during a read needs exactly one trailing refresh.
export function recoveryLoop(read: (signal:AbortSignal)=>Promise<boolean | void>, visible:()=>boolean) {
  let timer:ReturnType<typeof setTimeout>|undefined;
  let current:AbortController|undefined;
  let queued=false, connected=false, stopped=false, failures=0;
  function pause(){
    clearTimeout(timer);
    queued=false;
    current?.abort();
  }
  async function refresh(){
    if(stopped || !visible()) return;
    if(current){ queued=true; return; }
    clearTimeout(timer);
    const controller=new AbortController();
    current=controller;
    let ok=false;
    try { ok=(await read(controller.signal))!==false; }
    catch { /* The caller owns the connection warning. */ }
    finally {
      current=undefined;
      if(!controller.signal.aborted) failures=ok?0:Math.min(5,failures+1);
      if(!stopped && visible()){
        const delay=queued?0:failures?Math.min(30000,2000*2**(failures-1)):connected?15000:5000;
        queued=false;
        timer=setTimeout(refresh,delay);
      }
    }
  }
  function connection(up:boolean){
    if(stopped || connected===up)return;
    connected=up;
    void refresh();
  }
  return {refresh,connection,pause,stop(){stopped=true;pause();}};
}
