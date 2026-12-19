import {useEffect,useRef,useState} from 'react';
import {useAppBackLayer} from '../hooks/useAppBackLayer';
import {ArrowLeft,Clapperboard} from 'lucide-react';
import {REELS_PAGE_SIZE,STARTER_SHORTS} from '../services/youtubeReels';

export function YouTubeReels({onClose}:{onClose:()=>void}){
  const [error,setError]=useState('');
  const nativeWindow=window as Window&{PaksapReels?:{open:()=>boolean;discover?:(theme:string)=>boolean},PaksapYouTube?:{open:(ids:string)=>boolean}};
  const live=nativeWindow.PaksapReels,bridge=nativeWindow.PaksapYouTube;
  const [nativeOpen,setNativeOpen]=useState(false);
  const launched=useRef(false);
  const [discoveryEnabled,setDiscoveryEnabled]=useState(false);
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
    const handler=()=>{setNativeOpen(false);};
    window.addEventListener('paksap:reels-closed',handler);
    return()=>window.removeEventListener('paksap:reels-closed',handler);
  },[]);
  // Opening the public Reels tab is itself the user's request to watch. Use
  // the dedicated isolated native search player on updated apps, or the
  // actual live Shorts page on older wrappers; never embed in a bridged view.
  useEffect(()=>{
    if(!(live||bridge)||launched.current)return;
    let cancelled=false;
    const choose=(enabled:boolean)=>{if(cancelled||launched.current)return;launched.current=true;setDiscoveryEnabled(enabled);openNative(enabled);};
    if(!live?.discover){choose(false);return;}
    // Without a configured API, open the actual live Shorts page rather
    // than forcing native users into a finite starter catalogue.
    fetch('/api/health',{cache:'no-store',signal:AbortSignal.timeout(4000)})
      .then(r=>r.ok?r.json():null).then(data=>choose(data?.capabilities?.reelsDiscovery===true)).catch(()=>choose(false));
    return()=>{cancelled=true;};
  },[live,bridge]);
  useAppBackLayer(!nativeOpen,120,()=>{close.current();return true;});
  useEffect(()=>{
    const old=document.body.style.overflow;document.body.style.overflow='hidden';
    return()=>{document.body.style.overflow=old;};
  },[]);
  return <section role="dialog" aria-modal="true" aria-label="Public Shorts" className="ps-reels-public ps-reels-public-full">
    <header className="ps-reels-public-header">
      <button type="button" className="ps-reel-small-icon" onClick={onClose} aria-label="Back to Paksap reels"><ArrowLeft size={20}/></button>
      <div className="ps-reels-public-heading"><Clapperboard size={22}/><strong>Reels</strong></div>
      {discoveryEnabled&&!nativeOpen&&<button type="button" className="ps-reel-small-icon ps-reels-public-live" onClick={()=>openNative(false)}>Live Shorts</button>}
    </header>
    {error&&<p role="alert" className="ps-reel-error">{error}</p>}
    {nativeOpen?<div className="ps-reel-empty"><strong>Shorts player open</strong><p>Close the player to return to Paksap.</p></div>:(live||bridge)?<div className="ps-reel-empty ps-native-discovery"><Clapperboard size={40}/><strong>Open Shorts</strong><button className="ps-social-primary" onClick={()=>openNative(discoveryEnabled)}>Watch Shorts</button></div>:<iframe title="Search and watch YouTube Shorts" src={'/youtube-player.html?theme='+theme.current} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin"/>}
  </section>;
}
