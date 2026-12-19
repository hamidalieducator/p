import {useCallback,useEffect,useRef,useState} from 'react';
import {readLocalMessages,saveLocalMessage} from '../services/localEncryptedHistory';
import {deleteEncryptedFile,type PaksapFileManifest} from '../services/paksapFileTransfer';
import {prepareStatusFile} from '../services/statusFiles';
import {isPendingContact,evaluateMessageSafety} from '../services/messageSafety';
import {statusAllowed,statusViewAllowed,type SocialPacket,type StatusPolicy,type StatusViewPolicy} from '../services/socialProtocol';
import {isStatusCategory,probeReelDuration,validReelDescriptor,TemporaryReelBuffer,type StatusCategory,type ReelDescriptor,type ReelAuthor,type ReelTransferTarget} from '../services/reels';
import type {ContactEntry} from '../types/paksap';
type Options={owner:string;ready:boolean;online:boolean;policy:StatusPolicy;viewPolicy:StatusViewPolicy;contacts:ContactEntry[];blocked:Set<string>;connectionEpoch:number;discovery:{authors:ReelAuthor[];nextOffset:number|null;serial:number};send:(peer:string,packet:SocialPacket,guard?:()=>boolean)=>Promise<boolean>;subscribe:(listener:(owner:string,peer:string,packet:SocialPacket)=>void)=>()=>void;announce:(revision:number,policy:StatusPolicy)=>void;authorReady:()=>boolean;discover:(offset?:number)=>void;check:(ids:string[])=>void;stop:()=>void;registerIncoming:(resolve:(owner:string,peer:string,fileId:string)=>ReelTransferTarget|undefined)=>()=>void;transmit:(peer:string,manifest:PaksapFileManifest,next:number,guard:()=>boolean)=>Promise<boolean>};
type Frame={revision:number;url?:string;caption?:string;category?:StatusCategory;progress:number;error?:string};
type Entry={author:ReelAuthor;meta?:ReelDescriptor;buffer?:TemporaryReelBuffer;url?:string;lastRequest:number;lastProgress:number;started:number;verifying?:boolean;error?:string};
const vault=(owner:string)=>'owned-vault:reel:'+owner;
export function useReels(options:Options){
  const opts=useRef(options);opts.current=options;
  const {owner,ready,online,policy,viewPolicy,connectionEpoch,discovery}=options;
  const ownRef=useRef<ReelDescriptor|undefined>(undefined);const loadedRef=useRef('');
  const [own,setOwn]=useState<ReelDescriptor>(),[loaded,setLoaded]=useState('');
  const [busy,setBusy]=useState(false),[progress,setProgress]=useState<number>(),[notice,setNotice]=useState('');
  const [open,setOpen]=useState(false);const openRef=useRef(false);
  const [frames,setFrames]=useState<Record<string,Frame>>({});
  const entries=useRef(new Map<string,Entry>()),wanted=useRef(new Set<string>()),outbound=useRef(new Set<string>());
  const writeTail=useRef<Promise<unknown>>(Promise.resolve()),job=useRef<string|undefined>(undefined);
  const paging=useRef(0),lastDiscover=useRef(0);
  const isContact=(uid:string)=>opts.current.contacts.some(c=>c.contactUid===uid&&!c.isEchoBot&&!isPendingContact(c));
  const maySee=(uid:string)=>uid!==opts.current.owner&&statusViewAllowed(opts.current.viewPolicy,isContact(uid),opts.current.blocked.has(uid));
  const maySend=(uid:string)=>uid!==opts.current.owner&&statusAllowed(opts.current.policy,uid,isContact(uid),opts.current.blocked.has(uid));
  const active=()=>!!opts.current.owner&&opts.current.ready&&opts.current.online&&opts.current.viewPolicy!=='nobody'&&openRef.current;
  const currentAuthor=(uid:string)=>opts.current.discovery.authors.find(a=>a.uid===uid&&maySee(uid));
  const validEntry=(entry:Entry)=>active()&&wanted.current.has(entry.author.uid)&&entries.current.get(entry.author.uid)===entry&&currentAuthor(entry.author.uid)?.revision===entry.author.revision;
  const snapshot=(entry:Entry)=>{
    if(!validEntry(entry))return;
    setFrames(old=>({...old,[entry.author.uid]:{revision:entry.author.revision,url:entry.url,caption:entry.meta?.caption,category:entry.meta?.category,progress:entry.buffer&&entry.meta?Math.round(100*entry.buffer.next/entry.meta.attachment.chunkCount):0,error:entry.error}}));
  };
  const drop=(uid:string)=>{const entry=entries.current.get(uid);if(entry){entry.buffer?.dispose();if(entry.url)URL.revokeObjectURL(entry.url);entries.current.delete(uid);}setFrames(old=>{if(!old[uid])return old;const copy={...old};delete copy[uid];return copy;});};
  const clear=()=>{for(const entry of entries.current.values()){entry.buffer?.dispose();if(entry.url)URL.revokeObjectURL(entry.url);}entries.current.clear();wanted.current.clear();setFrames({});};
  const close=useCallback(()=>{openRef.current=false;setOpen(false);clear();opts.current.stop();},[]);
  const openViewer=useCallback(()=>{if(!opts.current.owner||!opts.current.ready)return;openRef.current=true;setOpen(true);if(active()){lastDiscover.current=Date.now();opts.current.discover(0);}},[]);
  useEffect(()=>{
    let cancelled=false;const scope=owner;close();ownRef.current=undefined;loadedRef.current='';setOwn(undefined);setLoaded('');setBusy(false);setProgress(undefined);setNotice('');job.current=undefined;outbound.current=new Set();
    if(scope){const id=vault(scope);void writeTail.current.catch(()=>{}).then(()=>readLocalMessages<ReelDescriptor|null>(id,scope)).then(rows=>{if(cancelled||opts.current.owner!==scope)return;const item=rows[0]?.payload;ownRef.current=validReelDescriptor(item,scope)?item:undefined;setOwn(ownRef.current);loadedRef.current=scope;setLoaded(scope);}).catch(()=>{if(!cancelled)setNotice('Could not open your encrypted reel storage.');});}
    return()=>{cancelled=true;clear();};
  },[owner,close]);
  const announce=()=>{const o=opts.current;const item=ownRef.current;o.announce(o.ready&&o.online&&loadedRef.current===o.owner?item?.revision||0:0,o.policy);};
  useEffect(()=>{announce();const timer=window.setInterval(announce,10000);return()=>clearInterval(timer);},[owner,ready,online,loaded,own?.revision,policy.audience,policy.selectedUid,connectionEpoch]);
  const save=async(item:ReelDescriptor|null,scope:string)=>{const id=vault(scope);const next=writeTail.current.catch(()=>{}).then(()=>saveLocalMessage({id,conversationId:id,ownerId:scope,createdAt:0,payload:item}));writeTail.current=next;await next;};
  const publish=async(file:File,category:StatusCategory,caption:string)=>{
    const scope=opts.current.owner;
    if(!scope||!opts.current.ready||loadedRef.current!==scope||job.current)throw Error('Reel storage is not ready.');
    if(!isStatusCategory(category))throw Error('Choose a category.');
    const text=caption.trim().slice(0,300);if(text&&evaluateMessageSafety(text)!=='allow')throw Error('The caption did not pass the local safety check.');
    const token=crypto.randomUUID();job.current=token;setBusy(true);setProgress(0);const guard=()=>opts.current.owner===scope&&job.current===token;
    let attachment:PaksapFileManifest|undefined,saved=false;
    try{
      const duration=await probeReelDuration(file);
      if(!guard())throw Error('Account changed.');
      attachment=await prepareStatusFile(file,scope,guard,p=>{if(guard())setProgress(p);});
      if(!guard())throw Error('Account changed.');
      const previous=ownRef.current;
      const item:ReelDescriptor={revision:Math.max(Date.now(),(previous?.revision||0)+1),category,caption:text,duration,attachment};
      await save(item,scope);saved=true;
      if(guard()){ownRef.current=item;setOwn(item);announce();setNotice('Reel saved on your device. It becomes available after three continuous minutes online, subject to your Updates privacy.');}
      if(previous)void deleteEncryptedFile(previous.attachment).catch(()=>{});
    }finally{if(attachment&&!saved)await deleteEncryptedFile(attachment).catch(()=>{});if(guard()){job.current=undefined;setBusy(false);setProgress(undefined);}}
  };
  const remove=async()=>{const scope=opts.current.owner,previous=ownRef.current;if(!scope||!previous||job.current||loadedRef.current!==scope)return;const token=crypto.randomUUID();job.current=token;setBusy(true);try{await save(null,scope);if(opts.current.owner===scope&&job.current===token){ownRef.current=undefined;setOwn(undefined);announce();setNotice('Reel removed.');}void deleteEncryptedFile(previous.attachment).catch(()=>{});}finally{if(job.current===token){job.current=undefined;setBusy(false);}}};
  const request=(entry:Entry,force=false)=>{
    if(!validEntry(entry)||entry.url||entry.verifying||entry.error)return;
    const now=Date.now();if(!force&&now-Math.max(entry.started,entry.lastProgress)>45000){entry.error='This creator is not responding. Retry or move to another reel.';entry.buffer?.dispose();snapshot(entry);return;}if(!force&&now-entry.lastRequest<(entry.meta?12000:4000)||!force&&entry.meta&&now-entry.lastProgress<12000)return;
    entry.lastRequest=now;
    const peer=entry.author.uid,revision=entry.author.revision;
    const packet:SocialPacket=entry.meta&&entry.buffer?{kind:'reel_file_request',revision,fileId:entry.meta.attachment.fileId,next:entry.buffer.next,at:now}:{kind:'reel_query',revision,at:now};
    void opts.current.send(peer,packet,()=>validEntry(entry)).catch(()=>{});
  };
  const want=useCallback((ids:string[])=>{
    const next=new Set(ids.slice(0,2));wanted.current=next;
    for(const uid of entries.current.keys())if(!next.has(uid)||!currentAuthor(uid)||entries.current.get(uid)?.author.revision!==currentAuthor(uid)?.revision)drop(uid);
    if(!active())return;
    for(const uid of next){const author=currentAuthor(uid);if(!author)continue;if(!entries.current.has(uid)){const e:Entry={author,lastRequest:0,lastProgress:0,started:Date.now()};entries.current.set(uid,e);snapshot(e);request(e,true);}}
  },[]);
  const retry=useCallback((uid:string)=>{drop(uid);want([...wanted.current]);},[want]);
  useEffect(()=>{
    return options.subscribe((scope,peer,packet)=>{
      const o=opts.current;if(scope!==o.owner||!o.ready||!o.online||o.blocked.has(peer))return;
      if(packet.kind==='reel_query'||packet.kind==='reel_file_request'){
        const item=ownRef.current;if(!item||loadedRef.current!==scope||item.revision!==packet.revision||!maySend(peer)||!o.authorReady())return;
        const guard=()=>opts.current.owner===scope&&opts.current.ready&&opts.current.online&&ownRef.current===item&&maySend(peer)&&opts.current.authorReady();
        if(packet.kind==='reel_query'){void o.send(peer,{kind:'reel_meta',reel:item},guard).catch(()=>{});return;}
        if(packet.fileId!==item.attachment.fileId||packet.next>=item.attachment.chunkCount)return;
        const transfers=outbound.current,key=peer+':'+item.revision;if(transfers.size>=3||transfers.has(key))return;transfers.add(key);
        void o.transmit(peer,item.attachment,packet.next,guard).catch(()=>false).finally(()=>transfers.delete(key));return;
      }
      if(packet.kind==='reel_meta'){
        const entry=entries.current.get(peer);if(!entry||!validEntry(entry)||entry.meta||!validReelDescriptor(packet.reel,peer)||packet.reel.revision!==entry.author.revision)return;
        entry.meta=packet.reel;entry.buffer=new TemporaryReelBuffer(packet.reel.attachment);entry.lastProgress=Date.now();snapshot(entry);request(entry,true);
      }
    });
  },[options.subscribe]);
  useEffect(()=>options.registerIncoming((scope,peer,fileId)=>{
    const entry=entries.current.get(peer);
    if(scope!==opts.current.owner||!entry?.meta||!entry.buffer||!validEntry(entry)||entry.meta.attachment.fileId!==fileId)return;
    const buffer=entry.buffer,manifest=entry.meta.attachment;
    return {manifest,accept:async(index,encoded)=>{
      if(!validEntry(entry))return false;
      const accepted=await buffer.accept(index,encoded);if(!accepted||!validEntry(entry))return false;
      entry.lastProgress=Date.now();snapshot(entry);
      if(buffer.done&&!entry.verifying&&!entry.url&&!entry.error){
        entry.verifying=true;const blob=buffer.takeBlob();
        void probeReelDuration(blob).then(()=>{if(validEntry(entry)){entry.url=URL.createObjectURL(blob);snapshot(entry);}}).catch(()=>{if(validEntry(entry)){entry.error='This clip cannot be played on your device.';snapshot(entry);}}).finally(()=>{entry.verifying=false;});
      }
      return true;
    }};
  }),[options.registerIncoming]);
  useEffect(()=>{
    if(!open)return;
    if(!online||viewPolicy==='nobody'||!ready){clear();options.stop();return;}
    options.discover(0);lastDiscover.current=Date.now();
    const timer=window.setInterval(()=>{
      if(!active())return;
      const now=Date.now(),list=opts.current.discovery.authors;
      opts.current.check(list.map(a=>a.uid));
      if(now-lastDiscover.current>=6000){lastDiscover.current=now;opts.current.discover(0);}
      for(const entry of entries.current.values()){if(!validEntry(entry))drop(entry.author.uid);else request(entry);}
    },3000);
    return()=>clearInterval(timer);
  },[open,online,viewPolicy,ready,connectionEpoch]);
  useEffect(()=>{if(!open)return;for(const entry of entries.current.values())if(!validEntry(entry))drop(entry.author.uid);want([...wanted.current]);},[discovery.serial,open,viewPolicy,options.contacts,options.blocked,want]);
  const more=useCallback(()=>{const next=opts.current.discovery.nextOffset;if(active()&&next!==null&&Date.now()-paging.current>3000){paging.current=Date.now();opts.current.discover(next);}},[]);
  const authors=open&&online&&ready&&viewPolicy!=='nobody'?discovery.authors.filter(a=>maySee(a.uid)):[];
  return {open,openViewer,close,authors,frames,want,retry,more,hasMore:discovery.nextOffset!==null,online,canView:viewPolicy!=='nobody',ready:ready&&loaded===owner&&!!owner,own:loaded===owner?own:undefined,publish,remove,busy,progress,notice,policy};
}
export type Reels=ReturnType<typeof useReels>;
