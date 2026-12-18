// Local notifications, plus explicitly opted-in generic background call wake-ups.
type NativeAlerts={requestPermission:()=>void;post:(kind:string)=>void;clearCall:()=>void;permission:()=>string};
function native():NativeAlerts|undefined{return (window as unknown as {PaksapAlerts?:NativeAlerts}).PaksapAlerts;}
export function notificationPermission():string{
  return native()?.permission()??(typeof Notification==='undefined'?'unavailable':Notification.permission);
}
export async function requestDeviceNotifications():Promise<string>{
  if(native()){native()!.requestPermission();return 'Check Android notification permissions.';}
  if(typeof Notification==='undefined')return 'Notifications are unavailable in this browser. In-app alerts still work.';
  try{
    const permission=await Notification.requestPermission();
    if(permission!=='granted')return permission;
    enableRequested=true;
    try{return await subscribeToBackgroundCalls(true);}
    catch{return 'Local alerts enabled. Background calls require a supported browser or installed web app.';}
  }catch{return 'Unable to request notification permission.';}
}
export async function notifyDevice(kind:'message'|'call'):Promise<void>{
  try{
    const bridge=native();
    if(bridge){bridge.post(kind);return;}
    if(typeof Notification==='undefined'||Notification.permission!=='granted'||document.visibilityState==='visible')return;
    const options:NotificationOptions={body:kind==='call'?'Incoming encrypted call. Open PAKSAP to answer.':'You have a new encrypted message.',icon:'/paksap-icon-192.png',tag:kind==='call'?'paksap-incoming-call':'paksap-messages'};
    const registration=await navigator.serviceWorker?.getRegistration();
    if(registration?.active){await registration.showNotification('PAKSAP',options);}
    else {const notification=new Notification('PAKSAP',options);notification.onclick=()=>{window.focus();notification.close();};if(kind==='call')setTimeout(()=>notification.close(),30000);}
  }catch{/* In-app alerts are still available. */}
}
export async function clearCallNotification(){
  try{native()?.clearCall();const registration=await navigator.serviceWorker?.getRegistration();const alerts=await registration?.getNotifications({tag:'paksap-incoming-call'});alerts?.forEach(n=>n.close());}catch{}
}

// The subscription belongs to one current signed-in account session. Private
// chat contents, files and caller names are never included in push messages.
let background:{uid:string;key:string;send:(message:unknown)=>void}|undefined;
let pushResult:((value:boolean)=>void)|undefined;
let enableRequested=false;
const pushConsent=(uid:string)=>'paksap-call-push:'+uid;
export function backgroundPushStatus(enabled:boolean){pushResult?.(enabled);pushResult=undefined;}
export function configureBackgroundCalls(uid:string,key:unknown,send:(message:unknown)=>void){
  background=typeof key==='string'&&key.length===87?{uid,key,send}:undefined;
  if(!background)return;
  try{
    if(enableRequested||localStorage.getItem(pushConsent(uid))==='1'){
      if(notificationPermission()==='granted')void subscribeToBackgroundCalls(enableRequested).catch(()=>{});
      else {background.send({type:'push:unsubscribe'});localStorage.removeItem(pushConsent(uid));}
    }
  }catch{}
}
async function subscribeToBackgroundCalls(explicit:boolean):Promise<string>{
  const current=background;
  if(!current)return 'Local alerts enabled. Sign in and reconnect to enable background call alerts.';
  if(!('serviceWorker' in navigator)||!('PushManager' in window))return 'This browser does not support closed-app alerts. In-app alerts remain enabled.';
  if(!explicit&&localStorage.getItem(pushConsent(current.uid))!=='1')return 'Background call alerts are not enabled.';
  // A browser may support the API but require installation on its home screen.
  const reg=await navigator.serviceWorker.getRegistration()||await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  let sub=await reg.pushManager.getSubscription();
  if(!sub){
    const key=Uint8Array.from(atob(current.key.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0));
    sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
  }
  if(background!==current)return 'The account changed. Try again.';
  if(explicit){localStorage.setItem(pushConsent(current.uid),'1');enableRequested=false;}
  const enabled=await new Promise<boolean>(resolve=>{
    const timer=window.setTimeout(()=>{pushResult=undefined;resolve(false);},5000);
    pushResult=value=>{clearTimeout(timer);resolve(value);};
    current.send({type:'push:subscribe',subscription:sub!.toJSON()});
  });
  return enabled?'Background call alerts enabled for your contacts.':'Local alerts enabled. Background alerts could not be registered yet.';
}
export async function disableBackgroundCalls(){
  const current=background;background=undefined;enableRequested=false;
  if(current){
    try{current.send({type:'push:unsubscribe'});localStorage.removeItem(pushConsent(current.uid));}catch{}
  }
  try{const registration=await navigator.serviceWorker?.getRegistration();await (await registration?.pushManager.getSubscription())?.unsubscribe();}catch{}
  await clearCallNotification();
}
