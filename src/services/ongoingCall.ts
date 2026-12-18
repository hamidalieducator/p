type OngoingBridge={start:(id:string,video:boolean,camera:boolean,mic:boolean)=>void;stop:(id:string)=>void;supported:()=>boolean;background:()=>void;pictureInPicture:()=>void};
const bridge=()=>typeof window==='undefined'?undefined:(window as Window&{PaksapOngoingCall?:OngoingBridge}).PaksapOngoingCall;
const desktop=()=>typeof window==='undefined'?undefined:(window as Window&{chrome?:{webview?:{postMessage:(data:unknown)=>void}}}).chrome?.webview;
export function startOngoingCall(id:string,video:boolean,camera:boolean,mic:boolean){try{bridge()?.start(id,video,camera,mic);desktop()?.postMessage({type:'paksap:ongoing-call',active:true,id});}catch{}}
export function stopOngoingCall(id:string){try{bridge()?.stop(id);desktop()?.postMessage({type:'paksap:ongoing-call',active:false,id});}catch{}}
export function backgroundNativeCall(){try{const native=bridge();if(native){native.background();return true;}const pc=desktop();if(pc){pc.postMessage({type:'paksap:background-call'});return true;}}catch{}return false;}
type WebkitVideo=HTMLVideoElement&{webkitSupportsPresentationMode?:(mode:string)=>boolean;webkitSetPresentationMode?:(mode:string)=>void;webkitPresentationMode?:string};
export async function toggleFloatingVideo(video:HTMLVideoElement|null):Promise<'native'|'browser'|'in-app'>{
  try{const native=bridge();if(native?.supported()){native.pictureInPicture();return 'native';}}catch{}
  if(video){
    try{if(document.pictureInPictureElement){await document.exitPictureInPicture();return 'browser';}
      if(typeof video.requestPictureInPicture==='function'&&document.pictureInPictureEnabled){await video.requestPictureInPicture();return 'browser';}}catch{}
    const legacy=video as WebkitVideo;
    try{if(legacy.webkitSupportsPresentationMode?.('picture-in-picture')&&legacy.webkitSetPresentationMode){legacy.webkitSetPresentationMode(legacy.webkitPresentationMode==='picture-in-picture'?'inline':'picture-in-picture');return 'browser';}}catch{}
  }
  return 'in-app';
}
