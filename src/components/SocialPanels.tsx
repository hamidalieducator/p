import React,{useState,useRef,useEffect} from 'react';
import {MapPin,Download,File,Paperclip,Trash2,Users,Link2,Check,Clock} from './PaksapIcons';
import {MonogramAvatar} from './MonogramAvatar';
import type {SocialFeatures} from '../hooks/useSocialFeatures';
import type {ContactEntry} from '../types/paksap';
import {distanceMeters,getCurrentFix,mapsUrl,currentLocationText,type GeoFix,type StatusUpdate} from '../services/socialProtocol';
import {downloadEncryptedFile} from '../services/paksapFileTransfer';
import {statusLocalManifest} from '../services/statusFiles';
const formatBytes=(size:number)=>{const units=['B','KB','MB','GB','TB','PB'];const n=Math.min(units.length-1,Math.max(0,Math.floor(Math.log(Math.max(1,size))/Math.log(1024))));return (size/1024**n).toLocaleString(undefined,{maximumFractionDigits:n?2:0})+' '+units[n];};

const age=(at:number)=>Math.max(0,Math.floor((Date.now()-at)/1000));
export function LocationCard({fix,title='Shared location',live=false}:{fix:GeoFix;title?:string;live?:boolean}){
  return <div className="ps-location-card">
    <div className="ps-location-marker"><MapPin size={23}/></div>
    <div className="min-w-0 flex-1"><strong>{title}</strong><p className="text-xs text-[var(--ps-muted)]">{live?'Updated '+age(fix.at)+'s ago':new Date(fix.at).toLocaleString()} · ±{Math.round(fix.accuracy)} m</p><p className="text-xs font-mono">{fix.latitude.toFixed(5)}, {fix.longitude.toFixed(5)}</p>
      <a href={mapsUrl(fix)} target="_blank" rel="noopener noreferrer" className="ps-map-link" title="Open coordinates with OpenStreetMap (external website)">Open map ↗</a>
    </div>
  </div>;
}
function RelativeMap({own,peer,name}:{own:GeoFix;peer:GeoFix;name:string}){
  const distance=distanceMeters(own,peer);
  const dx=((peer.longitude-own.longitude+540)%360-180)*Math.cos((own.latitude+peer.latitude)*Math.PI/360),dy=peer.latitude-own.latitude;
  const angle=Math.atan2(dx,dy),r=distance<10?0:68;
  const x=150+r*Math.sin(angle),y=100-r*Math.cos(angle);
  return <div className="ps-relative-map"><svg viewBox="0 0 300 200" role="img" aria-label={'Private relative map of you and '+name}>
    <g stroke="currentColor" strokeOpacity=".12">{[40,80,120,160,200,240,280].map(v=><path key={'x'+v} d={'M'+v+' 0V200'}/>)}{[20,60,100,140,180].map(v=><path key={'y'+v} d={'M0 '+v+'H300'}/>)}</g>
    <circle cx="150" cy="100" r="68" fill="none" stroke="currentColor" strokeOpacity=".25" strokeDasharray="4 4"/>
    <text x="150" y="19" textAnchor="middle" fontSize="12" fill="currentColor">N</text>
    <line x1="150" y1="100" x2={x} y2={y} stroke="#2496e4" strokeWidth="2" strokeDasharray="5 4"/>
    <circle cx="150" cy="100" r="10" fill="#1877da" stroke="white" strokeWidth="2"/><circle cx={x} cy={y} r="8" fill="#13a883" stroke="white" strokeWidth="2"/>
    <text x="150" y="123" fontSize="11" fill="currentColor" textAnchor="middle">You</text>
    <text x={x} y={y-15} fontSize="11" fill="currentColor" textAnchor="middle">{name.slice(0,15)}</text>
  </svg><p className="text-center font-semibold text-sm">{distance<1000?Math.round(distance)+' m':(distance/1000).toFixed(2)+' km'} apart</p><p className="text-xs text-center text-[var(--ps-muted)]">Private relative view · not street navigation</p></div>;
}
export function ContactLocationPanel({social,contact,sendCurrent,compact=false}:{social:SocialFeatures;contact:ContactEntry;sendCurrent?:(text:string)=>Promise<{ok:boolean;error?:string}>;compact?:boolean}){
  const peer=contact.contactUid,profile=social.remoteLocation(peer,'profile'),chat=social.remoteLocation(peer,'chat'),request=social.requests[peer],share=social.shares[peer];
  const [busy,setBusy]=useState(false),[status,setStatus]=useState('');
  const action=async(fn:()=>Promise<unknown>|unknown)=>{if(busy)return;setBusy(true);setStatus('');try{await fn();}catch(e){setStatus(e instanceof Error?e.message:'Could not complete location action.');}finally{setBusy(false);}};
  if(!social.canShare(peer))return null;
  return <section className={'ps-social-card '+(compact?'ps-social-compact':'')} aria-label="Location sharing">
    <div className="ps-social-heading"><MapPin size={21}/><div><h3>Location</h3><p>Private, encrypted &amp; permission-based</p></div></div>
    {profile?<LocationCard fix={profile} title={contact.alias+"'s live profile location"} live/>:!compact&&<p className="text-sm text-[var(--ps-muted)]">No fresh live profile location. They may be offline, not sharing, or have location turned off.</p>}
    {chat&&<LocationCard fix={chat} title={contact.alias+"'s live chat location"} live/>}
    {chat&&social.fix&&share&&<RelativeMap own={social.fix} peer={chat} name={contact.alias}/>}
    {request?.direction==='incoming'&&<div className="ps-social-request"><p className="text-sm font-semibold">{contact.alias} wants to share live locations with you.</p><p className="text-xs">Accept to share your position with each other for one hour while the app is active.</p><div className="flex flex-wrap gap-2"><button disabled={busy} className="ps-social-primary" onClick={()=>void action(()=>social.replyMutual(peer,true))}>Accept &amp; share</button><button disabled={busy} className="ps-social-secondary" onClick={()=>void action(()=>social.replyMutual(peer,false))}>Decline</button></div></div>}
    {request?.direction==='outgoing'&&<div className="ps-social-request flex flex-wrap items-center gap-2"><span className="text-sm flex-1">Waiting for consent · no location sent yet</span><button className="ps-social-secondary" onClick={()=>social.cancelMutual(peer)}>Cancel</button></div>}
    <div className="flex flex-wrap gap-2">
      {sendCurrent&&<button disabled={busy} className="ps-social-secondary" onClick={()=>void action(async()=>{const f=await getCurrentFix();const result=await sendCurrent(currentLocationText(f));if(!result.ok)throw Error(result.error||'Location could not be saved in chat.');setStatus('Current location sent to the encrypted chat.');})}><MapPin size={16}/> Current location</button>}
      {share?<button className="ps-social-secondary" onClick={()=>social.stopChatSharing(peer)}>Stop live sharing</button>:<button disabled={busy} className="ps-social-primary" onClick={()=>void action(()=>social.startChatSharing(peer))}><MapPin size={16}/> Share live</button>}
      {!request&&!share&&<button disabled={busy} className="ps-social-secondary" onClick={()=>void action(()=>social.requestMutual(peer))}><Link2 size={16}/> Request mutual location</button>}
    </div>
    {share&&<p className="text-xs text-[var(--ps-accent)] font-semibold">Sharing · {Math.max(1,Math.ceil((share.until-social.now)/60000))} min remaining</p>}
    {(status||busy)&&<p role="status" className="text-xs text-[var(--ps-accent)]">{busy?'Waiting for the device…':status}</p>}
    <p className="text-[11px] text-[var(--ps-muted)]">Live locations expire after 90 seconds without a fresh fix. Opening a map sends coordinates to the external map provider.</p>
  </section>;
}
export function LocationSettings({social,contactCount}:{social:SocialFeatures;contactCount:number}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  return <section className="ps-social-card" aria-label="Live location privacy">
    <div className="ps-social-heading"><MapPin size={23}/><div><h2>Live location</h2><p>Control who can find you</p></div></div>
    <label className="ps-switch-row"><span><strong>Show live location to confirmed contacts</strong><small>Off by default. Shares only while this device is active and location permission is allowed. Contacts may save what they see.</small></span><input type="checkbox" role="switch" checked={social.enabled} disabled={busy||!social.ready} onChange={async e=>{const next=e.target.checked;setBusy(true);setError('');try{await social.setProfileSharing(next);}catch(err){setError(err instanceof Error?err.message:'Could not update sharing.');}finally{setBusy(false);}}}/></label>
    {social.enabled&&<><p className="ps-social-request text-sm">{social.fix?'Live location available':'Waiting for a fresh location fix'} · {contactCount} confirmed contacts</p>{social.fix&&<LocationCard fix={social.fix} title="Your live profile location" live/>}</>}
    {Object.entries(social.shares).map(([peer])=><button key={peer} className="ps-social-secondary" onClick={()=>social.stopChatSharing(peer)}>Stop individual live share</button>)}
    {(error||social.notice)&&<p role="status" className="text-sm text-[var(--ps-accent)]">{error||social.notice}</p>}
  </section>;
}
function saveStatus(status:StatusUpdate){
  const link=document.createElement('a');
  if(status.photo){link.href=status.photo;link.download='paksap-update-'+status.createdAt+'.jpg';}
  else{link.href=URL.createObjectURL(new Blob([status.text],{type:'text/plain'}));link.download='paksap-update-'+status.createdAt+'.txt';}
  link.click();if(!status.photo)setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
function StatusAttachment({social,status,peer,own}:{social:SocialFeatures;status:StatusUpdate;peer:string;own?:boolean}){
  const manifest=status.attachment!;
  const key=peer+':'+manifest.fileId,next=own?manifest.chunkCount:(social.fileProgress[key]||0),complete=next===manifest.chunkCount;
  const loaded=Math.min(manifest.size,next*manifest.chunkSize),percent=Math.floor(loaded/manifest.size*100);
  const [preview,setPreview]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const image=/^image\/(jpeg|png|gif|webp|avif)$/i.test(manifest.mimeType),video=/^video\/(mp4|webm|ogg|quicktime)$/i.test(manifest.mimeType),audio=/^audio\/(mpeg|mp4|ogg|wav|webm|aac)$/i.test(manifest.mimeType);
  // Small, safe media types can be played/viewed locally. Huge media stays in
  // encrypted chunks and is exported through the streaming download flow.
  useEffect(()=>{
    setPreview('');setNotice('');let stopped=false,url='';
    if(complete&&manifest.size<=32*1024*1024&&(image||video||audio)&&!status.photo){
      void downloadEncryptedFile(statusLocalManifest(manifest,social.owner,peer)).then(blob=>{if(!blob||stopped)return;url=URL.createObjectURL(blob);setPreview(url);}).catch(()=>{});
    }
    return()=>{stopped=true;if(url)URL.revokeObjectURL(url);};
  },[complete,manifest.fileId,social.owner,peer]);
  const save=async()=>{setBusy(true);setNotice('');try{
    const result=await social.downloadStatusFile(peer,status,p=>setNotice('Saving · '+p+'%'));
    setNotice(result.ok?'Download started.':result.error||'Could not save file.');
  }finally{setBusy(false);}};
  return <div className="ps-status-attachment">
    {preview&&image&&<img className="ps-status-photo" src={preview} alt={manifest.name}/>}
    {preview&&video&&<video className="ps-status-video" src={preview} controls playsInline preload="metadata"/>}
    {preview&&audio&&<audio className="w-full" src={preview} controls preload="metadata"/>}
    <div className="flex items-center gap-3 min-w-0"><div className="ps-status-file-icon"><File size={22}/></div><div className="min-w-0 flex-1"><p className="font-semibold break-all text-sm">{manifest.name}</p><p className="text-xs text-[var(--ps-muted)]">{formatBytes(manifest.size)} · {manifest.mimeType||'File'}</p></div></div>
    {!complete&&<><progress className="ps-status-progress" value={loaded} max={manifest.size} aria-label="Status file download progress"/><p className="text-xs text-[var(--ps-muted)]">{formatBytes(loaded)} of {formatBytes(manifest.size)} · {percent}% · {social.fileErrors[key]||'Receiving when both devices are online'}</p></>}
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-[var(--ps-muted)]">{complete?'Original file saved privately in Paksap':'Private transfer · resumes automatically'}</span>{complete?<button className="ps-social-secondary" disabled={busy} onClick={()=>void save()}><Download size={16}/> {busy?'Saving…':'Save to device'}</button>:<button className="ps-social-secondary" onClick={()=>social.retryStatusFile(peer)}>Retry transfer</button>}</div>
    {notice&&<p role="status" className="text-xs text-[var(--ps-accent)]">{notice}</p>}
  </div>;
}
function StatusCard({name,status,own,onClear,photo,social,peer}:{name:string;status:StatusUpdate;own?:boolean;onClear?:()=>void;photo?:string;social:SocialFeatures;peer:string}){
  return <article className="ps-status-card"><header className="flex gap-3 items-center"><div className="ps-status-avatar">{photo?<img src={photo} alt=""/>:<MonogramAvatar name={name}/>}</div><div className="flex-1 min-w-0"><h3 className="font-bold truncate">{name}</h3><p className="text-xs text-[var(--ps-muted)]">{new Date(status.createdAt).toLocaleString()}</p></div>{own&&onClear&&<button type="button" className="ps-social-secondary" onClick={onClear} aria-label="Remove my update"><Trash2 size={18}/></button>}</header>
    {status.photo&&<img src={status.photo} alt={name+"'s status photo"} className="ps-status-photo"/>}
    {status.text&&<p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{status.text}</p>}
    {status.attachment?<StatusAttachment key={status.attachment.fileId} social={social} status={status} peer={peer} own={own}/>:<footer className="flex justify-between gap-2 flex-wrap items-center"><span className="text-xs text-[var(--ps-muted)]">Saved privately in Paksap</span><button className="ps-social-secondary" onClick={()=>saveStatus(status)}><Download size={16}/> Save to device</button></footer>}
  </article>;
}
export function UpdatesView({social,contacts,name,photo}:{social:SocialFeatures;contacts:ContactEntry[];name:string;photo:string}){
  const [text,setText]=useState(''),[file,setFile]=useState<File>(),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const input=useRef<HTMLInputElement>(null);
  const run=async(fn:()=>Promise<unknown>)=>{setBusy(true);setNotice('');try{await fn();}catch(e){setNotice(e instanceof Error?e.message:'Unable to save update.');}finally{setBusy(false);}};
  return <main className="paksap-settings-scroll ps-updates-page flex-1 min-w-0"><div className="ps-updates-content">
    <header className="ps-updates-header"><div><div className="ps-social-heading"><div className="ps-updates-brand"><img src="/paksap-icon-192.png?v=3" alt=""/></div><div><h1>Updates</h1><p>Moments, privately shared with your contacts.</p></div></div></div><button className="ps-social-secondary" onClick={()=>{social.sync();setNotice('Checking online contacts for updates.');}}>Refresh</button></header>
    <section className="ps-social-card"><h2 className="font-bold text-lg">My update</h2><p className="text-sm text-[var(--ps-muted)]">Share text, full-resolution photos, videos, movies or any file type. Originals are encrypted on your device and synced to confirmed contacts when both devices are online.</p>
      <form className="grid gap-3" onSubmit={e=>{e.preventDefault();void run(async()=>{await social.publishStatus(text,file);setText('');setFile(undefined);if(input.current)input.current.value='';});}}>
        <textarea aria-label="Write your update" value={text} maxLength={1000} onChange={e=>setText(e.target.value)} rows={3} className="ps-status-input" placeholder="What would you like to share?"/>
        <input type="file" ref={input} className="hidden" aria-label="Choose status attachment" disabled={busy} onChange={e=>setFile(e.target.files?.[0])}/>
        <div className="flex flex-wrap items-center gap-2"><button type="button" className="ps-social-secondary" disabled={busy} onClick={()=>input.current?.click()}><Paperclip size={18}/> {file?file.name.slice(0,28):'Add file or media'}</button>{file&&<button type="button" className="ps-social-secondary" disabled={busy} onClick={()=>{setFile(undefined);if(input.current)input.current.value='';}}>Remove file</button>}<button type="submit" className="ps-social-primary ml-auto" disabled={busy||social.prepareProgress!==undefined||!social.ready||(!text.trim()&&!file)}>{busy?'Preparing…':'Publish update'}</button></div>
        {file&&<p className="text-xs text-[var(--ps-muted)] break-all">{file.name} · {formatBytes(file.size)}</p>}
        {social.prepareProgress!==undefined&&<><progress aria-label="Preparing encrypted update" className="ps-status-progress" value={social.prepareProgress} max={100}/><p role="status" className="text-xs text-[var(--ps-muted)]">Encrypting locally · {social.prepareProgress}%</p></>}
      </form>
      {(notice||social.notice)&&<p role="status" className="text-xs text-[var(--ps-accent)]">{notice||social.notice}</p>}
    </section>
    {social.ownStatus&&(social.ownStatus.text||social.ownStatus.photo||social.ownStatus.attachment)&&<StatusCard social={social} peer={social.owner} name={name+' · You'} photo={photo} status={social.ownStatus} own onClear={()=>{if(confirm('Remove your update? Online contacts will receive the removal; downloaded copies cannot be recalled.'))void run(social.clearStatus);}}/>}
    <h2 className="font-bold text-xl">Contact updates</h2>
    {social.statuses.length?social.statuses.sort((a,b)=>b[1].createdAt-a[1].createdAt).map(([peer,status])=>{const c=contacts.find(x=>x.contactUid===peer);return c?<StatusCard key={peer} social={social} peer={peer} name={c.alias} status={status}/>:null;}):<div className="ps-social-card ps-empty-updates"><Users size={32}/><h3 className="font-semibold">No updates yet</h3><p className="text-sm text-[var(--ps-muted)]">When confirmed contacts publish while you're online, their updates will appear here and remain available offline.</p></div>}
  </div></main>;
}
