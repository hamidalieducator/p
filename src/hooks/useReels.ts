import {useCallback,useEffect,useRef,useState} from 'react';
import {type OwnedUser} from '../services/ownedAccountClient';
import {getReelLibrary,setReelPrivacy,findReels,removeReel,publishNewReel,importLegacyReel,prepareReelPlayback,getReelDescriptor} from '../services/ownedReelClient';
import {readLocalMessages} from '../services/localEncryptedHistory';
import {DEFAULT_REEL_PRIVACY,reelVaultId,readReelCatalogue,isStatusCategory,type StatusCategory,type ReelListing,type ReelDescriptor,type ReelPrivacy,type ReelCursor} from '../services/reels';
import {isPendingContact,evaluateMessageSafety} from '../services/messageSafety';
import type {ContactEntry} from '../types/paksap';
type Options={user?:OwnedUser;online:boolean;contacts:ContactEntry[];blocked:Set<string>};
type Frame={url?:string;progress:number;error?:string};
type Job={abort:AbortController;url?:string};
const err=(e:unknown,fallback:string)=>e instanceof Error?e.message:fallback;
export function useReels(options:Options){
  const current=useRef(options);current.current=options;const owner=options.user?.uid||'';
  const [visible,setVisible]=useState(false),[open,setOpen]=useState(false),[startId,setStartId]=useState('');
  const [library,setLibrary]=useState<ReelListing[]>([]),[legacy,setLegacy]=useState<ReelDescriptor[]>([]),[privacy,setPrivacy]=useState(DEFAULT_REEL_PRIVACY),[loaded,setLoaded]=useState('');
  const [query,setQuery]=useState(''),[category,setCategory]=useState<StatusCategory|''>(''),[results,setResults]=useState<ReelListing[]>([]),[cursor,setCursor]=useState<ReelCursor|null>(null);
  const [loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[progress,setProgress]=useState<number>(),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const [frames,setFrames]=useState<Record<string,Frame>>({});
  const tasks=useRef(new Map<string,Job>()),upload=useRef<AbortController|undefined>(undefined),search=useRef<AbortController|undefined>(undefined),libraryLoad=useRef<AbortController|undefined>(undefined),wanted=useRef<string[]>([]);
  const configured=useRef(false);
  const prefsRef=useRef(privacy);prefsRef.current=privacy;const resultsRef=useRef(results);resultsRef.current=results;
  const queryRef=useRef({query,category,cursor,visible});queryRef.current={query,category,cursor,visible};
  const contactList=()=>current.current.contacts.filter(c=>!c.isEchoBot&&!isPendingContact(c)&&!current.current.blocked.has(c.contactUid)&&/^pk_[a-f0-9]{32}$/.test(c.contactUid)).map(c=>c.contactUid);
  const acl=()=>({contacts:contactList(),blocked:[...current.current.blocked].filter(uid=>/^pk_[a-f0-9]{32}$/.test(uid))});
  const aclKey=[contactList().sort().join(','),[...options.blocked].sort().join(',')].join('|');
  const drop=(id:string)=>{const task=tasks.current.get(id);if(task){task.abort.abort();if(task.url)URL.revokeObjectURL(task.url);tasks.current.delete(id);}setFrames(old=>{if(!old[id])return old;const next={...old};delete next[id];return next;});};
  const clear=()=>{for(const task of tasks.current.values()){task.abort.abort();if(task.url)URL.revokeObjectURL(task.url);}tasks.current.clear();wanted.current=[];setFrames({});};
  const close=useCallback(()=>{setOpen(false);clear();},[]);
  const leave=useCallback(()=>{setVisible(false);close();search.current?.abort();},[close]);
  const enter=useCallback(()=>setVisible(true),[]);
  const openViewer=useCallback((id='')=>{setStartId(id);setOpen(true);},[]);
  const refresh=useCallback(async()=>{
    const user=current.current.user;if(!user||!current.current.online)return;
    libraryLoad.current?.abort();const abort=new AbortController();libraryLoad.current=abort;
    try{const value=await getReelLibrary(user,abort.signal);if(!abort.signal.aborted&&current.current.user?.uid===user.uid){setLibrary(value.items);setPrivacy(value.privacy);configured.current=value.configured;setLoaded(user.uid);}}catch(e){if(!abort.signal.aborted)setError(err(e,'Could not open your Reel library.'));}
  },[]);
  useEffect(()=>{
    const scope=owner;let cancelled=false;close();upload.current?.abort();upload.current=undefined;search.current?.abort();libraryLoad.current?.abort();configured.current=false;setLoaded('');setLibrary([]);setLegacy([]);setResults([]);setCursor(null);setPrivacy(DEFAULT_REEL_PRIVACY);setBusy(false);setProgress(undefined);setError('');setNotice('');setQuery('');setCategory('');
    if(scope){void readLocalMessages<unknown>(reelVaultId(scope),scope).then(rows=>{if(!cancelled&&current.current.user?.uid===scope)setLegacy(readReelCatalogue(rows[0]?.payload,scope,{audience:'contacts'},'everyone').items);}).catch(()=>{});}
    return()=>{cancelled=true;clear();upload.current?.abort();search.current?.abort();libraryLoad.current?.abort();};
  },[owner,close]);
  useEffect(()=>{if(owner&&options.online)void refresh();if(!options.online){close();search.current?.abort();}},[owner,options.online,refresh,close]);
  useEffect(()=>{if(!visible||!owner||!options.online)return;void refresh();const timer=window.setInterval(()=>void refresh(),20000);return()=>clearInterval(timer);},[visible,owner,options.online,refresh]);
  // Apply changes to local contacts/blocks after initial workspace load.
  // Merely signing into a different device does not replace the saved ACL.
  const lastACL=useRef({owner:'',key:''});
  useEffect(()=>{
    if(!owner||loaded!==owner){lastACL.current={owner:'',key:aclKey};return;}
    if(lastACL.current.owner!==owner){lastACL.current={owner,key:aclKey};return;}
    if(aclKey===lastACL.current.key||!options.online)return;
    lastACL.current={owner,key:aclKey};const user=current.current.user;
    if(user)void setReelPrivacy(user,acl()).then(p=>{if(current.current.user?.uid===owner)setPrivacy(p);}).catch(e=>{lastACL.current={owner,key:''};if(current.current.user?.uid===owner)setError(err(e,'Reel privacy could not be synchronized.'));});
  },[owner,loaded,aclKey,options.online]);
  const updatePrivacy=async(patch:Partial<ReelPrivacy>)=>{
    const user=current.current.user;if(!user||!current.current.online)throw Error('Connect to save Reel privacy.');
    libraryLoad.current?.abort();const next=await setReelPrivacy(user,{...patch,...acl()});if(current.current.user?.uid!==user.uid)return;
    configured.current=true;setPrivacy(next);setNotice('Reel privacy saved.');if(next.view==='nobody'){close();setResults([]);setCursor(null);}
  };
  const fetchPage=useCallback(async(reset:boolean)=>{
    const user=current.current.user,s=queryRef.current;
    if(!user||!current.current.online||!s.visible||prefsRef.current.view==='nobody'||!reset&&!s.cursor)return;
    search.current?.abort();const abort=new AbortController();search.current=abort;setLoading(true);setError('');
    try{
      const page=await findReels(user,{query:s.query,category:s.category,cursor:reset?null:s.cursor},abort.signal);
      if(abort.signal.aborted||current.current.user?.uid!==user.uid)return;
      const allowed=page.items.filter(r=>!current.current.blocked.has(r.uid));
      setResults(old=>reset?allowed:[...new Map([...old,...allowed].map(r=>[r.id,r])).values()]);
      setCursor(page.next);
    }catch(e){if(!abort.signal.aborted)setError(err(e,'Search could not be completed.'));}
    finally{if(!abort.signal.aborted)setLoading(false);}
  },[]);
  useEffect(()=>{
    search.current?.abort();setLoading(false);setResults([]);setCursor(null);close();
    if(visible&&owner&&loaded===owner&&options.online&&privacy.view!=='nobody'){
      const timer=window.setTimeout(()=>void fetchPage(true),250);return()=>clearTimeout(timer);
    }
  },[visible,owner,loaded,query,category,privacy.view,options.online,fetchPage,close]);
  const more=useCallback(()=>{if(!search.current?.signal.aborted&&loading)return;void fetchPage(false);},[fetchPage,loading]);
  const reload=useCallback(()=>{void refresh();void fetchPage(true);},[refresh,fetchPage]);
  const runPublish=async(fn:(user:OwnedUser,signal:AbortSignal,progress:(n:number)=>void)=>Promise<ReelListing>)=>{
    const user=current.current.user;if(!user||!current.current.online||upload.current)throw Error('Connect and wait for the previous upload to finish.');
    const abort=new AbortController();const timeout=window.setTimeout(()=>abort.abort(),240000);upload.current=abort;setBusy(true);setProgress(0);setError('');setNotice('');
    try{if(!configured.current){await setReelPrivacy(user,acl());configured.current=true;}const listing=await fn(user,abort.signal,n=>{if(!abort.signal.aborted)setProgress(n);});if(abort.signal.aborted||current.current.user?.uid!==user.uid)return;setLibrary(old=>[listing,...old.filter(r=>r.id!==listing.id)]);setNotice('Reel published. It is available on your other signed-in devices, even when this device goes offline.');}
    finally{clearTimeout(timeout);if(upload.current===abort){upload.current=undefined;setBusy(false);setProgress(undefined);}}
  };
  const publish=async(file:File,c:StatusCategory,caption:string)=>{if(!isStatusCategory(c))throw Error('Choose a category.');if(caption.trim()&&evaluateMessageSafety(caption.trim())!=='allow')throw Error('The caption could not pass the safety check.');await runPublish((u,s,p)=>publishNewReel(u,file,c,caption,s,p));};
  const importLocal=async(item:ReelDescriptor)=>runPublish((u,s,p)=>importLegacyReel(u,item,s,p));
  const remove=async(id:string)=>{
    const user=current.current.user;if(!user||!current.current.online)throw Error('Connect before removing a Reel.');await removeReel(user,id);if(current.current.user?.uid===user.uid){drop(id);setLibrary(old=>old.filter(r=>r.id!==id));setNotice('Reel removed from the library.');}
  };
  const validTask=(id:string,job:Job)=>tasks.current.get(id)===job&&!job.abort.signal.aborted&&wanted.current.includes(id)&&!!current.current.user;
  const want=useCallback((ids:string[])=>{
    wanted.current=ids.slice(0,2);
    for(const id of tasks.current.keys())if(!wanted.current.includes(id))drop(id);
    const user=current.current.user;if(!user||!current.current.online)return;
    for(const id of wanted.current){
      if(tasks.current.has(id))continue;
      const abort=new AbortController(),job:Job={abort};tasks.current.set(id,job);setFrames(old=>({...old,[id]:{progress:0}}));
      const timeout=window.setTimeout(()=>{if(validTask(id,job)&&!job.url){setFrames(old=>({...old,[id]:{progress:0,error:'Video preparation timed out. Try again.'}}));abort.abort();}},120000);
      void prepareReelPlayback(user,id,abort.signal,n=>{if(validTask(id,job))setFrames(old=>({...old,[id]:{progress:n}}));}).then(blob=>{if(validTask(id,job)){job.url=URL.createObjectURL(blob);setFrames(old=>({...old,[id]:{url:job.url,progress:100}}));}}).catch(e=>{if(validTask(id,job))setFrames(old=>({...old,[id]:{progress:0,error:err(e,'Reel could not be played.')}}));}).finally(()=>clearTimeout(timeout));
    }
  },[]);
  const retry=useCallback((id:string)=>{drop(id);want([...wanted.current]);},[want]);
  // Recheck removal and audience changes during an open viewer. A copied
  // temporary blob is revoked when the authenticated server denies access.
  useEffect(()=>{if(!open||!owner||!options.online)return;const timer=window.setInterval(()=>{
    const user=current.current.user;if(!user)return;
    for(const id of wanted.current){const task=tasks.current.get(id);if(!task?.url)continue;void getReelDescriptor(user,id,task.abort.signal).catch(e=>{if(!validTask(id,task)||!(e&&typeof e==='object'&&'status' in e&&[401,403,404].includes(Number(e.status))))return;drop(id);setResults(old=>old.filter(r=>r.id!==id));});}
  },10000);return()=>clearInterval(timer);},[open,owner,options.online]);
  return {owner,visible,enter,leave,open,openViewer,close,startId,library,legacy:legacy.filter(r=>!library.some(x=>x.id===r.attachment.fileId)),privacy,updatePrivacy,query,setQuery,category,setCategory,results:results.filter(r=>!options.blocked.has(r.uid)),loading,hasMore:cursor!==null,more,reload,frames,want,retry,online:options.online,ready:loaded===owner&&!!owner,publish,importLocal,remove,busy,progress,notice,error};
}
export type Reels=ReturnType<typeof useReels>;
