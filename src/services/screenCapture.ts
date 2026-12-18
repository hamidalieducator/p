/** Capture the user's chosen display locally. Never record or upload frames. */
interface AndroidScreenBridge {
  start(id:string):boolean;
  status(id:string):string;
  frame(id:string,lastSequence:number):string;
  stop(id:string):void;
}
type LegacyNavigator=Navigator&{getDisplayMedia?:(options?:DisplayMediaStreamOptions)=>Promise<MediaStream>};
type CaptureEnvironment={navigator?:LegacyNavigator;bridge?:AndroidScreenBridge;canvasCapture?:boolean};
const nativeBridge=()=>typeof window==='undefined'?undefined:(window as Window&{PaksapScreenCapture?:AndroidScreenBridge}).PaksapScreenCapture;
function defaultEnvironment():CaptureEnvironment{
  return {navigator:typeof navigator==='undefined'?undefined:navigator as LegacyNavigator,bridge:nativeBridge(),canvasCapture:typeof HTMLCanvasElement!=='undefined'&&typeof HTMLCanvasElement.prototype.captureStream==='function'};
}
export function screenCaptureKind(env:CaptureEnvironment=defaultEnvironment()):'android'|'browser'|'unavailable'{
  if(env.canvasCapture&&env.bridge&&typeof env.bridge.start==='function'&&typeof env.bridge.status==='function'&&typeof env.bridge.frame==='function'&&typeof env.bridge.stop==='function')return 'android';
  if(typeof env.navigator?.mediaDevices?.getDisplayMedia==='function'||typeof env.navigator?.getDisplayMedia==='function')return 'browser';
  return 'unavailable';
}
export function screenCaptureHelp(ua=typeof navigator==='undefined'?'':navigator.userAgent):string{
  if(/Android/i.test(ua))return 'This Android browser cannot capture the screen. Install or update the PAKSAP Android app to use native screen sharing. You can still receive shared screens here.';
  if(/iPhone|iPad|iPod/i.test(ua)||(typeof navigator!=='undefined'&&/Macintosh/.test(ua)&&navigator.maxTouchPoints>1))return 'This iPhone/iPad browser does not expose system screen capture. You can receive shared screens here or share from a supported computer.';
  return 'Screen capture is not available in this browser. Open PAKSAP in an updated desktop browser that supports screen sharing. You can still receive shared screens here.';
}
const cleanup=new WeakMap<MediaStream,()=>void>();
export function stopScreenCapture(stream:MediaStream|null|undefined){
  if(!stream)return;
  stream.getTracks().forEach(t=>{t.onended=null;});
  cleanup.get(stream)?.();cleanup.delete(stream);
  stream.getTracks().forEach(t=>t.stop());
}
const abortError=()=>new DOMException('Screen sharing cancelled.','AbortError');
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

/** Android's consent dialog is shown for every request. Pull only the latest
 * frame from the trusted native bridge at a bounded rate; no queue or disk.
 * Canvas turns the locally delivered frames into a regular WebRTC video track.
 */
async function androidCapture(bridge:AndroidScreenBridge,signal?:AbortSignal):Promise<MediaStream>{
  const id=crypto.randomUUID().replace(/-/g,'');
  if(signal?.aborted)throw abortError();
  if(!bridge.start(id))throw new Error('Could not open Android screen capture. Return to PAKSAP and try again.');
  let closed=false,seq=0,timer:ReturnType<typeof setTimeout>|undefined,stream:MediaStream|undefined;
  let frame:HTMLImageElement|undefined;
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{alpha:false});
  const close=()=>{
    if(closed)return;closed=true;clearTimeout(timer);signal?.removeEventListener('abort',close);window.removeEventListener('pagehide',close);
    try{bridge.stop(id);}catch{/* Native notification is an independent stop control. */}
    if(frame){frame.onload=null;frame.onerror=null;frame.src='';}
    if(stream){for(const track of stream.getTracks()){track.stop();track.dispatchEvent(new Event('ended'));}}
    canvas.width=1;canvas.height=1;
  };
  signal?.addEventListener('abort',close,{once:true});window.addEventListener('pagehide',close,{once:true});
  const render=async()=>{
    const packet=bridge.frame(id,seq);
    if(!packet)return false;
    const split=packet.indexOf(':'),number=Number(packet.slice(0,split)),base64=packet.slice(split+1);
    if(split<1||!Number.isSafeInteger(number)||number<=seq||base64.length>750_000||!base64)return false;
    const img=new Image();frame=img;
    img.src='data:image/jpeg;base64,'+base64;
    await img.decode();
    if(closed)return false;
    if(!img.naturalWidth||!img.naturalHeight||img.naturalWidth>1920||img.naturalHeight>1920)throw new Error('Unexpected screen frame dimensions.');
    if(canvas.width!==img.naturalWidth||canvas.height!==img.naturalHeight){canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;}
    ctx!.drawImage(img,0,0);seq=number;img.src='';frame=undefined;return true;
  };
  try{
    if(!ctx)throw new Error('Screen video is unavailable on this Android WebView.');
    const deadline=Date.now()+90_000;
    while(!closed&&Date.now()<deadline){
      const state=bridge.status(id);
      if(state==='denied')throw new DOMException('Screen capture was not allowed.','NotAllowedError');
      if(state==='error'||state==='stopped')throw new Error('Android screen capture stopped before it started.');
      if(state==='active'&&await render()){
        if(closed)throw abortError();
        stream=canvas.captureStream(10);
        const track=stream.getVideoTracks()[0];
        if(!track)throw new Error('Android could not create a screen video track.');
        cleanup.set(stream,close);
        const tick=async()=>{
          if(closed)return;
          try{
            if(track.readyState!=='live'||bridge.status(id)!=='active'){close();return;}
            await render();
          }catch{close();return;}
          if(!closed)timer=setTimeout(tick,125);
        };
        timer=setTimeout(tick,125);
        return stream;
      }
      await delay(125);
    }
    throw abortError();
  }catch(error){close();throw error;}
}

/** Browser selection uses the broadest valid getDisplayMedia request.
 * Browser/system UI always provides the consent and surface picker.
 * Legacy desktop browsers expose getDisplayMedia directly on navigator.
 */
export async function requestScreenCapture(signal?:AbortSignal,env:CaptureEnvironment=defaultEnvironment()):Promise<MediaStream>{
  if(signal?.aborted)throw abortError();
  const kind=screenCaptureKind(env);
  if(kind==='android')return androidCapture(env.bridge!,signal);
  if(kind==='unavailable')throw new Error(screenCaptureHelp(env.navigator?.userAgent));
  const devices=env.navigator!.mediaDevices,legacy=env.navigator!.getDisplayMedia;
  const display=await (typeof devices?.getDisplayMedia==='function'?devices.getDisplayMedia({video:true,audio:false}):legacy!.call(env.navigator,{video:true,audio:false}));
  if(signal?.aborted){stopScreenCapture(display);throw abortError();}
  if(!display.getVideoTracks().some(t=>t.readyState==='live')){stopScreenCapture(display);throw new Error('The selected screen is not available.');}
  // Some browsers offer audio independently of the requested options. Keep
  // the existing call microphone; never transmit unexpected system audio.
  display.getAudioTracks().forEach(t=>{display.removeTrack(t);t.stop();});
  return display;
}
