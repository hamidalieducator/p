import {YouTubeReels} from './YouTubeReels';
import {youtubeReelsAllowed} from '../services/youtubeReels';
import {parseReelsSponsor,sponsorBreakDue,type ReelsSponsor} from '../services/reelsSponsor';
import React,{useEffect,useRef,useState} from 'react';
import {ArrowDown,ArrowLeft,ArrowUp,Clapperboard,Volume2,VolumeX,X,Play,Pause,Search,Plus,SlidersHorizontal,RefreshCw,Trash2,CloudUpload,ChevronDown,ExternalLink,Globe2,RotateCcw} from 'lucide-react';
import {createPortal} from 'react-dom';
import {STATUS_CATEGORIES,REEL_MAX_BYTES,type StatusCategory,type ReelAudience,type ReelListing} from '../services/reels';
import type {Reels} from '../hooks/useReels';
import {useAppBackLayer} from '../hooks/useAppBackLayer';
const formatDuration=(n:number)=>{const seconds=Math.min(60,Math.ceil(n));return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');};
function ReelViewer({reels,allowSponsors}:{reels:Reels;allowSponsors:boolean}){
  const mine=reels.library.some(r=>r.id===reels.startId);
  const items=mine?reels.library:reels.results;
  const [id,setId]=useState(reels.startId),[auto,setAuto]=useState(true),[muted,setMuted]=useState(true),[ended,setEnded]=useState(false),[playError,setPlayError]=useState(false),[playing,setPlaying]=useState(false),[position,setPosition]=useState(0);
  const [sponsor,setSponsor]=useState<ReelsSponsor|null>(null),[sponsorOpen,setSponsorOpen]=useState(false),[rate,setRate]=useState(1);
  const advanced=useRef(new Set<string>()),sponsorShown=useRef(false);
  const sponsorAllowed=allowSponsors&&!mine&&reels.online&&reels.ready&&reels.privacy.view==='everyone';
  const sponsorVisible=sponsorOpen&&sponsorAllowed&&!!sponsor;
  useEffect(()=>{
    if(!sponsorAllowed){setSponsor(null);setSponsorOpen(false);return;}
    const controller=new AbortController();
    void fetch('/api/reels/sponsor',{cache:'no-store',signal:controller.signal}).then(async r=>{if(r.ok){const data=await r.json();if(!controller.signal.aborted)setSponsor(parseReelsSponsor(data.sponsor));}}).catch(()=>{});
    return()=>controller.abort();
  },[sponsorAllowed,reels.owner]);
  const priorIndex=useRef(0),touch=useRef<number|undefined>(undefined),wheel=useRef(0),video=useRef<HTMLVideoElement>(null),closeButton=useRef<HTMLButtonElement>(null);
  const found=items.findIndex(a=>a.id===id),index=found>=0?found:Math.min(priorIndex.current,Math.max(0,items.length-1));
  const item=items[index],next=items[index+1],frame=item?reels.frames[item.id]:undefined,nextFrame=next?reels.frames[next.id]:undefined;
  const hasMore=!mine&&reels.hasMore;
  const navigate=(step:number)=>{
    if(sponsorVisible){setSponsorOpen(false);return;}
    const n=index+step;
    if(n>=0&&n<items.length){
      if(step>0&&item&&frame?.url){
        advanced.current.add(item.id);
        if(sponsorBreakDue(sponsorAllowed,!!sponsor,sponsorShown.current,advanced.current.size,true)){
          sponsorShown.current=true;setSponsorOpen(true);
        }
      }
      priorIndex.current=n;setId(items[n].id);setEnded(false);setPlayError(false);setPosition(0);
    }else if(step>0&&hasMore)reels.more();
  };
  useAppBackLayer(true,120,()=>{reels.close();return true;});
  useEffect(()=>{const focused=document.activeElement as HTMLElement|null;closeButton.current?.focus();const old=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=old;if(focused?.isConnected)focused.focus();};},[]);
  useEffect(()=>{if(item){priorIndex.current=index;if(id!==item.id)setId(item.id);}},[item?.id,id,index]);
  useEffect(()=>{setEnded(false);setPlayError(false);setPosition(0);setPlaying(false);},[item?.id]);
  useEffect(()=>{reels.want([item?.id,next?.id].filter((x):x is string=>!!x));},[item?.id,next?.id,reels.want]);
  useEffect(()=>{if(index>=items.length-3&&hasMore)reels.more();},[index,items.length,hasMore,reels.more]);
  useEffect(()=>{if(!sponsorVisible&&auto&&(ended||frame?.error||playError)&&nextFrame?.url)navigate(1);},[auto,ended,frame?.error,playError,nextFrame?.url,sponsorVisible]);
  useEffect(()=>{const handle=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();reels.close();}else if(e.target instanceof HTMLElement&&e.target.closest('input,textarea,select,button,a'))return;else if(e.key==='ArrowDown'||e.key==='ArrowRight'){e.preventDefault();navigate(1);}else if(e.key==='ArrowUp'||e.key==='ArrowLeft'){e.preventDefault();navigate(-1);}};window.addEventListener('keydown',handle);return()=>window.removeEventListener('keydown',handle);},[index,items.length,reels.close,hasMore,sponsorVisible,sponsor,frame?.url,sponsorAllowed]);
  useEffect(()=>{
    const el=video.current;if(!el||!frame?.url||sponsorVisible)return;
    el.playbackRate=rate;
    if(!document.hidden)void el.play().catch(()=>{if(video.current!==el)return;el.muted=true;setMuted(true);void el.play().catch(()=>{/* Manual playback remains available. */});});
    const visibility=()=>{if(document.hidden)el.pause();};
    document.addEventListener('visibilitychange',visibility);return()=>document.removeEventListener('visibilitychange',visibility);
  },[frame?.url,sponsorVisible]);
  useEffect(()=>{if(video.current)video.current.playbackRate=rate;},[rate]);
  const togglePlayback=()=>{const el=video.current;if(!el)return;if(el.paused){if(el.ended)el.currentTime=0;setEnded(false);void el.play().catch(()=>setPlayError(true));}else el.pause();};
  return createPortal(<section role="dialog" aria-modal="true" aria-label="Reels full screen" className="ps-reel-viewer">
    <header className="ps-reel-top"><button ref={closeButton} type="button" aria-label="Close reels" onClick={reels.close}><X size={22}/></button><div className="ps-reel-title"><strong>Reels</strong>{item&&!sponsorVisible&&<small>{index+1} of {items.length}{hasMore?'+':''}</small>}</div><div className="ps-reel-modes" role="group" aria-label="Reel playback mode"><button type="button" aria-pressed={auto} onClick={()=>setAuto(true)}>Auto</button><button type="button" aria-pressed={!auto} onClick={()=>setAuto(false)}>Manual</button></div></header>
    {sponsorVisible&&sponsor?<section className="ps-native-sponsor"><div className="ps-native-sponsor-card"><small>Sponsored · Paid placement</small><div className="ps-native-sponsor-mark"><Globe2 size={38}/></div><strong>{sponsor.name}</strong><h2>{sponsor.headline}</h2><p>{sponsor.description}</p><a href={sponsor.url} target="_blank" rel="noopener noreferrer" className="ps-social-primary">{sponsor.cta} <ExternalLink size={17}/></a><button type="button" onClick={()=>setSponsorOpen(false)}>Skip sponsorship →</button></div></section>:<div className="ps-reel-stage" onWheel={e=>{if(Math.abs(e.deltaY)<15||Date.now()-wheel.current<500)return;wheel.current=Date.now();navigate(e.deltaY>0?1:-1);}} onTouchStart={e=>{touch.current=e.touches[0]?.clientY;}} onTouchEnd={e=>{const start=touch.current;touch.current=undefined;if(start===undefined||!e.changedTouches[0])return;const delta=start-e.changedTouches[0].clientY;if(Math.abs(delta)>60)navigate(delta>0?1:-1);}}>
      {!item?<div className="ps-reel-note"><Clapperboard size={42}/><strong>No matching reels</strong><p>Try a different search or category.</p></div>:frame?.url&&!playError?<video ref={video} key={item.id} src={frame.url} muted={muted} playsInline preload="auto" disablePictureInPicture controlsList="nodownload noremoteplayback" onContextMenu={e=>e.preventDefault()} onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onTimeUpdate={()=>{const el=video.current;if(el&&Number.isFinite(el.duration)&&el.duration>0)setPosition(el.currentTime/el.duration*100);}} onEnded={()=>{setEnded(true);setPlaying(false);}} onError={()=>setPlayError(true)} onClick={togglePlayback}/>:frame?.error||playError?<div className="ps-reel-note" role="status"><p>{frame?.error||'This reel could not play.'}</p><button type="button" onClick={()=>{setPlayError(false);reels.retry(item.id);}}>Retry reel</button></div>:<div className="ps-reel-note" role="status"><span className="ps-reel-spinner"/><strong>Preparing reel</strong><progress aria-label="Reel buffering" max={100} value={frame?.progress||0}/><span>{frame?.progress||0}%</span></div>}
    </div>}
    {item&&!sponsorVisible&&<footer className="ps-reel-bottom">
      <div className="ps-reel-information"><span className="ps-reel-category">{item.category}</span><strong>{item.displayName}</strong>{item.caption&&<p>{item.caption}</p>}</div>
      <progress className="ps-reel-playback" aria-label="Reel playback progress" max={100} value={position}/>
      <div className="ps-reel-toolbar"><button type="button" aria-label="Restart reel" disabled={!frame?.url} onClick={()=>{if(video.current){video.current.currentTime=0;setEnded(false);void video.current.play().catch(()=>{});}}}><RotateCcw size={20}/></button><button type="button" aria-label="Previous reel" disabled={index===0} onClick={()=>navigate(-1)}><ArrowUp size={22}/></button><button type="button" aria-label={playing?'Pause reel':'Play reel'} disabled={!frame?.url} onClick={togglePlayback}>{playing?<Pause size={22}/>:<Play size={22}/>}</button><button type="button" aria-label={muted?'Unmute reel':'Mute reel'} onClick={()=>{setMuted(v=>!v);if(video.current)video.current.muted=!muted;}}>{muted?<VolumeX size={22}/>:<Volume2 size={22}/>}</button><button type="button" aria-label="Next reel" disabled={!next&&!hasMore} onClick={()=>navigate(1)}><ArrowDown size={22}/></button><button type="button" aria-label="Change playback speed" disabled={!frame?.url} onClick={()=>setRate(r=>r===1?1.25:r===1.25?1.5:r===1.5?2:1)}>{rate}×</button></div>
      {ended&&<p role="status" className="ps-reel-end">{auto?(next?'Preparing next reel…':hasMore?'Loading more reels…':'You’ve reached the end.'):'Finished. Tap Play to replay or Next to continue.'}</p>}
    </footer>}
  </section>,document.body);
}
function ReelRow({item,onPlay,onRemove,disabled}:{item:ReelListing;onPlay:()=>void;onRemove?:()=>void;disabled?:boolean}){
  return <article className="ps-reel-row"><button className="ps-reel-playtile" onClick={onPlay} aria-label={'Watch '+(item.caption||item.category)+' by '+item.displayName}>{item.poster&&<img src={item.poster} alt=""/>}<span className="ps-reel-play-icon"><Play size={21}/></span><small>{formatDuration(item.duration)}</small></button><div className="ps-reel-row-copy"><span className="ps-reel-row-category">{item.category}</span><strong>{item.caption||item.category+' reel'}</strong><small>PAKSAP · {item.displayName} · {new Date(item.createdAt).toLocaleDateString()}</small></div>{onRemove&&<button className="ps-reel-small-icon" type="button" aria-label={'Remove reel '+item.id} disabled={disabled} onClick={onRemove}><Trash2 size={18}/></button>}</article>;
}
export function ReelPanel({reels,onBack,allowSponsors=false}:{reels:Reels;onBack:()=>void;allowSponsors?:boolean}){
  const [creating,setCreating]=useState(false),[settings,setSettings]=useState(false),[tab,setTab]=useState<'discover'|'mine'|'youtube'>('youtube');
  const [file,setFile]=useState<File>(),[category,setCategory]=useState<StatusCategory>('Entertainment'),[caption,setCaption]=useState(''),[error,setError]=useState(''),[privacyBusy,setPrivacyBusy]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  const youtubeAllowed=youtubeReelsAllowed(reels.ready,reels.online,reels.privacy.view);
  useEffect(()=>{reels.enter();return()=>reels.leave();},[reels.enter,reels.leave]);
  useEffect(()=>{setCreating(false);setSettings(false);setTab('youtube');setFile(undefined);setCaption('');setError('');},[reels.owner]);
  useEffect(()=>{if(reels.ready&&!youtubeAllowed)setTab(old=>old==='youtube'?'discover':old);},[youtubeAllowed,reels.ready,reels.owner]);
  const run=async(fn:()=>Promise<unknown>)=>{setError('');try{await fn();}catch(e){setError(e instanceof Error?e.message:'Reel operation failed.');}};
  const savePrivacy=(field:'audience'|'view',value:ReelAudience)=>void run(async()=>{setPrivacyBusy(true);try{await reels.updatePrivacy({[field]:value});}finally{setPrivacyBusy(false);}});
  return <main className="paksap-settings-scroll ps-reel-page flex-1 min-w-0"><div className="ps-reel-page-inner">
    <header className="ps-reel-page-header"><button type="button" className="ps-reel-small-icon" aria-label="Back to Updates" onClick={onBack}><ArrowLeft size={20}/></button><div><h1>Reels</h1></div><button type="button" className="ps-reel-small-icon" aria-label="Refresh reels" onClick={reels.reload} disabled={!reels.online}><RefreshCw size={20}/></button><button type="button" className="ps-social-primary" disabled={!reels.ready||reels.busy} onClick={()=>{setCreating(v=>!v);setSettings(false);}}><Plus size={18}/> Create</button></header>
    {!reels.online&&<div role="status" className="ps-offline-notice">Connect to the internet to watch or publish reels. Your reels stay encrypted on your device. Viewers need an online device holding the video.</div>}
    <div className="ps-reel-tabs" role="group" aria-label="Reel library"><button aria-pressed={tab==='discover'} onClick={()=>setTab('discover')}>Paksap</button><button aria-pressed={tab==='mine'} onClick={()=>setTab('mine')}>My reels <span>{reels.library.length}</span></button><button aria-pressed={tab==='youtube'} disabled={!youtubeAllowed} title={youtubeAllowed?'Watch reels':'Reels require internet and Everyone in viewing privacy'} onClick={()=>{setTab('youtube');setCreating(false);setSettings(false);}}>Shorts</button><button className="ps-reel-filter-button" aria-expanded={settings} onClick={()=>{setSettings(v=>!v);setCreating(false);}}><SlidersHorizontal size={18}/> Privacy</button></div>
    {settings&&<section className="ps-social-card"><h2 className="font-bold">Reel privacy</h2><p className="text-sm text-[var(--ps-muted)]">These settings apply only to reels, not statuses.</p><label className="ps-reel-form-label">Who can watch my reels<select aria-label="Reel audience" className="ps-status-input" value={reels.privacy.audience} disabled={privacyBusy||!reels.ready||!reels.online} onChange={e=>savePrivacy('audience',e.target.value as ReelAudience)}><option value="everyone">Everyone</option><option value="contacts">My contacts</option><option value="nobody">No one</option></select></label><label className="ps-reel-form-label">Whose reels can I see<select aria-label="Reel viewing privacy" className="ps-status-input" value={reels.privacy.view} disabled={privacyBusy||!reels.ready||!reels.online} onChange={e=>savePrivacy('view',e.target.value as ReelAudience)}><option value="everyone">Everyone</option><option value="contacts">My contacts</option><option value="nobody">No one</option></select></label></section>}
    {creating&&<section className="ps-social-card"><div className="flex items-center justify-between"><h2 className="font-bold text-lg">New reel</h2><button type="button" className="ps-reel-small-icon" aria-label="Cancel upload" disabled={reels.busy} onClick={()=>setCreating(false)}><X size={20}/></button></div><form className="grid gap-3" onSubmit={e=>{e.preventDefault();if(file)void run(async()=>{await reels.publish(file,category,caption);setCreating(false);setFile(undefined);setCaption('');setTab('mine');});}}>
      <label className="ps-reel-form-label">Video (up to 60 seconds · 20 MB)<span className="ps-reel-upload"><CloudUpload size={27}/><span>{file?file.name:'Choose a video from your device'}</span><input type="file" ref={input} aria-label="Choose reel video" accept="video/mp4,video/webm,video/quicktime,video/ogg,video/x-m4v" disabled={reels.busy} onChange={e=>{const f=e.target.files?.[0];if(f&&f.size>REEL_MAX_BYTES){setFile(undefined);setError('Choose a video up to 20 MB.');e.target.value='';}else{setFile(f);setError('');}}}/></span></label>
      <label className="ps-reel-form-label">Category<select aria-label="Reel category" className="ps-status-input" value={category} onChange={e=>setCategory(e.target.value as StatusCategory)}>{STATUS_CATEGORIES.map(c=><option key={c}>{c}</option>)}</select></label>
      <label className="ps-reel-form-label">Caption<textarea aria-label="Reel caption" placeholder="Describe your video so others can find it" className="ps-status-input" rows={3} maxLength={300} value={caption} onChange={e=>setCaption(e.target.value)}/></label>
      <p className="text-xs text-[var(--ps-muted)]">Share videos you have permission to distribute. This video stays encrypted on your device; permitted viewers can stream it after three continuous minutes online.</p>
      {reels.progress!==undefined&&<progress aria-label="Publishing reel" max={100} value={reels.progress}/>}
      <button type="submit" className="ps-social-primary" disabled={!file||reels.busy}>{reels.busy?'Publishing…':'Publish reel'}</button>
    </form></section>}
    {(error||reels.error)&&<p role="alert" className="ps-reel-error">{error||reels.error}</p>}{reels.notice&&<p role="status" className="ps-reel-success">{reels.notice}</p>}
    {tab==='youtube'&&youtubeAllowed?<YouTubeReels onClose={()=>setTab('discover')}/>:tab==='youtube'&&!reels.ready?<div className="ps-reel-empty" role="status">Opening Reels…</div>:tab!=='mine'?<section className="ps-reel-discover">
      <div className="ps-reel-search"><Search size={20}/><input type="search" aria-label="Search reels" placeholder="Search captions, creators or topics" maxLength={100} value={reels.query} onChange={e=>reels.setQuery(e.target.value)}/>{reels.query&&<button type="button" className="ps-reel-small-icon" aria-label="Clear reel search" onClick={()=>reels.setQuery('')}><X size={17}/></button>}</div>
      <div className="ps-reel-categories" aria-label="Filter reels by category"><button aria-pressed={!reels.category} onClick={()=>reels.setCategory('')}>All</button>{STATUS_CATEGORIES.map(c=><button key={c} aria-pressed={reels.category===c} onClick={()=>reels.setCategory(c)}>{c}</button>)}</div>
      <div className="ps-reel-list-head"><h2>{reels.query.trim()||reels.category?'Search results':'Discover reels'}</h2><button className="ps-social-primary" disabled={!reels.results.length||!reels.online} onClick={()=>reels.openViewer()}><Play size={17}/> Watch reels</button></div>
      {reels.privacy.view==='nobody'?<div className="ps-reel-empty"><Clapperboard size={32}/><strong>Reels are hidden</strong><p>Change your Reel viewing privacy to discover videos.</p></div>:reels.loading&&!reels.results.length?<div className="ps-reel-empty" role="status">Searching reels…</div>:reels.results.length?<div className="ps-reel-list">{reels.results.map(item=><ReelRow key={item.id} item={item} onPlay={()=>reels.openViewer(item.id)}/>)}</div>:<div className="ps-reel-empty"><Search size={30}/><strong>{reels.query||reels.category?'No matching reels':'No reels to show yet'}</strong><p>{reels.query||reels.category?'Try another topic or clear the category.':'New reels from permitted creators will appear here.'}</p></div>}
      {reels.hasMore&&<button className="ps-social-secondary" disabled={reels.loading} onClick={reels.more}>{reels.loading?'Loading…':'Load more'} <ChevronDown size={16}/></button>}
    </section>:<section className="ps-reel-discover"><div className="ps-reel-list-head"><h2>My reels</h2><small>{reels.library.length} published</small></div>{reels.library.length?<div className="ps-reel-list">{reels.library.map(item=><ReelRow key={item.id} item={item} onPlay={()=>reels.openViewer(item.id)} disabled={reels.busy} onRemove={()=>{if(confirm('Remove this reel from the PAKSAP library?'))void run(()=>reels.remove(item.id));}}/>)}</div>:<div className="ps-reel-empty"><Clapperboard size={34}/><strong>No published reels</strong><p>Create a reel to start your library.</p></div>}

    </section>}
  </div>{reels.open&&<ReelViewer reels={reels} allowSponsors={allowSponsors}/>}</main>;
}
