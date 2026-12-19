import {useCallback,useEffect,useRef,useState} from 'react';
import type {ContactEntry,PresenceState} from '../types/paksap';
import {isPendingContact,evaluateMessageSafety} from '../services/messageSafety';
import {readLocalMessages,saveLocalMessage} from '../services/localEncryptedHistory';
import {prepareProfilePicture} from '../services/profileMedia';
import {freshFix,getCurrentFix,validStatus,newerStatus,REQUEST_TTL,type GeoFix,type SocialPacket,type StatusUpdate} from '../services/socialProtocol';

type Options={owner:string;contacts:ContactEntry[];blocked:Set<string>;presence:Record<string,PresenceState>;send:(peer:string,packet:SocialPacket,guard?:()=>boolean)=>Promise<boolean>;subscribe:(listener:(owner:string,peer:string,packet:SocialPacket)=>void)=>()=>void};
type Cache={enabled:boolean;statuses:Record<string,StatusUpdate>};
type Share={until:number;requestId?:string};
type Pending={id:string;at:number;direction:'incoming'|'outgoing'};
type Remote={profile?:GeoFix;chat?:GeoFix;profileAt?:number;chatAt?:number};
const EMPTY:Cache={enabled:false,statuses:{}};
const vault=(owner:string)=>'owned-vault:social:'+owner;
const confirmed=(c:ContactEntry,b:Set<string>)=>!c.isEchoBot&&!isPendingContact(c)&&!c.outboundUnconfirmed&&!b.has(c.contactUid)&&!!c.ecdhKeyPub;
export function useSocialFeatures(options:Options){
  const {owner}=options;
  const opts=useRef(options);opts.current=options;
  const ownerRef=useRef(owner);ownerRef.current=owner;
  const [cache,setCache]=useState<Cache>(EMPTY);const cacheRef=useRef<Cache>(EMPTY);
  const [readyOwner,setReadyOwner]=useState('');const readyRef=useRef('');
  const [fix,setFix]=useState<GeoFix>();const fixRef=useRef<GeoFix|undefined>(undefined);
  const [remote,setRemote]=useState<Record<string,Remote>>({});
  const [shares,setShares]=useState<Record<string,Share>>({});const sharesRef=useRef<Record<string,Share>>({});
  const [requests,setRequests]=useState<Record<string,Pending>>({});const requestsRef=useRef<Record<string,Pending>>({});
  const [notice,setNotice]=useState('');const [now,setNow]=useState(Date.now());
  const writeTail=useRef<Promise<unknown>>(Promise.resolve());
  const lastSent=useRef<Record<string,number>>({});
  const isReady=readyOwner===owner&&!!owner;
  const eligible=(peer:string)=>!!ownerRef.current&&opts.current.contacts.some(c=>c.contactUid===peer&&confirmed(c,opts.current.blocked));
  const eligiblePeers=()=>opts.current.contacts.filter(c=>confirmed(c,opts.current.blocked)).map(c=>c.contactUid);
  const updateCache=(next:Cache,scope=ownerRef.current)=>{
    if(!scope||readyRef.current!==scope||ownerRef.current!==scope)return Promise.reject(Error('The account changed. Try again.'));
    cacheRef.current=next;setCache(next);
    const id=vault(scope);
    const pending=writeTail.current.catch(()=>{}).then(()=>saveLocalMessage({id,conversationId:id,ownerId:scope,createdAt:0,payload:next}));
    writeTail.current=pending;return pending;
  };
  const updateShares=(next:Record<string,Share>)=>{sharesRef.current=next;setShares(next);};
  const updateRequests=(next:Record<string,Pending>)=>{requestsRef.current=next;setRequests(next);};
  const send=(peer:string,p:SocialPacket,guard?:()=>boolean)=>eligible(peer)?opts.current.send(peer,p,guard):Promise.resolve(false);
  const startFix=async()=>{
    const scope=ownerRef.current,position=await getCurrentFix();
    if(!scope||scope!==ownerRef.current)throw Error('The account or lock state changed.');
    fixRef.current=position;setFix(position);return position;
  };
  const sendFix=(peer:string,scope:'profile'|'chat',position:GeoFix)=>{
    const account=ownerRef.current;
    const guard=()=>document.visibilityState==='visible'&&account===ownerRef.current&&readyRef.current===account&&eligible(peer)&&(scope==='profile'?cacheRef.current.enabled:!!sharesRef.current[peer]&&sharesRef.current[peer].until>Date.now());
    if(!guard())return;
    const key=peer+':'+scope,now=Date.now();if(now-(lastSent.current[key]||0)<16000)return;
    lastSent.current[key]=now;void send(peer,{kind:'location',scope,fix:position},guard);
  };
  const publishFix=(position:GeoFix)=>{
    if(!freshFix(position)||readyRef.current!==ownerRef.current)return;
    // Presence privacy does not grant location access. Only explicitly
    // confirmed contacts get packets, and the relay never retains them.
    if(cacheRef.current.enabled)for(const peer of eligiblePeers())if((opts.current.presence[peer]?.online||opts.current.presence[peer]?.hidden))sendFix(peer,'profile',position);
    for(const [peer,share] of Object.entries(sharesRef.current))if(share.until>Date.now())sendFix(peer,'chat',position);
  };
  useEffect(()=>{
    const scope=owner;readyRef.current='';cacheRef.current=EMPTY;setCache(EMPTY);setReadyOwner('');setRemote({});fixRef.current=undefined;setFix(undefined);updateShares({});updateRequests({});setNotice('');lastSent.current={};
    if(!scope)return;
    let cancelled=false;const id=vault(scope);
    void writeTail.current.catch(()=>{}).then(()=>readLocalMessages<Cache>(id,scope)).then(rows=>{
      if(cancelled||ownerRef.current!==scope)return;
      const saved=rows[0]?.payload, next:Cache={enabled:saved?.enabled===true,statuses:{}};
      for(const [peer,status] of Object.entries(saved?.statuses||{}))if(validStatus(status))next.statuses[peer]=status;
      cacheRef.current=next;readyRef.current=scope;setCache(next);setReadyOwner(scope);
    }).catch(()=>{if(!cancelled)setNotice('Device storage is unavailable. Updates and live-sharing preferences cannot be loaded.');});
    return()=>{cancelled=true;};
  },[owner]);

  const setProfileSharing=async(enabled:boolean)=>{
    if(!isReady)throw Error('Wait for your private settings to load.');
    if(enabled){
      const account=ownerRef.current,position=await startFix();
      if(account!==ownerRef.current)return;
      await updateCache({...cacheRef.current,enabled:true});
      for(const peer of eligiblePeers())if((opts.current.presence[peer]?.online||opts.current.presence[peer]?.hidden)){delete lastSent.current[peer+':profile'];sendFix(peer,'profile',position);}
      setNotice('Live profile location is on. Confirmed contacts can see fresh coordinates while this device is active.');
    }else{
      const peers=eligiblePeers(),at=Date.now();
      // Revoke in memory before any asynchronous storage or encryption.
      const saved=updateCache({...cacheRef.current,enabled:false});
      for(const peer of peers)void send(peer,{kind:'location_stop',scope:'profile',at});
      await saved;setNotice('Live profile location is off.');
    }
  };
  const startChatSharing=async(peer:string)=>{
    if(!eligible(peer)||!isReady)throw Error('Connect and confirm this contact before sharing location.');
    const account=ownerRef.current,position=await startFix();
    if(account!==ownerRef.current||!eligible(peer))return;
    updateShares({...sharesRef.current,[peer]:{until:Date.now()+60*60_000}});
    delete lastSent.current[peer+':chat'];sendFix(peer,'chat',position);
    setNotice('Sharing live location with this contact for one hour while Paksap is active.');
  };
  const stopChatSharing=(peer:string)=>{
    const next={...sharesRef.current};delete next[peer];updateShares(next);void send(peer,{kind:'location_stop',scope:'chat',at:Date.now()});
  };
  const requestMutual=async(peer:string)=>{
    if(!eligible(peer)||!isReady)throw Error('Connect and confirm this contact first.');
    if(!(opts.current.presence[peer]?.online||opts.current.presence[peer]?.hidden))throw Error('This contact is not showing as online. Try when both devices are online.');
    // Verify geolocation permission now, but do not transmit a coordinate until
    // the recipient explicitly accepts and the matching request is still valid.
    const account=ownerRef.current;await startFix();
    if(account!==ownerRef.current||!eligible(peer))return;
    const id=crypto.randomUUID(),at=Date.now();updateRequests({...requestsRef.current,[peer]:{id,at,direction:'outgoing'}});
    if(!await send(peer,{kind:'location_request',id,at})){const next={...requestsRef.current};delete next[peer];updateRequests(next);throw Error('Request could not be sent. Try again when your contact is online.');}
    setNotice('Mutual location request sent. Your location is not shared until they accept.');
  };
  const replyMutual=async(peer:string,accept:boolean)=>{
    const request=requestsRef.current[peer];if(!request||request.direction!=='incoming'||Date.now()-request.at>REQUEST_TTL||!eligible(peer))throw Error('This request is no longer available.');
    if(accept)await startFix();
    if(requestsRef.current[peer]?.id!==request.id||!eligible(peer))return;
    const ok=await send(peer,{kind:accept?'location_accept':'location_decline',id:request.id,at:Date.now()});
    if(!ok)throw Error('Could not send your response. Try again.');
    const next={...requestsRef.current};delete next[peer];updateRequests(next);
    if(accept){updateShares({...sharesRef.current,[peer]:{until:Date.now()+60*60_000,requestId:request.id}});const f=freshFix(fixRef.current);if(f){delete lastSent.current[peer+':chat'];sendFix(peer,'chat',f);}}
  };
  const cancelMutual=(peer:string)=>{const next={...requestsRef.current};delete next[peer];updateRequests(next);};
  const publishStatus=async(text:string,file?:File)=>{
    if(!isReady)throw Error('Device storage is loading.');
    const clean=text.trim().slice(0,1000);
    if(evaluateMessageSafety(clean)!=='allow'&&clean)throw Error('Your update could not pass the local safety check.');
    const account=ownerRef.current,photo=file?await prepareProfilePicture(file,'coverUrl'):'';
    if(!clean&&!photo)throw Error('Add a message or photo first.');
    if(account!==ownerRef.current)return;
    const stamp=Date.now(),revision=Math.max(stamp,(cacheRef.current.statuses[account]?.revision||0)+1);
    const status:StatusUpdate={text:clean,photo,createdAt:stamp,revision};
    await updateCache({...cacheRef.current,statuses:{...cacheRef.current.statuses,[account]:status}},account);
    for(const peer of eligiblePeers())if((opts.current.presence[peer]?.online||opts.current.presence[peer]?.hidden))void send(peer,{kind:'status',status});
    setNotice('Update saved on this device. Online contacts can receive it securely.');
  };
  const clearStatus=async()=>{
    if(!isReady)return;const account=ownerRef.current,stamp=Date.now();
    const status:StatusUpdate={text:'',photo:'',createdAt:stamp,revision:Math.max(stamp,(cacheRef.current.statuses[account]?.revision||0)+1)};
    await updateCache({...cacheRef.current,statuses:{...cacheRef.current.statuses,[account]:status}},account);
    for(const peer of eligiblePeers())if((opts.current.presence[peer]?.online||opts.current.presence[peer]?.hidden))void send(peer,{kind:'status',status});
    setNotice('Update removed. Contacts will receive the removal when connected.');
  };
  const onPacketRef=useRef<(account:string,peer:string,p:SocialPacket)=>void>(()=>{});
  onPacketRef.current=(account,peer,p)=>{
    if(account!==ownerRef.current||readyRef.current!==account||!eligible(peer))return;
    if(p.kind==='location'||p.kind==='location_stop'){
      setRemote(old=>{const entry=old[peer]||{},key=p.scope==='profile'?'profileAt':'chatAt',at=p.kind==='location'?p.fix.at:p.at;
        if(at<=(entry[key]||0))return old;
        return {...old,[peer]:{...entry,[key]:at,[p.scope]:p.kind==='location'?p.fix:undefined}};
      });return;
    }
    if(p.kind==='status'){
      if(p.status.text&&evaluateMessageSafety(p.status.text)!=='allow'||!newerStatus(cacheRef.current.statuses[peer],p.status))return;
      void updateCache({...cacheRef.current,statuses:{...cacheRef.current.statuses,[peer]:p.status}},account).catch(()=>setNotice('Could not save a received update on this device.'));return;
    }
    if(p.kind==='status_sync'){
      const status=cacheRef.current.statuses[account];if(status)void send(peer,{kind:'status',status});
      const f=freshFix(fixRef.current);if(f&&cacheRef.current.enabled)sendFix(peer,'profile',f);
      return;
    }
    if(p.kind==='location_request'){
      const previous=requestsRef.current[peer];if(previous&&previous.at>=p.at)return;
      updateRequests({...requestsRef.current,[peer]:{id:p.id,at:p.at,direction:'incoming'}});return;
    }
    const request=requestsRef.current[peer];if(!request||request.direction!=='outgoing'||request.id!==p.id||Date.now()-request.at>REQUEST_TTL)return;
    cancelMutual(peer);
    if(p.kind==='location_accept'){
      updateShares({...sharesRef.current,[peer]:{until:Date.now()+60*60_000,requestId:p.id}});
      const f=freshFix(fixRef.current);if(f){delete lastSent.current[peer+':chat'];sendFix(peer,'chat',f);}
      setNotice('Mutual location sharing is connected.');
    }else setNotice('Your contact declined the location request.');
  };
  useEffect(()=>options.subscribe((account,peer,p)=>onPacketRef.current(account,peer,p)),[options.subscribe]);

  const watching=isReady&&(cache.enabled||Object.keys(shares).length>0);
  useEffect(()=>{
    if(!watching||!owner)return;let cancelled=false,busy=false;
    const sample=async()=>{
      if(cancelled||busy||document.visibilityState!=='visible'||ownerRef.current!==owner)return;
      busy=true;try{
        const f=await getCurrentFix();if(cancelled||ownerRef.current!==owner||document.visibilityState!=='visible')return;
        fixRef.current=f;setFix(f);publishFix(f);
      }catch(error){if(!cancelled){fixRef.current=undefined;setFix(undefined);setNotice(error instanceof Error?error.message:'Unable to refresh location.');}}finally{busy=false;}
    };
    void sample();const timer=window.setInterval(()=>void sample(),24000);const visible=()=>{if(document.visibilityState==='visible')void sample();};
    document.addEventListener('visibilitychange',visible);
    return()=>{cancelled=true;clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[watching,owner]);
  useEffect(()=>{
    if(!isReady)return;
    const tick=()=>{
      const t=Date.now();setNow(t);
      for(const [peer,share] of Object.entries(sharesRef.current))if(share.until<=t||!eligible(peer))stopChatSharing(peer);
      const active=Object.fromEntries(Object.entries(requestsRef.current).filter(([peer,r])=>t-r.at<=REQUEST_TTL&&eligible(peer)));
      if(Object.keys(active).length!==Object.keys(requestsRef.current).length)updateRequests(active);
    };
    const timer=window.setInterval(tick,5000);tick();return()=>clearInterval(timer);
  },[isReady,owner]);
  const sync=()=>{
    const account=ownerRef.current;if(!account||readyRef.current!==account)return;
    for(const peer of eligiblePeers())if((opts.current.presence[peer]?.online||opts.current.presence[peer]?.hidden))void send(peer,{kind:'status_sync',at:Date.now()});
  };
  const onlineKey=options.contacts.filter(c=>confirmed(c,options.blocked)&&(options.presence[c.contactUid]?.online||options.presence[c.contactUid]?.hidden)).map(c=>c.contactUid).sort().join('|');
  useEffect(()=>{if(!isReady)return;sync();const timer=window.setInterval(sync,90000);return()=>clearInterval(timer);},[isReady,onlineKey,owner]);
  return {ready:isReady,enabled:isReady&&cache.enabled,fix:isReady?freshFix(fix,now):undefined,notice,setNotice,now,shares:isReady?shares:{},requests:isReady?requests:{},setProfileSharing,startChatSharing,stopChatSharing,requestMutual,replyMutual,cancelMutual,publishStatus,clearStatus,sync,ownStatus:isReady?cache.statuses[owner]:undefined,
    statuses:isReady?Object.entries(cache.statuses).filter(([peer,s])=>peer!==owner&&eligible(peer)&&(s.text||s.photo)):[],
    remoteLocation:(peer:string,scope:'profile'|'chat')=>isReady&&eligible(peer)?freshFix(remote[peer]?.[scope],now):undefined,
    canShare:(peer:string)=>isReady&&eligible(peer)};
}
export type SocialFeatures=ReturnType<typeof useSocialFeatures>;
