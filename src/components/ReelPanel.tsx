import React,{useEffect,useRef,useState} from 'react';
import {ArrowDown,ArrowUp,Clapperboard,Volume2,VolumeX,X} from 'lucide-react';
import {createPortal} from 'react-dom';
import {STATUS_CATEGORIES,REEL_MAX_BYTES,type StatusCategory} from '../services/reels';
import type {Reels} from '../hooks/useReels';
function ReelViewer({reels}:{reels:Reels}){
  const [uid,setUid]=useState(''),[auto,setAuto]=useState(true),[muted,setMuted]=useState(true),[ended,setEnded]=useState(false),[playError,setPlayError]=useState(false);
  const previousIndex=useRef(0),touch=useRef<number|undefined>(undefined),wheel=useRef(0),video=useRef<HTMLVideoElement>(null),closeButton=useRef<HTMLButtonElement>(null);
  const found=reels.authors.findIndex(a=>a.uid===uid);
  const index=found>=0?found:Math.min(previousIndex.current,Math.max(0,reels.authors.length-1));
  const author=reels.authors[index],next=reels.authors[index+1],frame=author&&reels.frames[author.uid]?.revision===author.revision?reels.frames[author.uid]:undefined;
  const nextFrame=next&&reels.frames[next.uid]?.revision===next.revision?reels.frames[next.uid]:undefined;
  const revisionKey=author?author.uid+':'+author.revision:'';
  const navigate=(step:number)=>{const n=index+step;if(n>=0&&n<reels.authors.length){previousIndex.current=n;setUid(reels.authors[n].uid);setEnded(false);setPlayError(false);}else if(step>0)reels.more();};
  useEffect(()=>{closeButton.current?.focus();const previous=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=previous;reels.close();};},[reels.close]);
  useEffect(()=>{if(author){previousIndex.current=index;if(uid!==author.uid)setUid(author.uid);}else if(reels.hasMore)reels.more();},[author?.uid,uid,index,reels.hasMore,reels.more]);
  useEffect(()=>{setEnded(false);setPlayError(false);},[revisionKey]);
  useEffect(()=>{reels.want([author?.uid,next?.uid].filter((x):x is string=>!!x));},[author?.uid,author?.revision,next?.uid,next?.revision,reels.want]);
  useEffect(()=>{if(index>=reels.authors.length-3&&reels.hasMore)reels.more();},[index,reels.authors.length,reels.hasMore,reels.more]);
  useEffect(()=>{if(auto&&(ended||frame?.error||playError)&&nextFrame?.url)navigate(1);},[auto,ended,frame?.error,playError,nextFrame?.url]);
  useEffect(()=>{const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();reels.close();}else if(e.key==='ArrowDown'){e.preventDefault();navigate(1);}else if(e.key==='ArrowUp'){e.preventDefault();navigate(-1);}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[index,reels.authors,reels.close]);
  useEffect(()=>{const el=video.current;if(!el||!frame?.url)return;void el.play().catch(()=>{if(video.current!==el)return;el.muted=true;setMuted(true);void el.play().catch(()=>{if(video.current===el)setPlayError(true);});});},[frame?.url]);
  const play=()=>{if(video.current){setPlayError(false);setEnded(false);void video.current.play().catch(()=>setPlayError(true));}};
  return createPortal(<section role="dialog" aria-modal="true" aria-label="Reels full screen" className="ps-reel-viewer" onWheel={e=>{if(Math.abs(e.deltaY)<15||Date.now()-wheel.current<500)return;wheel.current=Date.now();navigate(e.deltaY>0?1:-1);}} onTouchStart={e=>{touch.current=e.touches[0]?.clientY;}} onTouchEnd={e=>{const start=touch.current;touch.current=undefined;if(start===undefined)return;const delta=start-e.changedTouches[0].clientY;if(Math.abs(delta)>60)navigate(delta>0?1:-1);}}>
    <header className="ps-reel-top"><button ref={closeButton} type="button" aria-label="Close reels" onClick={reels.close}><X size={25}/></button><strong>Reels</strong><div className="ps-reel-modes" role="group" aria-label="Reel playback mode"><button type="button" aria-pressed={auto} onClick={()=>setAuto(true)}>Auto</button><button type="button" aria-pressed={!auto} onClick={()=>setAuto(false)}>Manual</button></div></header>
    <div className="ps-reel-stage">
      {!reels.online?<div className="ps-reel-note">You're offline. Connect to watch live reels.</div>:!reels.canView?<div className="ps-reel-note">Your Updates viewing privacy is set to No one.</div>:!author?<div className="ps-reel-note"><Clapperboard size={42}/><strong>No online reels yet</strong><p>Reels appear when an allowed creator has been online for at least 3 minutes. Checking for available reels…</p></div>:frame?.url&&!playError?<video ref={video} key={revisionKey} src={frame.url} autoPlay muted={muted} playsInline preload="auto" disablePictureInPicture controlsList="nodownload noremoteplayback" onContextMenu={e=>e.preventDefault()} onEnded={()=>setEnded(true)} onError={()=>setPlayError(true)} onClick={()=>{if(video.current?.paused)play();else video.current?.pause();}}/>:frame?.error||playError?<div className="ps-reel-note"><p>{frame?.error||'This reel could not play.'}</p><button type="button" onClick={()=>{setPlayError(false);reels.retry(author.uid);}}>Retry reel</button></div>:<div className="ps-reel-note" role="status"><span className="ps-reel-spinner"/><strong>Preparing reel</strong><progress aria-label="Reel buffering" max={100} value={frame?.progress||0}/><span>{frame?.progress||0}% · waiting for complete video</span></div>}
      {author&&<><div className="ps-reel-actions"><button type="button" aria-label="Previous reel" disabled={index===0} onClick={()=>navigate(-1)}><ArrowUp size={23}/></button><button type="button" aria-label="Next reel" disabled={!next&&!reels.hasMore} onClick={()=>navigate(1)}><ArrowDown size={23}/></button><button type="button" aria-label={muted?'Unmute reel':'Mute reel'} onClick={()=>{setMuted(v=>!v);if(video.current)video.current.muted=!muted;}}>{muted?<VolumeX size={23}/>:<Volume2 size={23}/>}</button></div><footer className="ps-reel-caption"><strong>{author.displayName}</strong><small>{frame?.category||'Reel'} · Online</small>{frame?.caption&&<p>{frame.caption}</p>}{ended&&<div role="status">{auto?(next?'Preparing next reel…':'Waiting for another online reel…'):'Reel finished. Swipe or tap Next.'}<button type="button" onClick={()=>{if(video.current){video.current.currentTime=0;play();}}}>Replay</button></div>}</footer></>}
    </div>
  </section>,document.body);
}
export function ReelPanel({reels}:{reels:Reels}){
  const [creating,setCreating]=useState(false),[file,setFile]=useState<File>(),[category,setCategory]=useState<StatusCategory>('Entertainment'),[caption,setCaption]=useState(''),[error,setError]=useState('');
  const input=useRef<HTMLInputElement>(null);
  const run=async(fn:()=>Promise<unknown>)=>{setError('');try{await fn();}catch(e){setError(e instanceof Error?e.message:'Could not save reel.');}};
  return <section className="ps-social-card"><div className="flex items-center gap-3"><Clapperboard size={25}/><div className="flex-1"><h2 className="font-bold text-lg">Reels</h2><p className="text-sm text-[var(--ps-muted)]">Watch short videos from online creators. Videos are buffered temporarily, not saved to your device.</p></div></div>
    <div className="flex flex-wrap gap-2"><button type="button" className="ps-social-primary" disabled={!reels.ready||!reels.canView} onClick={reels.openViewer}>Watch reels</button><button type="button" className="ps-social-secondary" disabled={!reels.ready} onClick={()=>setCreating(x=>!x)}>{creating?'Cancel':reels.own?'Replace my reel':'Create reel'}</button></div>
    {reels.own&&<div className="flex flex-wrap items-center gap-2"><span className="text-sm flex-1">{reels.own.category} · {Math.round(reels.own.duration)} seconds · {reels.policy.audience==='nobody'?'Private':'Available only while online'}</span><button type="button" className="ps-social-secondary" disabled={reels.busy} onClick={()=>void run(reels.remove)}>Remove reel</button></div>}
    {!reels.canView&&<p className="text-sm text-[var(--ps-muted)]">Change your Updates viewing privacy to watch reels.</p>}
    {creating&&<form className="grid gap-3" onSubmit={e=>{e.preventDefault();if(file)void run(async()=>{await reels.publish(file,category,caption);setCreating(false);setFile(undefined);setCaption('');if(input.current)input.current.value='';});}}>
      <label className="grid gap-1 text-sm font-semibold">Reel category<select className="ps-status-input" value={category} onChange={e=>setCategory(e.target.value as StatusCategory)}>{STATUS_CATEGORIES.map(c=><option key={c}>{c}</option>)}</select></label>
      <label className="grid gap-1 text-sm font-semibold">Video (up to 60 seconds, 20 MB)<input type="file" ref={input} accept="video/mp4,video/webm,video/quicktime,video/ogg,video/x-m4v" disabled={reels.busy} onChange={e=>{const selected=e.target.files?.[0];if(selected&&selected.size>REEL_MAX_BYTES){setError('Choose a video up to 20 MB.');setFile(undefined);e.target.value='';}else{setError('');setFile(selected);}}}/></label>
      <textarea aria-label="Reel caption" placeholder="Optional caption" className="ps-status-input" maxLength={300} rows={2} value={caption} onChange={e=>setCaption(e.target.value)}/>
      {reels.progress!==undefined&&<progress aria-label="Preparing encrypted reel" max={100} value={reels.progress}/>}
      <button type="submit" className="ps-social-primary" disabled={!file||reels.busy||!reels.ready}>{reels.busy?'Preparing…':'Publish reel'}</button>
    </form>}
    {(error||reels.notice)&&<p role="status" className="text-sm text-[var(--ps-muted)]">{error||reels.notice}</p>}
    {reels.open&&<ReelViewer reels={reels}/>}
  </section>;
}
