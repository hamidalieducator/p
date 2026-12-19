import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {YouTubeReels} from './YouTubeReels';
import {youtubeReelsAllowed} from '../services/youtubeReels';
import {COUNTRY_CODES,countryName,areaLabel,WORLDWIDE,REEL_CATEGORIES,matchesStatusBrowse,type StatusArea,type StatusBrowseFilter,type ReelCategory} from '../services/statusDiscovery';
import type {StatusUpdate} from '../services/socialProtocol';
import type {SocialFeatures} from '../hooks/useSocialFeatures';
import type {ContactEntry} from '../types/paksap';

const countries=COUNTRY_CODES.map(code=>({code,name:countryName(code)})).sort((a,b)=>a.name.localeCompare(b.name));
export function StatusAreaFields({value,onChange,disabled=false,prefix='Publish'}:{value:StatusArea;onChange:(a:StatusArea)=>void;disabled?:boolean;prefix?:string}){
  return <fieldset className="grid gap-2 min-w-0" disabled={disabled}>
    <label className="grid gap-1 text-sm font-semibold">{prefix==='Publish'?'Where is this update for?':'Country to browse'}
      <select aria-label={prefix+' country'} className="ps-status-input min-h-11" value={value.country} onChange={e=>onChange(e.target.value?{country:e.target.value,region:'',city:''}:WORLDWIDE)}>
        <option value="">{prefix==='Publish'?'Worldwide (all countries)':'All countries'}</option>
        {countries.map(c=><option key={c.code} value={c.code}>{c.name}</option>)}
      </select>
    </label>
    {!!value.country&&<div className="grid sm:grid-cols-2 gap-2">
      <label className="grid gap-1 text-xs font-semibold">Region / province (optional)<input aria-label={prefix+' region'} className="ps-status-input min-h-11" maxLength={80} value={value.region} onChange={e=>onChange({...value,region:e.target.value})} placeholder="All regions"/></label>
      <label className="grid gap-1 text-xs font-semibold">City (optional)<input aria-label={prefix+' city'} className="ps-status-input min-h-11" maxLength={80} value={value.city} onChange={e=>onChange({...value,city:e.target.value})} placeholder="All cities"/></label>
    </div>}
  </fieldset>;
}
export const trimmedArea=(area:StatusArea):StatusArea=>area.country?{country:area.country,region:area.region.trim(),city:area.city.trim()}:WORLDWIDE;
export function RegionalFilter({value,onApply,reels=false,disabled=false}:{value:StatusBrowseFilter;onApply:(filter:StatusBrowseFilter)=>void;reels?:boolean;disabled?:boolean}){
  const [draft,setDraft]=useState(value);
  useEffect(()=>setDraft(value),[value]);
  return <form onSubmit={e=>{e.preventDefault();onApply({...draft,area:trimmedArea(draft.area)});}} className="grid gap-2">
    <StatusAreaFields prefix="Browse" value={draft.area} onChange={area=>setDraft(d=>({...d,area}))} disabled={disabled}/>
    {!!draft.area.country&&<label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={draft.includeWorldwide} onChange={e=>setDraft(d=>({...d,includeWorldwide:e.target.checked}))}/> Include worldwide posts</label>}
    {reels&&<label className="grid gap-1 text-sm font-semibold">Reel category<select aria-label="Filter reel category" className="ps-status-input min-h-11" value={draft.category||''} onChange={e=>setDraft(d=>({...d,category:(e.target.value||undefined) as ReelCategory|undefined}))}><option value="">All categories</option>{REEL_CATEGORIES.map(c=><option key={c}>{c}</option>)}</select></label>}
    <div className="flex flex-wrap gap-2 items-center"><button type="submit" className="ps-social-secondary" disabled={disabled}>Apply area filter</button><small>{areaLabel(value.area)}{value.category?' · '+value.category:''}</small></div>
  </form>;
}
type Item={id:string;peer:string;status:StatusUpdate;name:string};
function ReelVideo({item,social,active,muted,onEnded,onPlaybackError}:{item:Item;social:SocialFeatures;active:boolean;muted:boolean;onEnded:()=>void;onPlaybackError:()=>void}){
  const manifest=item.status.attachment!;
  const complete=social.reelWindow.has(item.id)&&social.fileProgress[item.peer+':'+manifest.fileId]===manifest.chunkCount;
  const [url,setUrl]=useState(''),[error,setError]=useState('');
  const loadRef=useRef(social.loadReel);loadRef.current=social.loadReel;
  // Keep a bounded decrypted playback window. Unmounting releases previous
  // video elements and object URLs; original encrypted updates remain intact.
  useEffect(()=>{
    let cancelled=false,objectUrl='';setUrl('');setError('');
    if(complete)void loadRef.current(item.peer,item.status).then(blob=>{
      if(cancelled)return;objectUrl=URL.createObjectURL(blob);setUrl(objectUrl);
    }).catch(()=>{if(!cancelled)setError('Reel could not be opened. Try the next one.');});
    return()=>{cancelled=true;if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[complete,item.id,social.owner]);
  const video=useRef<HTMLVideoElement>(null);
  useEffect(()=>{
    const v=video.current;if(!v)return;
    if(active&&url){v.play().catch(()=>{/* Tap the playback controls if autoplay is blocked. */});}
    else v.pause();
  },[active,url]);
  return <div aria-hidden={!active} style={active?{position:'absolute',inset:0,display:'grid',placeItems:'center'}:{position:'absolute',width:1,height:1,overflow:'hidden',visibility:'hidden',pointerEvents:'none'}}>
    {url&&!error?<video ref={video} src={url} muted={muted||!active} autoPlay={active} preload="auto" playsInline controls={active} onEnded={()=>{if(active)onEnded();}} onError={()=>{setError('This video format could not be played on this device.');if(active)onPlaybackError();}} style={{width:'100%',height:'100%',maxHeight:'100%',objectFit:'contain'}}/>:active&&<div className="text-center px-6"><p role="status">{error||social.fileErrors[item.peer+':'+manifest.fileId]||'Loading encrypted reel…'}</p><progress value={social.fileProgress[item.peer+':'+manifest.fileId]||0} max={manifest.chunkCount} aria-label="Reel loading progress"/><p className="text-xs">Videos become available while the uploader is connected.</p><button className="ps-social-secondary" onClick={()=>social.retryStatusFile(item.peer)}>Retry</button></div>}
  </div>;
}
export function ReelFeed({social,contacts,filter,onFilter,onClose}:{social:SocialFeatures;contacts:ContactEntry[];filter:StatusBrowseFilter;onFilter:(f:StatusBrowseFilter)=>void;onClose:()=>void}){
  const [seen,setSeen]=useState(new Set<string>()),[selected,setSelected]=useState(''),[auto,setAuto]=useState(true),[muted,setMuted]=useState(true),[showFilter,setShowFilter]=useState(false),[message,setMessage]=useState('');
  const [source,setSource]=useState<'paksap'|'youtube'>('paksap');
  const youtubeAllowed=youtubeReelsAllowed(social.ready,social.incomingPolicy.mode,social.incomingLocked,social.incomingSaving);
  const youtube=source==='youtube'&&youtubeAllowed;
  useEffect(()=>{if(!youtubeAllowed)setSource('paksap');},[youtubeAllowed]);
  const items:Item[]=social.statuses.filter(([,status])=>!!status.attachment&&status.kind==='reel'&&matchesStatusBrowse(status,filter)).map(([peer,status])=>({id:peer+':'+status.attachment!.fileId,peer,status,name:contacts.find(c=>c.contactUid===peer)?.alias||social.statusNames[peer]||'Paksap user'})).sort((a,b)=>b.status.createdAt-a.status.createdAt||a.id.localeCompare(b.id));
  const queue=items.filter(i=>!seen.has(i.id)),current=queue.find(i=>i.id===selected)||queue[0],next=queue.find(i=>i.id!==current?.id);
  const currentId=current?.id||'',nextId=next?.id||'';
  useEffect(()=>{if(currentId&&currentId!==selected)setSelected(currentId);},[currentId,selected]);
  const setWindow=social.setReelWindow;
  useEffect(()=>{setWindow(youtube?[]:[currentId,nextId].filter(Boolean));},[currentId,nextId,setWindow,youtube]);
  useEffect(()=>()=>setWindow([]),[setWindow]);
  const pageRequested=useRef('');
  useEffect(()=>{if(youtube||nextId||!social.hasMorePublic)return;const key=currentId||'empty';if(pageRequested.current===key)return;pageRequested.current=key;social.loadMorePublic();},[currentId,nextId,social.hasMorePublic,youtube]);
  const advance=()=>{if(!current)return;setSeen(old=>new Set([...old,current.id]));setSelected(next?.id||'');setMessage('');};
  const swipe=useRef<number|null>(null),actions=useRef({advance,onClose,youtube});actions.current={advance,onClose,youtube};
  useEffect(()=>{const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();actions.current.onClose();}else if(!actions.current.youtube&&e.key==='ArrowDown'&&!(e.target instanceof HTMLInputElement)&&!(e.target instanceof HTMLSelectElement)){e.preventDefault();actions.current.advance();}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[]);
  const apply=(nextFilter:StatusBrowseFilter)=>{setSeen(new Set());setSelected('');setMessage('');pageRequested.current='';onFilter(nextFilter);setShowFilter(false);};
  if(!social.ready)return null;
  return createPortal(<section role="dialog" aria-modal="true" aria-label="Full-screen reels" style={{position:'fixed',inset:0,zIndex:10000,background:'#050608',color:'white',display:'flex',flexDirection:'column',paddingTop:'env(safe-area-inset-top)',paddingBottom:'env(safe-area-inset-bottom)'}}>
    <header style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap',padding:'12px 14px',background:'#101318'}}><button onClick={onClose} aria-label="Close reels" className="ps-social-secondary">← Updates</button><strong style={{fontSize:20,flex:1}}>Reels</strong>{!youtube&&<button className="ps-social-secondary" onClick={()=>setShowFilter(v=>!v)}>Filter</button>}<button className="ps-social-secondary" aria-pressed={auto} onClick={()=>setAuto(v=>!v)}>{auto?'Auto next: On':'Auto next: Off'}</button></header>
    <div style={{display:"flex",gap:8,padding:"0 14px 10px",background:"#101318"}}><button className="ps-social-secondary" aria-pressed={!youtube} onClick={()=>setSource("paksap")}>Paksap reels</button><button className="ps-social-secondary" aria-pressed={youtube} disabled={!youtubeAllowed} title={youtubeAllowed?"Watch YouTube Shorts in Reels":"Public videos are disabled by your viewing privacy settings"} onClick={()=>{setShowFilter(false);setSource("youtube");}}>YouTube Shorts</button></div>
    {!youtubeAllowed&&<p style={{fontSize:12,padding:"4px 14px"}}>YouTube Shorts are unavailable with restricted viewing privacy.</p>}
    {youtube?<YouTubeReels auto={auto}/>:<>
    {showFilter&&<div style={{padding:12,background:'#101318',maxHeight:'42vh',overflow:'auto'}}><RegionalFilter value={filter} onApply={apply} reels/></div>}
    <div onTouchStart={e=>{swipe.current=e.touches[0]?.clientY??null;}} onTouchEnd={e=>{if(swipe.current!==null&&swipe.current-(e.changedTouches[0]?.clientY??swipe.current)>65)advance();swipe.current=null;}} style={{flex:1,minHeight:0,position:'relative',overflow:'hidden',touchAction:'pan-x'}}>
      {[current,next].filter((x):x is Item=>!!x).map(item=><ReelVideo key={item.id} item={item} social={social} active={item.id===currentId} muted={muted} onEnded={()=>{if(auto)advance();}} onPlaybackError={()=>setMessage('This video cannot play on this device. Use Next.')}/>)}
      {!current&&<div style={{position:'absolute',inset:0,display:'grid',placeContent:'center',padding:24,textAlign:'center',gap:12}}><strong>{seen.size?'You’re caught up':'No eligible reels yet'}</strong><p>Reels appear when people share videos you are allowed to view.</p><button className="ps-social-secondary" onClick={()=>{pageRequested.current='';social.sync();}}>Refresh reels</button>{social.hasMorePublic&&<button className="ps-social-secondary" onClick={social.loadMorePublic}>Load more public reels</button>}{seen.size>0&&<button className="ps-social-secondary" onClick={()=>{setSeen(new Set());setSelected('');}}>Watch again</button>}</div>}
    </div>
    <footer style={{background:'#101318',padding:'10px 14px 14px',display:'grid',gap:8}}>{current&&<><strong>{current.name}</strong><span style={{fontSize:12,color:'#b7c2d0'}}>{current.status.category||'General'} · {areaLabel(current.status.area)}</span>{current.status.text&&<p style={{maxHeight:'12vh',overflow:'auto',wordBreak:'break-word'}}>{current.status.text}</p>}</>}
      {message&&<p role="status">{message}</p>}<div className="flex gap-2 items-center flex-wrap"><button className="ps-social-secondary" aria-pressed={muted} onClick={()=>setMuted(v=>!v)}>{muted?'Unmute':'Mute'}</button><small style={{flex:1}}>Swipe up or tap Next</small><button className="ps-social-primary" onClick={advance} disabled={!current}>Next ↓</button></div>
    </footer></>}
  </section>,document.body);
}

