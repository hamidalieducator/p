import {Clapperboard} from 'lucide-react';
import {LIVE_SHORTS_URL,openNativeShorts,type NativeShortsHost} from '../services/liveShorts';

// A genuine top-level navigation, not an embedded feed or video catalogue.
// A normal anchor opens synchronously on a user tap and is not pop-up blocked.
// Installed wrappers intercept that same tap to open their isolated browser.
export function PublicReelsLink({allowed,className='ps-social-primary',label='Watch Reels'}:{allowed:boolean;className?:string;label?:string}){
  if(!allowed)return <button type="button" className={className} disabled title="Public reels require internet and Everyone in Reel viewing privacy"><Clapperboard size={18}/> {label}</button>;
  return <a className={className} href={LIVE_SHORTS_URL} target="_blank" rel="noopener noreferrer"
    onClick={event=>{
      if(!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey&&openNativeShorts(window as unknown as NativeShortsHost))event.preventDefault();
    }}><Clapperboard size={18}/> {label}</a>;
}
