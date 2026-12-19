import React,{useEffect,useState} from 'react';
import {Laptop,LogOut,RefreshCw,ShieldCheck} from './PaksapIcons';
import {type OwnedUser,type AccountLogin,listOwnedSessions,revokeOwnedSessions} from '../services/ownedAccountClient';

/** A valid account session can manage logins before local encryption keys are restored. */
export function AccountSessions({user}:{user:OwnedUser}){
  const [sessions,setSessions]=useState<AccountLogin[]>([]);
  const [busy,setBusy]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const reload=async()=>{
    setBusy(true);setError('');
    try{setSessions(await listOwnedSessions(user));setLoaded(true);}
    catch(e){setError(e instanceof Error?e.message:'Could not load account logins.');}
    finally{setBusy(false);}
  };
  useEffect(()=>{void reload();},[user]);
  const revoke=async(session?:AccountLogin)=>{
    if(!window.confirm(session?'Sign out '+session.label+'? Chat data already saved on that device is not remotely erased.':'Sign out all other PAKSAP account logins? This device stays signed in. QR-linked devices are managed separately.'))return;
    setBusy(true);setError('');setNotice('');
    try{const result=await revokeOwnedSessions(user,session?.id);setSessions(result.sessions);setNotice(result.revoked+' other login'+(result.revoked===1?'':'s')+' signed out.');}
    catch(e){setError(e instanceof Error?e.message:'Could not sign out the device.');}
    finally{setBusy(false);}
  };
  return <section id="account-logins" aria-label="Account logins" className="bg-[#111B21] border border-[#2A3942] rounded-xl p-4 sm:p-6 space-y-3 min-w-0">
    <div className="flex flex-wrap justify-between gap-2 items-center"><h2 className="font-semibold text-[#E9EDEF] flex items-center gap-2"><ShieldCheck size={18} className="text-[#00A884]"/> Signed-in devices {loaded&&<span className="text-xs rounded-full px-2 py-1 border border-[#34505b]">{sessions.length}</span>}</h2><button type="button" aria-label="Refresh account logins" disabled={busy} onClick={()=>void reload()} className="p-2 rounded-lg border border-[#34505b] disabled:opacity-50"><RefreshCw size={17}/></button></div>
    <p className="text-xs text-[#AEBAC1]">Manage browsers and devices signed in using your PAKSAP account. There is no fixed device limit, including 10–20 or more active logins. Use the original encryption keys from an encrypted recovery backup or linked device to keep access to your data. Published reels are tied to your account. Active logins remain signed in independently until you sign them out or they expire after up to 30 days without renewal. Signing out a device does not delete its locally stored chats. QR-linked devices are managed separately.</p>
    {loaded&&sessions.length>0?<ul className="space-y-2">{sessions.map(s=><li key={s.id} className="flex flex-wrap items-center gap-2 p-3 rounded-lg border border-[#2A3942] bg-[#0B141A]"><Laptop size={19} className="shrink-0 text-[#59e1c4]"/><div className="flex-1 min-w-[8rem]"><p className="text-sm text-[#E9EDEF] font-medium break-words">{s.label}{s.current&&<span className="ml-2 text-xs text-[#59e1c4]">This login</span>}</p><p className="text-xs text-[#8696A0]">Signed in {new Date(s.createdAt).toLocaleString()}</p></div>{!s.current&&<button disabled={busy} onClick={()=>void revoke(s)} aria-label={'Sign out '+s.label} className="px-3 py-2 text-sm font-medium rounded border border-[#EA4335]/60 text-[#ff8181] flex gap-1.5 items-center disabled:opacity-50"><LogOut size={15}/> Sign out</button>}</li>)}</ul>:<p className="text-sm text-[#AEBAC1]">{busy?'Loading logins…':loaded?'No active logins found.':'Refresh to view your logins.'}</p>}
    <button disabled={busy||!sessions.some(s=>!s.current)} onClick={()=>void revoke()} className="w-full sm:w-auto px-4 py-2 rounded-lg border border-[#EA4335]/60 text-[#ff8181] font-semibold text-sm disabled:opacity-40">Sign out all other logins</button>
    {notice&&<p role="status" className="text-sm text-[#59e1c4]">{notice}</p>}{error&&<p role="alert" className="text-sm text-[#ff8181]">{error}</p>}
  </section>;
}
