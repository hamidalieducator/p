import {DEFAULT_BROWSE,statusDiscoveryMeta,validStatusBrowse,validStatusDiscoveryMeta,isReelVideo,type StatusBrowseFilter,type StatusDiscoveryMeta} from '../services/statusDiscovery';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {ContactEntry,PresenceState} from '../types/paksap';
import {isPendingContact,evaluateMessageSafety} from '../services/messageSafety';
import {readLocalMessages,saveLocalMessage} from '../services/localEncryptedHistory';
import {prepareProfilePicture} from '../services/profileMedia';
import {downloadEncryptedFile,deleteEncryptedFile,type PaksapFileManifest} from '../services/paksapFileTransfer';
import {hasAttachmentSpace,isStatusSourceManifest,prepareStatusFile,statusFilePrefix,statusLocalManifest} from '../services/statusFiles';
import {freshFix,getCurrentFix,validStatus,newerStatus,REQUEST_TTL,type GeoFix,type SocialPacket,type StatusUpdate,isStatusPacket,DEFAULT_STATUS_POLICY,validStatusPolicy,statusAllowed,type StatusPolicy,type PublicStatusAuthor} from '../services/socialProtocol';

type Options={owner:string;contacts:ContactEntry[];blocked:Set<string>;presence:Record<string,PresenceState>;send:(peer:string,packet:SocialPacket,guard?:()=>boolean)=>Promise<boolean>;subscribe:(listener:(owner:string,peer:string,packet:SocialPacket,name?:string)=>void)=>()=>void;connectionEpoch:number;discovery:{authors:PublicStatusAuthor[];nextOffset:number|null;serial:number};discoverPublic:(offset?:number,filter?:StatusBrowseFilter)=>void;announcePublic:(enabled:boolean,revision:number,meta?:StatusDiscoveryMeta)=>void;registerIncomingStatusFile:(resolve:(owner:string,peer:string,fileId:string)=>PaksapFileManifest|undefined)=>()=>void;transmitStatusFile:(peer:string,manifest:PaksapFileManifest,next:number,guard:()=>boolean)=>Promise<boolean>;downloadFile:(descriptor:string,onProgress?:(percent:number)=>void)=>Promise<{ok:boolean;error?:string}>};
import {DEFAULT_INCOMING_POLICY,NO_INCOMING_POLICY,validIncomingPolicy,incomingStatusAllowed,fixedParentPolicy,validStatusLock,createStatusPinLock,verifyStatusPin,type IncomingStatusPolicy,type StatusPinLock} from '../services/incomingStatusPrivacy';
type Cache={incomingPolicy:IncomingStatusPolicy;incomingLock:StatusPinLock|null;incomingLockBroken:boolean;enabled:boolean;statuses:Record<string,StatusUpdate>;statusPolicy:StatusPolicy;statusNames:Record<string,string>;viewers:string[]};
type Share={until:number;requestId?:string};
type Pending={id:string;at:number;direction:'incoming'|'outgoing'};
type Remote={profile?:GeoFix;chat?:GeoFix;profileAt?:number;chatAt?:number};
const EMPTY:Cache={incomingPolicy:DEFAULT_INCOMING_POLICY,incomingLock:null,incomingLockBroken:false,enabled:false,statuses:{},statusPolicy:DEFAULT_STATUS_POLICY,statusNames:{},viewers:[]};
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
  const [fileProgress,setFileProgress]=useState<Record<string,number>>({});
  const [fileErrors,setFileErrors]=useState<Record<string,string>>({});
  const [prepareProgress,setPrepareProgress]=useState<number|undefined>();
  const preparing=useRef<string|undefined>(undefined);
  const receiving=useRef(new Map<string,{fileId:string;next:number;at:number}>());
  const outbound=useRef(new Set<string>());
  const checking=useRef(false);
  const browseRef=useRef<StatusBrowseFilter>(DEFAULT_BROWSE);
  const reelWindowRef=useRef<Set<string>>(new Set());
  const [reelWindow,setReelWindowState]=useState<Set<string>>(new Set());
  const inReelWindow=(peer:string,status:StatusUpdate)=>status.kind!=='reel'||!!status.attachment&&reelWindowRef.current.has(peer+':'+status.attachment.fileId);
  const cachedManifests=useRef(new Map<string,PaksapFileManifest>());
  const isReady=readyOwner===owner&&!!owner;
  const incomingChange=useRef(false);
  const [incomingSaving,setIncomingSaving]=useState(false);
  const eligible=(peer:string)=>!!ownerRef.current&&opts.current.contacts.some(c=>c.contactUid===peer&&confirmed(c,opts.current.blocked));
  const eligiblePeers=()=>opts.current.contacts.filter(c=>confirmed(c,opts.current.blocked)).map(c=>c.contactUid);
  const validPeer=(peer:string)=>!!ownerRef.current&&peer!==ownerRef.current&&/^pk_[a-f0-9]{32}$/.test(peer)&&!opts.current.blocked.has(peer);
  const isStatusContact=(peer:string)=>opts.current.contacts.some(c=>c.contactUid===peer&&!c.isEchoBot&&!isPendingContact(c)&&!opts.current.blocked.has(peer));
  const mayReceive=(peer:string)=>!incomingChange.current&&validPeer(peer)&&!cacheRef.current.incomingLockBroken&&incomingStatusAllowed(cacheRef.current.incomingPolicy,peer,isStatusContact(peer),opts.current.blocked.has(peer));
  const publicFeedAllowed=()=>!incomingChange.current&&!cacheRef.current.incomingLockBroken&&cacheRef.current.incomingPolicy.mode==='everyone';
  const mayView=(peer:string)=>validPeer(peer)&&statusAllowed(cacheRef.current.statusPolicy,peer,isStatusContact(peer),opts.current.blocked.has(peer));
  const statusPeers=()=>opts.current.contacts.filter(c=>validPeer(c.contactUid)&&!isPendingContact(c)).map(c=>c.contactUid);
  const statusSend=(peer:string,p:SocialPacket,guard?:()=>boolean)=>validPeer(peer)?opts.current.send(peer,p,guard):Promise.resolve(false);
  const announce=()=>{const account=ownerRef.current,status=cacheRef.current.statuses[account];opts.current.announcePublic(cacheRef.current.statusPolicy.audience==='everyone'&&!!status&&(!!status.text||!!status.photo||!!status.attachment),status?.revision||0,status?{area:status.area,kind:status.kind,category:status.category}:undefined);};
  // Never send a full manifest after a privacy change. A signed empty revision
  // removes the previous copy from a reachable viewer's Updates feed.
  const sendStatusTo=async(peer:string)=>{
    const account=ownerRef.current,status=cacheRef.current.statuses[account];if(!status||!validPeer(peer)||readyRef.current!==account)return;
    const allowed=mayView(peer),revision=status.revision;
    if(!allowed&&!cacheRef.current.viewers.includes(peer))return;
    const packet=allowed?status:{revision,createdAt:status.createdAt,text:'',photo:''};
    const guard=()=>account===ownerRef.current&&readyRef.current===account&&cacheRef.current.statuses[account]?.revision===revision&&mayView(peer)===allowed;
    if(await statusSend(peer,{kind:'status',status:packet},guard)&&allowed&&guard()&&!cacheRef.current.viewers.includes(peer)){
      const viewers=[...cacheRef.current.viewers,peer].slice(-2000);
      void updateCache({...cacheRef.current,viewers},account).catch(()=>{});
    }
  };
  const notifyGeneration=useRef(0);
  const syncBusy=useRef<{owner:string;epoch:number}|null>(null);
  const notifyViewers=()=>{
    // Batched to avoid large simultaneous crypto/storage work or socket bursts.
    const peers=[...new Set([...statusPeers(),...cacheRef.current.viewers])];
    const account=ownerRef.current,generation=++notifyGeneration.current;
    void (async()=>{for(let i=0;i<peers.length&&ownerRef.current===account&&notifyGeneration.current===generation;i+=6){await Promise.all(peers.slice(i,i+6).map(sendStatusTo));if(i+6<peers.length)await new Promise(r=>setTimeout(r,700));}})();
  };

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
    fixRef.current=position;setFix(position);setNow(Date.now());return position;
  };
  const sendFix=(peer:string,scope:'profile'|'chat',position:GeoFix,requested=false)=>{
    const account=ownerRef.current;
    const guard=()=>document.visibilityState==='visible'&&account===ownerRef.current&&readyRef.current===account&&eligible(peer)&&(scope==='profile'?cacheRef.current.enabled:!!sharesRef.current[peer]&&sharesRef.current[peer].until>Date.now());
    if(!guard())return;
    const key=peer+':'+scope,now=Date.now();if(now-(lastSent.current[key]||0)<(requested?3000:16000))return;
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
    const scope=owner;browseRef.current=DEFAULT_BROWSE;reelWindowRef.current=new Set();setReelWindowState(reelWindowRef.current);notifyGeneration.current++;syncBusy.current=null;readyRef.current='';cacheRef.current=EMPTY;setCache(EMPTY);setReadyOwner('');setRemote({});fixRef.current=undefined;setFix(undefined);updateShares({});updateRequests({});setNotice('');lastSent.current={};receiving.current.clear();cachedManifests.current.clear();outbound.current=new Set();setFileProgress({});setFileErrors({});setPrepareProgress(undefined);preparing.current=undefined;
    if(!scope)return;
    let cancelled=false;const id=vault(scope);
    void writeTail.current.catch(()=>{}).then(()=>readLocalMessages<Cache>(id,scope)).then(rows=>{
      if(cancelled||ownerRef.current!==scope)return;
      const saved=rows[0]?.payload, next:Cache={incomingPolicy:saved?.incomingPolicy===undefined?DEFAULT_INCOMING_POLICY:validIncomingPolicy(saved.incomingPolicy)?saved.incomingPolicy:NO_INCOMING_POLICY,incomingLock:validStatusLock(saved?.incomingLock)?saved.incomingLock:null,incomingLockBroken:saved?.incomingLockBroken===true||(saved?.incomingLock!=null&&!validStatusLock(saved.incomingLock)),enabled:saved?.enabled===true,statuses:{},statusPolicy:validStatusPolicy(saved?.statusPolicy)?saved.statusPolicy:DEFAULT_STATUS_POLICY,statusNames:saved?.statusNames||{},viewers:Array.isArray(saved?.viewers)?saved.viewers.filter(x=>typeof x==='string').slice(-2000):saved?.statuses?.[scope]?statusPeers().slice(-2000):[]};
      if(next.incomingLockBroken)next.incomingPolicy=NO_INCOMING_POLICY;
      else if(next.incomingLock&&next.incomingPolicy.mode!=='selected'&&next.incomingPolicy.mode!=='nobody')next.incomingPolicy=NO_INCOMING_POLICY;
      for(const [peer,status] of Object.entries(saved?.statuses||{}))if(validStatus(status)&&(!status.attachment||isStatusSourceManifest(status.attachment,peer)))next.statuses[peer]=status;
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
  const removeStatusFile=(account:string,author:string,status:StatusUpdate|undefined)=>{
    if(status?.attachment)void deleteEncryptedFile(statusLocalManifest(status.attachment,account,author)).catch(()=>{});
  };
  const publishStatus=async(text:string,file?:File,meta:StatusDiscoveryMeta={})=>{
    if(!isReady)throw Error('Device storage is loading.');
    const clean=text.trim().slice(0,1000);
    if(evaluateMessageSafety(clean)!=='allow'&&clean)throw Error('Your update could not pass the local safety check.');
    if(!clean&&!file)throw Error('Add a message or attachment first.');
    if(!validStatusDiscoveryMeta(meta))throw Error('Choose a valid area and update type.');
    if(meta.kind==='reel'&&(!file||!isReelVideo(file.type,file.size)))throw Error('Choose an MP4, WebM, Ogg or QuickTime video up to 32 MB for a reel.');
    if(preparing.current)throw Error('A status attachment is already being prepared.');
    const account=ownerRef.current,token=crypto.randomUUID();preparing.current=token;
    const guard=()=>account===ownerRef.current&&account===readyRef.current&&preparing.current===token;
    let attachment:PaksapFileManifest|undefined,photo='';
    const previous=cacheRef.current.statuses[account];
    try{
      if(file){
        setPrepareProgress(0);
        // Save the original, uncompressed file in authenticated chunks. A
        // small optional image thumbnail is only a preview, never its payload.
        attachment=await prepareStatusFile(file,account,guard,setPrepareProgress);
        if(file.size<=20*1024*1024&&/^image\/(jpeg|png|webp|heic|heif|avif)$/i.test(file.type))photo=await prepareProfilePicture(file,'coverUrl').catch(()=>'');
      }
      if(!guard())throw Error('Your account changed while preparing the update.');
      const stamp=Date.now(),revision=Math.max(stamp,(cacheRef.current.statuses[account]?.revision||0)+1);
      const status:StatusUpdate={text:clean,photo,createdAt:stamp,revision,...statusDiscoveryMeta(meta),...(attachment?{attachment}:{})};
      await updateCache({...cacheRef.current,statuses:{...cacheRef.current.statuses,[account]:status}},account);
      removeStatusFile(account,account,previous);
      announce();notifyViewers();
      setNotice(cacheRef.current.statusPolicy.audience==='nobody'?'Update saved privately. No one else can receive it.':'Update saved. Allowed viewers can receive it securely when connected.');
    }catch(error){
      if(attachment)await deleteEncryptedFile(attachment).catch(()=>{});
      if(guard()&&attachment&&cacheRef.current.statuses[account]?.attachment?.fileId===attachment.fileId){const statuses={...cacheRef.current.statuses};if(previous)statuses[account]=previous;else delete statuses[account];cacheRef.current={...cacheRef.current,statuses};setCache(cacheRef.current);}
      throw error;
    }finally{if(guard()){preparing.current=undefined;setPrepareProgress(undefined);}}
  };
  const clearStatus=async()=>{
    if(!isReady)return;const account=ownerRef.current,stamp=Date.now(),previous=cacheRef.current.statuses[account];
    const status:StatusUpdate={text:'',photo:'',createdAt:stamp,revision:Math.max(stamp,(previous?.revision||0)+1)};
    await updateCache({...cacheRef.current,statuses:{...cacheRef.current.statuses,[account]:status}},account);
    removeStatusFile(account,account,previous);
    announce();notifyViewers();
    setNotice('Update removed. Reachable viewers will receive the removal.')
  };
  const setStatusPolicy=async(policy:StatusPolicy)=>{
    const account=ownerRef.current;if(!isReady||!validStatusPolicy(policy))throw Error('Choose a valid updates audience.');
    if(policy.audience==='selected'&&!isStatusContact(policy.selectedUid!))throw Error('Select a saved contact.');
    const old=cacheRef.current.statuses[account],statuses={...cacheRef.current.statuses};
    if(old)statuses[account]={...old,revision:Math.max(Date.now(),old.revision+1)};
    // Update the in-memory policy before any asynchronous encryption/transfer.
    const saved=updateCache({...cacheRef.current,statusPolicy:policy,statuses},account);
    announce();notifyViewers();await saved;
    setNotice('Status privacy saved on this device.');
  };
  const setIncomingPolicy=async(policy:IncomingStatusPolicy,protect:boolean,pin:string)=>{
    const account=ownerRef.current;
    if(!isReady||!validIncomingPolicy(policy)||incomingChange.current)throw Error('Wait for your private settings to load.');
    const previous=cacheRef.current;
    if(previous.incomingLockBroken)throw Error('The parent lock cannot be verified on this device.');
    if(protect&&policy.mode==='everyone')throw Error('Choose saved contacts before enabling the parent lock.');
    incomingChange.current=true;setIncomingSaving(true);
    try{
      let lock=previous.incomingLock;
      if(lock){
        const checked=await verifyStatusPin(pin,lock);
        if(account!==ownerRef.current||readyRef.current!==account)throw Error('The account changed.');
        if(!checked.ok){await updateCache({...cacheRef.current,incomingLock:checked.lock},account);throw Error('Incorrect parent PIN.');}
        lock=checked.lock;
      }else if(protect)lock=await createStatusPinLock(pin);
      if(account!==ownerRef.current||readyRef.current!==account)throw Error('The account changed.');
      const nextPolicy=protect?fixedParentPolicy(policy,opts.current.contacts.filter(c=>isStatusContact(c.contactUid)).map(c=>c.contactUid)):{mode:policy.mode,uids:[...new Set(policy.uids)]};
      const nextLock=protect?lock:null;
      try{await updateCache({...cacheRef.current,incomingPolicy:nextPolicy,incomingLock:nextLock},account);}
      catch(e){if(account===ownerRef.current&&readyRef.current===account){cacheRef.current={...cacheRef.current,incomingPolicy:previous.incomingPolicy,incomingLock:previous.incomingLock};setCache(cacheRef.current);}throw e;}
      if(account!==ownerRef.current||readyRef.current!==account)return;
      receiving.current.clear();cachedManifests.current.clear();lastQuery.current={};
      setNotice('Incoming updates privacy saved on this device.');
    }finally{incomingChange.current=false;setIncomingSaving(false);}
  };
  const resolveIncomingFile=useRef<(account:string,peer:string,fileId:string)=>PaksapFileManifest|undefined>(()=>undefined);
  resolveIncomingFile.current=(account,peer,fileId)=>{
    if(account!==ownerRef.current||account!==readyRef.current||!mayReceive(peer)||receiving.current.get(peer)?.fileId!==fileId)return;
    const status=cacheRef.current.statuses[peer],manifest=status?.attachment;
    if(!status||!inReelWindow(peer,status)||!manifest||manifest.fileId!==fileId||!isStatusSourceManifest(manifest,peer))return;
    const key=account+':'+peer+':'+fileId;
    let local=cachedManifests.current.get(key);
    if(!local){local=statusLocalManifest(manifest,account,peer);cachedManifests.current.set(key,local);}
    return local;
  };
  useEffect(()=>options.registerIncomingStatusFile((account,peer,fileId)=>resolveIncomingFile.current(account,peer,fileId)),[options.registerIncomingStatusFile]);
  const checkStatusFiles=async(forcePeer?:string)=>{
    const account=ownerRef.current;if(!account||readyRef.current!==account||checking.current)return;
    checking.current=true;
    try{
      for(const [peer,status] of Object.entries(cacheRef.current.statuses)){
        if(ownerRef.current!==account||readyRef.current!==account)break;
        const manifest=status.attachment;
        if(peer===account||!manifest||!mayReceive(peer)||!inReelWindow(peer,status))continue;
        const fileId=manifest.fileId,key=peer+':'+fileId;
        const prefix=await statusFilePrefix(manifest,account,peer).catch(()=>0);
        if(ownerRef.current!==account||!mayReceive(peer)||!inReelWindow(peer,status)||cacheRef.current.statuses[peer]?.attachment?.fileId!==fileId)continue;
        setFileProgress(old=>old[key]===prefix?old:{...old,[key]:prefix});
        if(prefix===manifest.chunkCount){receiving.current.delete(peer);setFileErrors(old=>old[key]?{...old,[key]:''}:old);continue;}
        if(!navigator.onLine&&forcePeer!==peer)continue;
        const last=receiving.current.get(peer),stamp=Date.now();
        // Renew only after a stalled transfer, or a user taps Retry. Prefixes
        // are durable across reload and reconnect, not optimistic counters.
        if(last?.fileId===fileId){
          if(prefix>last.next){receiving.current.set(peer,{fileId,next:prefix,at:stamp});continue;}
          if(stamp-last.at<25000&&forcePeer!==peer)continue;
        }
        if(!await hasAttachmentSpace(manifest.size,manifest.chunkCount-prefix)){setFileErrors(old=>({...old,[key]:'Not enough free device storage. Free space and retry.'}));continue;}
        if(ownerRef.current!==account||!mayReceive(peer)||!inReelWindow(peer,status)||cacheRef.current.statuses[peer]?.attachment?.fileId!==fileId)continue;
        receiving.current.set(peer,{fileId,next:prefix,at:stamp});
        const ok=await statusSend(peer,{kind:'status_file_request',fileId,revision:status.revision,next:prefix,at:stamp},()=>account===ownerRef.current&&readyRef.current===account&&mayReceive(peer)&&inReelWindow(peer,status));
        if(ownerRef.current===account)setFileErrors(old=>({...old,[key]:ok?'':'Waiting for the sender to reconnect.'}));
      }
    }finally{checking.current=false;}
  };
  const checkFilesRef=useRef(checkStatusFiles);checkFilesRef.current=checkStatusFiles;
  const pendingAttachments=isReady&&Object.entries(cache.statuses).some(([peer,s])=>peer!==owner&&mayReceive(peer)&&s.attachment&&(s.kind!=='reel'||reelWindow.has(peer+':'+s.attachment.fileId))&&fileProgress[peer+':'+s.attachment.fileId]!==s.attachment.chunkCount);
  useEffect(()=>{if(!pendingAttachments)return;const timer=window.setInterval(()=>void checkFilesRef.current().catch(()=>{}),3000);void checkFilesRef.current().catch(()=>{});return()=>clearInterval(timer);},[pendingAttachments,owner]);
  // Only the current/next reel can request incoming encrypted video chunks.
  const setReelWindow=useCallback((keys:string[])=>{
    const next=new Set(keys.slice(0,2));reelWindowRef.current=next;setReelWindowState(next);
    for(const [peer,value] of receiving.current)if(cacheRef.current.statuses[peer]?.kind==='reel'&&!next.has(peer+':'+value.fileId))receiving.current.delete(peer);
    void checkFilesRef.current().catch(()=>{});
  },[]);
  const loadReel=async(peer:string,status:StatusUpdate)=>{
    const owner=ownerRef.current,manifest=status.attachment;
    const authorized=()=>owner===ownerRef.current&&owner===readyRef.current&&mayReceive(peer)&&inReelWindow(peer,status)&&cacheRef.current.statuses[peer]?.attachment?.fileId===manifest?.fileId;
    if(!manifest||status.kind!=='reel'||!isReelVideo(manifest.mimeType,manifest.size)||!authorized())throw Error('This reel is no longer available.');
    const blob=await downloadEncryptedFile(statusLocalManifest(manifest,owner,peer));
    if(!blob||!authorized())throw Error('This reel is no longer available.');
    return blob;
  };
  const downloadStatusFile=(peer:string,status:StatusUpdate,onProgress?:(percent:number)=>void)=>{
    const account=ownerRef.current,manifest=status.attachment;
    if(!manifest||!account||peer!==account&&!mayReceive(peer)||cacheRef.current.statuses[peer]?.attachment?.fileId!==manifest.fileId)return Promise.resolve({ok:false,error:'This update is no longer available.'});
    const local=statusLocalManifest(manifest,account,peer);
    return opts.current.downloadFile('PAKSAP_FILE_V1:'+JSON.stringify(local),onProgress);
  };
  const onPacketRef=useRef<(account:string,peer:string,p:SocialPacket,name?:string)=>void>(()=>{});
  onPacketRef.current=(account,peer,p,name)=>{
    if(account!==ownerRef.current||readyRef.current!==account||(isStatusPacket(p)?!validPeer(peer):!eligible(peer)))return;
    if(p.kind==='location'||p.kind==='location_stop'){
      setNow(Date.now());
      setRemote(old=>{const entry=old[peer]||{},key=p.scope==='profile'?'profileAt':'chatAt',at=p.kind==='location'?p.fix.at:p.at;
        if(at<=(entry[key]||0))return old;
        return {...old,[peer]:{...entry,[key]:at,[p.scope]:p.kind==='location'?p.fix:undefined}};
      });return;
    }
    if(p.kind==='status'){
      if(!mayReceive(peer))return;
      // An authenticated author's status can arrive without creating a chat.
      // Bound the number of unfamiliar authors kept locally.
      if(!cacheRef.current.statuses[peer]&&!isStatusContact(peer)&&Object.keys(cacheRef.current.statuses).length>=600)return;
      if(p.status.attachment&&!isStatusSourceManifest(p.status.attachment,peer)||p.status.text&&evaluateMessageSafety(p.status.text)!=='allow'||(!newerStatus(cacheRef.current.statuses[peer],p.status)&&!(cacheRef.current.statuses[peer]?.revision===p.status.revision&&!p.status.text&&!p.status.photo&&!p.status.attachment&&(cacheRef.current.statuses[peer]?.text||cacheRef.current.statuses[peer]?.photo||cacheRef.current.statuses[peer]?.attachment))))return;
      const previous=cacheRef.current.statuses[peer];receiving.current.delete(peer);cachedManifests.current.clear();
      if(previous?.attachment){const key=peer+':'+previous.attachment.fileId;setFileProgress(old=>{const next={...old};delete next[key];return next;});setFileErrors(old=>{const next={...old};delete next[key];return next;});}
      void updateCache({...cacheRef.current,statuses:{...cacheRef.current.statuses,[peer]:p.status},statusNames:{...cacheRef.current.statusNames,[peer]:name||cacheRef.current.statusNames[peer]||opts.current.contacts.find(c=>c.contactUid===peer)?.alias||'Paksap user'}},account).then(()=>{if(previous?.attachment?.fileId!==p.status.attachment?.fileId)removeStatusFile(account,peer,previous);void checkFilesRef.current().catch(()=>{});}).catch(()=>setNotice('Could not save a received update on this device.'));return;
    }
    if(p.kind==='status_file_request'){
      const status=cacheRef.current.statuses[account],manifest=status?.attachment;
      if(!mayView(peer)||!manifest||status.revision!==p.revision||manifest.fileId!==p.fileId||p.next>=manifest.chunkCount||outbound.current.size>0)return;
      const active=outbound.current,key=peer+':'+manifest.fileId;active.add(key);
      const guard=()=>account===ownerRef.current&&readyRef.current===account&&mayView(peer)&&cacheRef.current.statuses[account]?.revision===p.revision&&cacheRef.current.statuses[account]?.attachment?.fileId===p.fileId;
      void opts.current.transmitStatusFile(peer,manifest,p.next,guard).catch(()=>false).finally(()=>active.delete(key));return;
    }
    if(p.kind==='location_query'){
      const f=freshFix(fixRef.current);if(f&&cacheRef.current.enabled)sendFix(peer,'profile',f,true);
      return;
    }
    if(p.kind==='status_sync'){
      void sendStatusTo(peer);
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
  useEffect(()=>options.subscribe((account,peer,p,name)=>onPacketRef.current(account,peer,p,name)),[options.subscribe]);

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
  const activeClock=isReady&&(cache.enabled||Object.keys(shares).length>0||Object.keys(requests).length>0||Object.values(remote).some(r=>!!r.profile||!!r.chat));
  useEffect(()=>{
    if(!activeClock)return;
    const tick=()=>{
      const t=Date.now();setNow(t);
      setRemote(old=>{let changed=false;const next={...old};for(const [peer,r] of Object.entries(old)){
        const profile=freshFix(r.profile,t),chat=freshFix(r.chat,t);
        if(profile!==r.profile||chat!==r.chat){next[peer]={...r,profile,chat};changed=true;}
      }return changed?next:old;});
      for(const [peer,share] of Object.entries(sharesRef.current))if(share.until<=t||!eligible(peer))stopChatSharing(peer);
      const active=Object.fromEntries(Object.entries(requestsRef.current).filter(([peer,r])=>t-r.at<=REQUEST_TTL&&eligible(peer)));
      if(Object.keys(active).length!==Object.keys(requestsRef.current).length)updateRequests(active);
    };
    const timer=window.setInterval(tick,5000);const visible=()=>{if(document.visibilityState==='visible')tick();};document.addEventListener('visibilitychange',visible);tick();return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[activeClock,owner]);
  const refreshProfileLocation=(peer:string)=>{if(readyRef.current===ownerRef.current&&eligible(peer))void send(peer,{kind:'location_query',at:Date.now()});};
  const rosterKey=options.contacts.filter(c=>!c.isEchoBot&&!isPendingContact(c)&&!options.blocked.has(c.contactUid)).map(c=>c.contactUid).sort().join('|');
  const previousRoster=useRef<{owner:string;key:string}>({owner:'',key:''});
  useEffect(()=>{
    if(!isReady)return;
    const previous=previousRoster.current;previousRoster.current={owner,key:rosterKey};
    if(previous.owner!==owner||previous.key===rosterKey||!['contacts','selected'].includes(cacheRef.current.statusPolicy.audience))return;
    const status=cacheRef.current.statuses[owner];if(!status)return;
    void updateCache({...cacheRef.current,statuses:{...cacheRef.current.statuses,[owner]:{...status,revision:Math.max(Date.now(),status.revision+1)}}},owner).then(()=>{announce();notifyViewers();}).catch(()=>{});
  },[isReady,owner,rosterKey]);
  const lastQuery=useRef<Record<string,number>>({});
  const queryStatus=(peer:string,force=false)=>{
    if(!mayReceive(peer)||!navigator.onLine)return;
    const now=Date.now();if(!force&&now-(lastQuery.current[peer]||0)<5000)return;
    lastQuery.current[peer]=now;void statusSend(peer,{kind:'status_sync',at:now},()=>mayReceive(peer));
  };
  const sync=(publicFeed=true)=>{
    const account=ownerRef.current;if(!account||readyRef.current!==account||!navigator.onLine)return;
    announce();
    const peers=[...new Set([...statusPeers(),...Object.keys(cacheRef.current.statuses).filter(p=>p!==account)])];
    const epoch=opts.current.connectionEpoch,run={owner:account,epoch};
    if(syncBusy.current?.owner!==account||syncBusy.current?.epoch!==epoch){
      syncBusy.current=run;
      void (async()=>{try{for(let i=0;i<peers.length&&ownerRef.current===account&&opts.current.connectionEpoch===epoch;i+=6){peers.slice(i,i+6).forEach(p=>queryStatus(p));if(i+6<peers.length)await new Promise(r=>setTimeout(r,700));}}finally{if(syncBusy.current===run)syncBusy.current=null;}})();
    }
    if(publicFeed&&publicFeedAllowed())opts.current.discoverPublic(0,browseRef.current);
  };
  const onlineKey=options.contacts.filter(c=>validPeer(c.contactUid)&&(options.presence[c.contactUid]?.online||options.presence[c.contactUid]?.hidden)).map(c=>c.contactUid).sort().join('|');
  useEffect(()=>{lastQuery.current={};if(isReady&&options.connectionEpoch){announce();notifyViewers();}},[isReady,owner,options.connectionEpoch]);
  useEffect(()=>{if(!isReady)return;sync(false);const timer=window.setInterval(()=>sync(false),20000);return()=>clearInterval(timer);},[isReady,onlineKey,owner,options.connectionEpoch]);
  useEffect(()=>{if(!isReady)return;for(const author of options.discovery.authors)if(cacheRef.current.statuses[author.uid]?.revision!==author.revision)queryStatus(author.uid,true);},[isReady,options.discovery.serial,owner]);
  // Reannounce and synchronize public feed when reconnecting, without
  // broadcasting private status content or querying the entire account base.
  const setBrowseFilter=useCallback((filter:StatusBrowseFilter)=>{
    if(!validStatusBrowse(filter))return;
    browseRef.current=filter;
    if(ownerRef.current&&readyRef.current===ownerRef.current&&publicFeedAllowed()&&navigator.onLine)opts.current.discoverPublic(0,filter);
  },[]);
  const loadMorePublic=()=>{const next=opts.current.discovery.nextOffset;if(next!==null&&publicFeedAllowed())opts.current.discoverPublic(next,browseRef.current);};
  return {ready:isReady,enabled:isReady&&cache.enabled,fix:isReady?freshFix(fix,now):undefined,notice,setNotice,now,shares:isReady?shares:{},requests:isReady?requests:{},setProfileSharing,startChatSharing,stopChatSharing,requestMutual,replyMutual,cancelMutual,refreshProfileLocation,publishStatus,clearStatus,sync,setBrowseFilter,setReelWindow,reelWindow,loadReel,ownStatus:isReady?cache.statuses[owner]:undefined,owner,prepareProgress,fileProgress,fileErrors,downloadStatusFile,retryStatusFile:(peer:string)=>void checkFilesRef.current(peer).catch(()=>{}),
    statuses:isReady?Object.entries(cache.statuses).filter(([peer,s])=>peer!==owner&&mayReceive(peer)&&(s.text||s.photo||s.attachment)):[],
    incomingPolicy:cache.incomingPolicy,incomingLocked:!!cache.incomingLock||cache.incomingLockBroken,incomingSaving,setIncomingPolicy,statusPolicy:cache.statusPolicy,setStatusPolicy,statusNames:cache.statusNames,loadMorePublic,hasMorePublic:publicFeedAllowed()&&options.discovery.nextOffset!==null,statusContacts:options.contacts.filter(c=>isStatusContact(c.contactUid)),
    remoteLocation:(peer:string,scope:'profile'|'chat')=>isReady&&eligible(peer)?freshFix(remote[peer]?.[scope],now):undefined,
    canShare:(peer:string)=>isReady&&eligible(peer)};
}
export type SocialFeatures=ReturnType<typeof useSocialFeatures>;
