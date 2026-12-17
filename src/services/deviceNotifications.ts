// Local notifications only. No push subscription, sender identity, previews or
// content leaves the recipient device. Browsers may suspend inactive pages.
type NativeAlerts={requestPermission:()=>void;post:(kind:string)=>void;clearCall:()=>void;permission:()=>string};
function native():NativeAlerts|undefined{return (window as unknown as {PaksapAlerts?:NativeAlerts}).PaksapAlerts;}
export function notificationPermission():string{
  return native()?.permission()??(typeof Notification==='undefined'?'unavailable':Notification.permission);
}
export async function requestDeviceNotifications():Promise<string>{
  if(native()){native()!.requestPermission();return 'Check Android notification permissions.';}
  if(typeof Notification==='undefined')return 'Notifications are unavailable in this browser. In-app alerts still work.';
  try{return await Notification.requestPermission();}catch{return 'Unable to request notification permission.';}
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
