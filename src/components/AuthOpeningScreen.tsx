import React,{useEffect,useState} from 'react';

export type OpeningPhase='startup'|'sign-in'|'workspace';
export const OPENING_HINT_MS=7_000;
export const OPENING_STOP_MS=45_000;

export function openingCopy(phase:OpeningPhase,elapsed:number){
  if(elapsed>=OPENING_STOP_MS)return {busy:false,title:phase==='sign-in'?'Sign-in is still waiting':'Connection is taking longer than expected',detail:phase==='sign-in'?'Complete the Google window if it is open, or return to sign-in and try again.':'Retry the connection. Your account and encrypted data are safe.'};
  return {busy:true,title:phase==='sign-in'?'Confirming your sign-in':phase==='workspace'?'Restoring your secure workspace':'Checking your session',detail:phase==='sign-in'?'Complete the account selection if a Google window is open.':elapsed>=OPENING_HINT_MS?'Your connection is taking longer than usual. You can retry safely.':'Your sign-in will be available once the connection is checked.'};
}

/** A small, stationary status inside the sign-in page. No full-screen overlay,
 * animation or indefinite loading icon. Reload never deletes local data. */
export function AuthConnectionStatus({phase,onRetry}:{phase:OpeningPhase;onRetry:()=>void}){
  const [elapsed,setElapsed]=useState(0);
  useEffect(()=>{const hint=window.setTimeout(()=>setElapsed(OPENING_HINT_MS),OPENING_HINT_MS),stop=window.setTimeout(()=>setElapsed(OPENING_STOP_MS),OPENING_STOP_MS);return()=>{clearTimeout(hint);clearTimeout(stop);};},[]);
  const copy=openingCopy(phase,elapsed);
  return <section data-auth-connection-status={phase} className="w-full max-w-lg rounded-xl border border-[var(--ps-line)] bg-[var(--ps-raised)] p-4 flex flex-col gap-3">
    <div role="status" aria-live="polite" className="text-sm">
      <p className="font-semibold text-[var(--ps-text)]">{copy.title}</p>
      <p className="mt-1 text-[var(--ps-muted)] leading-relaxed">{copy.detail}</p>
    </div>
    <button type="button" onClick={onRetry} className="self-start min-h-10 px-3 rounded-lg border border-[var(--ps-line)] text-sm font-semibold text-[var(--ps-accent)] hover:bg-[var(--ps-control)]">
      {phase==='sign-in'?'Return to sign-in':'Retry connection'}
    </button>
  </section>;
}
