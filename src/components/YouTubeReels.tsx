import {useEffect,useRef,useState} from 'react';
import {STARTER_SHORTS,youtubeIds,youtubeEmbedUrl} from '../services/youtubeReels';

type Player={mute:()=>void;playVideo:()=>void;pauseVideo:()=>void;destroy:()=>void};
type PlayerEvent={target:Player;data:number};
type YouTubeApi={Player:new (iframe:HTMLIFrameElement,config:{events:{onReady:(e:PlayerEvent)=>void;onStateChange:(e:PlayerEvent)=>void;onError:(e:PlayerEvent)=>void;onAutoplayBlocked:()=>void}})=>Player};
function getApi(){return (window as Window & {YT?:YouTubeApi}).YT;}
let apiPromise:Promise<YouTubeApi>|undefined;
function loadPlayerApi():Promise<YouTubeApi>{
  const existing=getApi();if(existing?.Player)return Promise.resolve(existing);
  if(apiPromise)return apiPromise;
  apiPromise=new Promise<YouTubeApi>((resolve,reject)=>{
    let script=document.querySelector<HTMLScriptElement>('script[src="https://www.youtube.com/iframe_api"]');
    if(!script){script=document.createElement('script');script.src='https://www.youtube.com/iframe_api';script.async=true;document.head.appendChild(script);}
    const started=Date.now();
    const timer=window.setInterval(()=>{
      const api=getApi();
      if(api?.Player){clearInterval(timer);resolve(api);}
      else if(Date.now()-started>12000){clearInterval(timer);script?.remove();reject(Error('YouTube player unavailable.'));}
    },100);
  }).catch(error=>{apiPromise=undefined;throw error;});
  return apiPromise;
}

function YouTubeVideo({id,onEnded}:{id:string;onEnded:()=>void}){
  const host=useRef<HTMLDivElement>(null);
  const ended=useRef(onEnded);ended.current=onEnded;
  const [message,setMessage]=useState('Loading YouTube…');
  useEffect(()=>{
    let cancelled=false,player:Player|undefined;
    const element=host.current;if(!element)return;
    const iframe=document.createElement('iframe');
    iframe.title='YouTube reel';
    iframe.src=youtubeEmbedUrl(id,location.origin);
    iframe.allow='autoplay; encrypted-media; picture-in-picture; fullscreen';
    iframe.allowFullscreen=true;
    // Paksap otherwise uses no-referrer; YouTube requires client identity.
    iframe.referrerPolicy='strict-origin-when-cross-origin';
    iframe.style.cssText='display:block;border:0;width:100%;height:100%;min-height:200px';
    element.appendChild(iframe);
    const visibility=()=>{if(document.hidden)player?.pauseVideo();};
    document.addEventListener('visibilitychange',visibility);
    void loadPlayerApi().then(api=>{
      if(cancelled)return;
      player=new api.Player(iframe,{events:{
        onReady:e=>{if(cancelled)return;setMessage('');e.target.mute();if(!document.hidden)e.target.playVideo();},
        onStateChange:e=>{if(!cancelled&&e.data===0)ended.current();},
        onError:()=>{if(!cancelled)setMessage('This reel is unavailable for embedded playback. Try Next or open it on YouTube.');},
        onAutoplayBlocked:()=>{if(!cancelled)setMessage('Tap Play in the YouTube player to start.');}
      }});
    }).catch(()=>{if(!cancelled)setMessage('Automatic playback is unavailable. Use the player controls or open YouTube.');});
    return()=>{cancelled=true;document.removeEventListener('visibilitychange',visibility);try{player?.destroy();}finally{iframe.remove();element.replaceChildren();}};
  },[id]);
  return <><div ref={host} style={{flex:1,minHeight:200,width:'100%',maxWidth:560,alignSelf:'center'}}/>{message&&<p role="status" style={{padding:'4px 14px',fontSize:12}}>{message}</p>}</>;
}

export function YouTubeReels({auto}:{auto:boolean}){
  const [ids,setIds]=useState<string[]>([]),[index,setIndex]=useState(0),[source,setSource]=useState(''),[loading,setLoading]=useState(true);
  useEffect(()=>{
    const controller=new AbortController();
    void fetch('/api/reels/youtube',{signal:controller.signal,cache:'no-store'}).then(async response=>{
      if(!response.ok)throw Error('Reels unavailable');
      const data=await response.json(),videos=youtubeIds(data.ids);
      if(!videos.length)throw Error('No reels');
      if(!controller.signal.aborted){setIds(videos);setSource(data.source==='search'?'YouTube short-video results':'Starter selection');}
    }).catch(()=>{if(!controller.signal.aborted){setIds(STARTER_SHORTS);setSource('Starter selection');}}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[]);
  const id=ids[index],next=()=>setIndex(value=>Math.min(value+1,ids.length));
  const swipe=useRef<number|null>(null);
  // Swipe only on our footer, never intercept gestures or controls in the
  // YouTube player itself.
  return <div style={{flex:1,minHeight:0,display:'flex',flexDirection:'column',overflowY:'auto'}}>
    {id?<YouTubeVideo key={id} id={id} onEnded={()=>{if(auto)next();}}/>:<div style={{flex:1,display:'grid',placeContent:'center',textAlign:'center',padding:20,gap:10}}><strong>{loading?'Loading YouTube reels…':'You’re caught up'}</strong>{!loading&&<button className="ps-social-secondary" onClick={()=>setIndex(0)}>Watch again</button>}</div>}
    <footer style={{background:'#101318',padding:'10px 14px',display:'grid',gap:8}} onTouchStart={e=>{swipe.current=e.touches[0]?.clientY??null;}} onTouchEnd={e=>{if(swipe.current!==null&&swipe.current-(e.changedTouches[0]?.clientY??swipe.current)>65)next();swipe.current=null;}}>
      <small style={{color:'#b7c2d0'}}>{source} {id?'· '+(index+1)+' / '+ids.length:''}</small>
      <div className="flex flex-wrap gap-2 items-center">
        <a className="ps-social-secondary" href={id?'https://www.youtube.com/shorts/'+id:'https://www.youtube.com/shorts/'} target="_blank" rel="noopener noreferrer">Open on YouTube</a>
        <a className="ps-social-secondary" href="https://www.youtube.com/shorts/" target="_blank" rel="noopener noreferrer">Browse Shorts</a>
        <button className="ps-social-primary ml-auto" onClick={next} disabled={!id}>Next ↓</button>
      </div>
    </footer>
  </div>;
}
