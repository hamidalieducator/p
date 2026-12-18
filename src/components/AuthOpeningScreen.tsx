import React,{useEffect,useState} from 'react';
import {ArrowLeft,RefreshCw} from './PaksapIcons';
export type OpeningPhase='startup'|'sign-in'|'workspace';
export const OPENING_HINT_MS=7_000;
export const OPENING_STOP_MS=45_000;
export function openingCopy(phase:OpeningPhase,elapsed:number){
  if(elapsed>=OPENING_STOP_MS)return {busy:false,title:phase==='sign-in'?'Sign-in is still waiting':'PAKSAP is taking longer than expected',detail:phase==='sign-in'?'Complete the Google window if it is open, or return to sign-in and try again.':'Retry the connection. Your account and encrypted data are safe.'};
  return {busy:true,title:phase==='sign-in'?'Signing in…':phase==='workspace'?'Opening your chats…':'Opening PAKSAP…',detail:elapsed>=OPENING_HINT_MS?(phase==='sign-in'?'If you chose Google, finish sign-in in the account window.':'Checking your connection and saved account. You can retry safely.'):' '};
}
/** This screen never holds the user hostage to a pending browser or network task.
 * Reload cancels the current UI attempt without deleting cookies, local keys or chats. */
export function AuthOpeningScreen({phase,onRetry}:{phase:OpeningPhase;onRetry:()=>void}){
  const [elapsed,setElapsed]=useState(0);
  useEffect(()=>{const hint=window.setTimeout(()=>setElapsed(OPENING_HINT_MS),OPENING_HINT_MS),stop=window.setTimeout(()=>setElapsed(OPENING_STOP_MS),OPENING_STOP_MS);return()=>{clearTimeout(hint);clearTimeout(stop);};},[]);
  const copy=openingCopy(phase,elapsed);
  return <main className="min-h-screen min-h-[100dvh] flex items-center justify-center px-6 py-10 bg-[var(--ps-canvas)] text-[var(--ps-text)]">
    <section className="w-full max-w-sm text-center flex flex-col items-center gap-5">
      <div className="w-16 h-16 rounded-full flex items-center justify-center border border-[var(--ps-line)] text-[var(--ps-accent)]" aria-hidden="true">
        {copy.busy?<div className="w-14 h-14 rounded-full border-[3px] border-[var(--ps-line)] border-t-[var(--ps-accent)] animate-spin motion-reduce:animate-none"/>:<RefreshCw size={27}/>}
      </div>
      <div role="status" aria-live="polite" aria-label="Opening PAKSAP"><h1 className="text-lg font-semibold">{copy.title}</h1>
        <p className="text-sm mt-2 min-h-10 text-[var(--ps-muted)] leading-relaxed">{copy.detail}</p>
      </div>
      <button type="button" onClick={onRetry} className="inline-flex items-center justify-center gap-2 min-h-11 px-5 rounded-xl border border-[var(--ps-line)] bg-[var(--ps-control)] text-[var(--ps-text)] hover:bg-[var(--ps-raised)] font-medium text-sm">
        {phase==='sign-in'?<ArrowLeft size={17}/>:<RefreshCw size={17}/>} {phase==='sign-in'?'Return to sign-in':'Retry connection'}
      </button>
    </section>
  </main>;
}
