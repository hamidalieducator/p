// Device permission is requested only on a real user gesture. Generic alerts
// never contain private message text, sender names, file data or account keys.
type NativeAlerts={requestPermission:()=>void;post:(kind:string)=>void;clearCall:()=>void;permission:()=>string};
function native():NativeAlerts|undefined{return typeof window==='undefined'?undefined:(window as unknown as {PaksapAlerts?:NativeAlerts}).PaksapAlerts;}
const PREF='paksap-device-notifications';
export function deviceNotificationsEnabled(){try{return localStorage.getItem(PREF)!=='0';}catch{return true;}}
export function notificationPermission():string{
  return native()?.permission()??(typeof Notification==='undefined'?'unavailable':Notification.permission);
}
export function notificationPermissionLabel():'Granted'|'Not granted'|'Ask when needed'|'Unavailable'|'Managed by device'{
  if(!deviceNotificationsEnabled())return 'Managed by device';
  const p=notificationPermission();
  return p==='granted'?'Granted':p==='unavailable'?'Unavailable':p==='denied'||p==='not granted'?'Not granted':'Ask when needed';
}
export async function requestDeviceNotifications():Promise<string>{
  try{localStorage.setItem(PREF,'1');}catch{}
  if(native()){native()!.requestPermission();return 'Check Android notification permissions. Incoming alerts work while the app is running.';}
  if(typeof Notification==='undefined')return 'Notifications are unavailable in this browser. In-app alerts still work.';
  try{
    const permission=Notification.permission==='granted'?'granted':await Notification.requestPermission();
    if(permission!=='granted')return 'Notifications were not allowed. You can change this in browser settings.';
    try{return await subscribeToBackgroundCalls(true);}
    catch{return 'Local alerts enabled. Closed-app alerts require a supported browser or installed web app.';}
  }catch{return 'Unable to request notification permission.';}
}
export async function notifyDevice(kind:'message'|'call'):Promise<void>{
  if(!deviceNotificationsEnabled())return;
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
let background:{uid:string;key:string;send:(message:unknown)=>void}|undefined;
let pending:{resolve:(value:boolean)=>void;timer:number}|undefined;
let muted:string[]=[];
let subscribing:Promise<string>|undefined;
export function updateNotificationMutes(ids:string[]){muted=ids.slice(0,5000);if(background&&deviceNotificationsEnabled())background.send({type:'push:preferences',muted});}
export function backgroundPushStatus(enabled:boolean){if(pending){clearTimeout(pending.timer);pending.resolve(enabled);pending=undefined;}}
export function configureBackgroundCalls(uid:string,key:unknown,send:(message:unknown)=>void){
  background=typeof key==='string'&&key.length===87?{uid,key,send}:undefined;
  if(!background)return;
  if(deviceNotificationsEnabled()&&notificationPermission()==='granted'&&!native())void subscribeToBackgroundCalls(false).catch(()=>{});
  else background.send({type:'push:unsubscribe'});
}
async function subscribeToBackgroundCalls(explicit:boolean):Promise<string>{
  const current=background;
  if(!current)return 'Local alerts enabled. Sign in to enable background message and call alerts.';
  if(!deviceNotificationsEnabled())return 'Notifications are disabled on this device.';
  if(!('serviceWorker' in navigator)||!('PushManager' in window))return 'This browser does not support closed-app alerts. In-app alerts remain enabled.';
  if(subscribing)return subscribing;
  const action=(async()=>{
    const reg=await navigator.serviceWorker.getRegistration()||await navigator.serviceWorker.register('/sw.js');
    const ready=await Promise.race([navigator.serviceWorker.ready,new Promise<null>(resolve=>setTimeout(()=>resolve(null),8000))]);
    if(!ready)return 'Local alerts enabled. Background notifications are still connecting.';
    let sub=await reg.pushManager.getSubscription();
    if(!sub){
      const key=Uint8Array.from(atob(current.key.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0));
      sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
    }
    if(background!==current||!deviceNotificationsEnabled())return 'The account or notification preference changed. Try again.';
    const enabled=await new Promise<boolean>(resolve=>{
      if(pending){clearTimeout(pending.timer);pending.resolve(false);}
      const timer=window.setTimeout(()=>{pending=undefined;resolve(false);},5000);
      pending={resolve,timer};current.send({type:'push:subscribe',subscription:sub!.toJSON(),muted});
    });
    return enabled?'Background message and call alerts enabled for your contacts.':'Local alerts enabled. Background alerts could not be registered yet.';
  })();
  subscribing=action;try{return await action;}finally{if(subscribing===action)subscribing=undefined;}
}
export async function disableBackgroundCalls(){
  const current=background;background=undefined;
  if(pending){clearTimeout(pending.timer);pending.resolve(false);pending=undefined;}
  if(current){try{current.send({type:'push:unsubscribe'});}catch{}}
  try{const registration=await navigator.serviceWorker?.getRegistration();await (await registration?.pushManager.getSubscription())?.unsubscribe();const alerts=await registration?.getNotifications();alerts?.forEach(n=>n.close());}catch{}
  await clearCallNotification();
}
export async function disableDeviceNotifications(){
  try{localStorage.setItem(PREF,'0');}catch{}
  try{background?.send({type:'push:unsubscribe'});}catch{}
  if(pending){clearTimeout(pending.timer);pending.resolve(false);pending=undefined;}
  try{const registration=await navigator.serviceWorker?.getRegistration();await (await registration?.pushManager.getSubscription())?.unsubscribe();const alerts=await registration?.getNotifications();alerts?.forEach(n=>n.close());}catch{}
  await clearCallNotification();
  return 'Notifications are paused on this device. You can enable them again at any time.';
}
