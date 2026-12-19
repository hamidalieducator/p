import {useConnectivity} from '../hooks/useConnectivity';
import {useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {ExternalLink,MapPin,X} from './PaksapIcons';
import {googleMapsEmbedUrl,mapsUrl,type GeoFix} from '../services/socialProtocol';
import {useAppBackLayer} from '../hooks/useAppBackLayer';

type MapPoint={fix:GeoFix;title:string};
type NativeMaps={open:(id:string,lat:number,lng:number)=>boolean;update:(id:string,lat:number,lng:number)=>boolean;close:(id:string)=>void};
const nativeMaps=()=>(window as Window&{PaksapMaps?:NativeMaps}).PaksapMaps;
const key=import.meta.env.VITE_GOOGLE_MAPS_EMBED_KEY||'';
export function GoogleLocationMap({fix,title,live,comparison,onClose}:{fix:GeoFix;title:string;live:boolean;comparison?:MapPoint;onClose:()=>void}){
  const online=useConnectivity();
  const dialog=useRef<HTMLDialogElement>(null),closeRef=useRef(onClose);closeRef.current=onClose;
  const headingId=useId(),mapId=useRef(crypto.randomUUID());
  const [which,setWhich]=useState<'contact'|'own'>('contact'),[attempt,setAttempt]=useState(0),[state,setState]=useState<'loading'|'loaded'|'timeout'>('loading');
  const [native,setNative]=useState(()=>navigator.onLine&&!!nativeMaps());
  const point=which==='own'&&comparison?comparison:{fix,title};
  const url=googleMapsEmbedUrl(point.fix,key),external=mapsUrl(point.fix);
  const [openedUrl,setOpenedUrl]=useState(url);
  // A new timestamp alone is not movement. Keep the same interactive iframe
  // when coordinates haven't changed so zoom and pan don't reset on each fix.
  useEffect(()=>{if(openedUrl!==url){setOpenedUrl(url);setState('loading');}},[url,openedUrl]);
  useAppBackLayer(true,500,()=>{closeRef.current();return true;});
  useEffect(()=>{
    const element=dialog.current;if(element&&!element.open)element.showModal();
    const bridge=nativeMaps(),id=mapId.current;
    if(bridge&&navigator.onLine){try{setNative(bridge.open(id,fix.latitude,fix.longitude)===true);}catch{setNative(false);}}
    const closed=(event:Event)=>{if((event as CustomEvent).detail===id)closeRef.current();};
    window.addEventListener('paksap:map-closed',closed);
    return()=>{window.removeEventListener('paksap:map-closed',closed);try{bridge?.close(id);}catch{}if(element?.open)element.close();};
  },[]);
  useEffect(()=>{if(native)try{nativeMaps()?.update(mapId.current,point.fix.latitude,point.fix.longitude);}catch{}},[native,point.fix.latitude,point.fix.longitude]);
  useEffect(()=>{
    if(native||state!=='loading')return;
    const timer=window.setTimeout(()=>setState('timeout'),12000);return()=>clearTimeout(timer);
  },[native,state,openedUrl,attempt]);
  return createPortal(<dialog ref={dialog} className="ps-google-map-dialog" aria-labelledby={headingId} onCancel={event=>{event.preventDefault();onClose();}} onClick={event=>{event.stopPropagation();if(event.target===event.currentTarget)onClose();}}>
    <div className="ps-google-map-shell">
      <header className="ps-google-map-header"><span className="ps-google-map-icon"><MapPin size={22}/></span><div className="min-w-0 flex-1"><h2 id={headingId}>{point.title}</h2><p>{live?'Live location':'Shared location'} · Google Maps</p></div><button type="button" className="ps-google-map-close" aria-label="Close Google Maps" onClick={onClose}><X size={23}/></button></header>
      {comparison&&<div className="ps-google-map-tabs" aria-label="Location to view"><button type="button" aria-pressed={which==='contact'} onClick={()=>setWhich('contact')}>Contact</button><button type="button" aria-pressed={which==='own'} onClick={()=>setWhich('own')}>You</button></div>}
      <div className="ps-google-map-details"><span>{point.fix.latitude.toFixed(6)}, {point.fix.longitude.toFixed(6)}</span><span>±{Math.round(point.fix.accuracy)} m</span></div>
      <div className="ps-google-map-frame">
        {!online?<div className="ps-google-map-native">Coordinates saved on this device. Connect to load Google Maps; live updates require internet.</div>:native?<div className="ps-google-map-native">Google Maps is open in Paksap.</div>:<iframe key={openedUrl+':'+attempt} title="Google Maps location" src={openedUrl} loading="eager" referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms" allowFullScreen onLoad={()=>setState('loaded')}/>}
        {online&&!native&&state==='loading'&&<div className="ps-google-map-loading" role="status"><span className="ps-map-spinner"/> Loading Google Maps…</div>}
      </div>
      <footer className="ps-google-map-footer"><p>{!online?'Offline · displayed coordinates are the saved fix, not a current live position.':state==='timeout'?'Google Maps is taking longer to load. Retry or open Google Maps directly.':'Google receives the displayed coordinates. If the map does not appear, reload it or open Google Maps.'}</p><div className="flex flex-wrap gap-2"><button type="button" className="ps-social-secondary" disabled={!online} onClick={()=>{setState('loading');setAttempt(n=>n+1);}}>Reload map</button><a className="ps-social-secondary" href={external} target="_blank" rel="noopener noreferrer"><ExternalLink size={15}/> Open Google Maps</a></div></footer>
    </div>
  </dialog>,document.body);
}
