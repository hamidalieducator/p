import {useState} from 'react';
import {Clapperboard} from 'lucide-react';
import {LIVE_SHORTS_URL,hasNativeShorts,openNativeShorts,type NativeShortsHost} from '../services/liveShorts';

// The installed application opens the live feed in its own isolated browser.
// The website uses a top-level tab because the full Shorts site is not embeddable.
export function PublicReelsLink({allowed}:{allowed:boolean}){
  const [error,setError]=useState('');
  const host=window as unknown as NativeShortsHost;
  if(!allowed)return <button type="button" className="ps-social-primary" disabled title="Reels require internet and Everyone in Reel viewing privacy"><Clapperboard size={18}/> Reels</button>;
  if(hasNativeShorts(host))return <><button type="button" className="ps-social-primary" onClick={()=>{
    setError(openNativeShorts(host)?'':'Reels could not open inside Paksap. Please try again.');
  }}><Clapperboard size={18}/> Reels</button>{error&&<p className="ps-reel-error" role="alert">{error}</p>}</>;
  return <a className="ps-social-primary" href={LIVE_SHORTS_URL} target="_blank" rel="noopener noreferrer" title="Open Reels in a new browser tab"><Clapperboard size={18}/> Reels</a>;
}
