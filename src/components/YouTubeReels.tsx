import {useEffect,useRef,useState} from 'react';
import {useAppBackLayer} from '../hooks/useAppBackLayer';
import {ArrowLeft,Clapperboard,Maximize,Minimize,Play} from 'lucide-react';
import {REELS_PAGE_SIZE,STARTER_SHORTS} from '../services/youtubeReels';

export function YouTubeReels({onClose}:{onClose:()=>void}){
  const [full,setFull]=useState(true),[error,setError]=useState('');
  const nativeWindow=window as Window&{PaksapReels?:{open:()=>boolean;discover?:(theme:string)=>boolean},PaksapYouTube?:{open:(ids:string)=>boolean}};
  const live=nativeWindow.PaksapReels,bridge=nativeWindow.PaksapYouTube;
  const [nativeOpen,setNativeOpen]=useState(false);
  const close=useRef(onClose);close.current=onClose;
  const theme=useRef(document.documentElement.getAttribute('data-paksap-theme')==='light'?'light':'dark');
  
  const openNative=(discovery=false)=>{
    try{
      const opened=discovery&&live?.discover?live.discover(theme.current):live?live.open():bridge?.open(STARTER_SHORTS.slice(0,REELS_PAGE_SIZE).join(','));
      if(!opened)throw Error('Unavailable');
      setNativeOpen(true);setError('');
    }catch{setError('Could not open the native player. Try again or use the updated app.');}
  };
  useEffect(()=>{
    const handler=()=>setNativeOpen(false);
    window.addEventListener('paksap:reels-closed',handler);
    return()=>window.removeEventListener('paksap:reels-closed',handler);
  },[]);
  useAppBackLayer(full&&!nativeOpen,120,()=>{close.current();return true;});
  useEffect(()=>{
    if(!full)return;
    const old=document.body.style.overflow;document.body.style.overflow='hidden';
    return()=>{document.body.style.overflow=old;};
  },[full]);
  return <section role={full?'dialog':undefined} aria-modal={full||undefined} aria-label="Public video reels" className={full?'ps-reels-public ps-reels-public-full':'ps-reels-public'}>
    <header className="ps-reels-public-header">
      <button type="button" className="ps-reel-small-icon" onClick={onClose} aria-label="Back to Paksap reels"><ArrowLeft size={20}/></button>
      <div className="ps-reels-public-heading"><Clapperboard size={22}/><strong>Reels</strong></div>
      {(live||bridge)&&<button type="button" className="ps-reel-small-icon ps-reels-public-live" title="Open the official live Shorts feed" onClick={nativeOpen?()=>setNativeOpen(false):()=>openNative(false)}><Play size={16}/>{nativeOpen?'Return':'Live feed'}</button>}
      <button type="button" className="ps-reel-small-icon" onClick={()=>setFull(v=>!v)} aria-label={full?'Exit full screen':'Full screen'}>{full?<Minimize size={20}/>:<Maximize size={20}/>}</button>
    </header>
    {error&&<p role="alert" className="ps-reel-error">{error}</p>}
    {nativeOpen?<div className="ps-reel-empty"><Clapperboard size={32}/><strong>Live Shorts feed open</strong><p>Close the native player to return to Paksap discovery.</p><button className="ps-social-secondary" onClick={()=>setNativeOpen(false)}>Return to discovery</button></div>:(live||bridge)?<div className="ps-reel-empty ps-native-discovery"><Clapperboard size={48}/><strong>Explore public reels</strong><p>Videos play in an isolated window, separate from your Paksap messages and account.</p>{live?.discover&&<button className="ps-social-primary" onClick={()=>openNative(true)}>Search &amp; watch reels</button>}<button className="ps-social-secondary" onClick={()=>openNative(false)}>Open live Shorts feed</button>{!live?.discover&&<small>Install the updated Paksap app to use in-app topic search on this device.</small>}</div>:<iframe title="Search and watch YouTube reels" src={'/youtube-player.html?theme='+theme.current} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin"/>}
  </section>;
}
