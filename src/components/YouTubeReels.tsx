import {useEffect,useRef,useState} from 'react';
import {useAppBackLayer} from '../hooks/useAppBackLayer';
import {Maximize,Minimize,Play} from 'lucide-react';
import {REELS_PAGE_SIZE,STARTER_SHORTS} from '../services/youtubeReels';

export function YouTubeReels({onClose}:{onClose:()=>void}){
  const ids=STARTER_SHORTS.slice(0,REELS_PAGE_SIZE);
  const [full,setFull]=useState(true),[error,setError]=useState('');
  const nativeWindow=window as Window&{PaksapReels?:{open:()=>boolean},PaksapYouTube?:{open:(ids:string)=>boolean}};
  const live=nativeWindow.PaksapReels,bridge=nativeWindow.PaksapYouTube;
  const close=useRef(onClose);close.current=onClose;
  const launched=useRef(false);
  useEffect(()=>{
    if(!live||launched.current)return;
    launched.current=true;
    try{if(!live.open())setError('Could not open reels. Please try again.');}catch{setError('Could not open reels. Please try again.');}
  },[live]);
  useEffect(()=>{
    if(!live)return;
    const handler=()=>close.current();
    window.addEventListener('paksap:reels-closed',handler);
    return()=>window.removeEventListener('paksap:reels-closed',handler);
  },[live]);
  useAppBackLayer(full&&!bridge&&!live,120,()=>{setFull(false);return true;});
  const openNative=()=>{try{if(!bridge?.open(ids.join(',')))setError('Could not open the player. Please try again.');}catch{setError('Could not open the player. Please try again.');}};
  // One persistent iframe; expanding does not reload the currently playing reel.
  const player=<section style={full?{position:'fixed',inset:0,zIndex:2147483000,paddingTop:'env(safe-area-inset-top)',paddingBottom:'env(safe-area-inset-bottom)',display:'flex',flexDirection:'column',background:'#080e18'}:{position:'relative',display:'flex',flexDirection:'column',height:'min(86dvh,900px)',minHeight:320,background:'#080e18',borderRadius:16,overflow:'hidden'}}>
    <div style={{display:'flex',justifyContent:'flex-end',padding:'6px 12px',background:'#111c2d'}}><button type="button" onClick={()=>setFull(v=>!v)} aria-label={full?'Exit full screen':'Full screen'} style={{display:'flex',alignItems:'center',gap:6,color:'white',padding:'8px 10px'}}>{full?<Minimize size={18}/>:<Maximize size={18}/>} {full?'Exit full screen':'Full screen'}</button></div>
    <iframe title="Reels" src={'/youtube-player.html#'+ids.join(',')} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" style={{width:'100%',flex:1,minHeight:0,border:0}}/>
  </section>;
  if(live)return <section className="ps-social-card">{error?<p role="alert">{error}</p>:<p role="status">Opening reels…</p>}<button type="button" className="ps-social-secondary" onClick={onClose}>Back</button></section>;
  return bridge?<section className="ps-social-card"><button type="button" className="ps-social-primary" onClick={openNative}><Play size={20}/> Watch reels full screen</button>{error&&<p role="alert">{error}</p>}</section>:player;
}
