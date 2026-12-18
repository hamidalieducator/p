import {notificationPermissionLabel} from './deviceNotifications';
// Explicit user-initiated requests only. No media is saved, uploaded or sent.
export type DevicePermissionKind = 'camera' | 'microphone';
export type PermissionLabel = 'Granted' | 'Not granted' | 'Ask when needed' | 'Unavailable';
type NativePermissions={status:(kind:string)=>string;openSettings:()=>void};
function native():NativePermissions|undefined {
  return (window as unknown as {PaksapPermissions?:NativePermissions}).PaksapPermissions;
}
export const nativePermissionSettingsAvailable=()=>Boolean(native());
export function openNativePermissionSettings(){native()?.openSettings();}
export async function mediaPermissionStatus(kind:DevicePermissionKind):Promise<PermissionLabel>{
  if(!navigator.mediaDevices?.getUserMedia)return 'Unavailable';
  const result=native()?.status(kind);
  if(result==='granted')return 'Granted';
  if(result==='not granted')return 'Not granted';
  try{
    const state=await navigator.permissions.query({name:kind as PermissionName});
    return state.state==='granted'?'Granted':state.state==='denied'?'Not granted':'Ask when needed';
  }catch{return 'Ask when needed';}
}
export async function requestMediaPermission(kind:DevicePermissionKind):Promise<{ok:boolean;message:string}>{
  if(!navigator.mediaDevices?.getUserMedia)return {ok:false,message:'This device or secure browser does not support camera/microphone access.'};
  let stream:MediaStream|undefined;
  try{
    stream=await navigator.mediaDevices.getUserMedia({audio:kind==='microphone',video:kind==='camera'});
    return {ok:true,message:kind==='camera'?'Camera allowed. Camera test has ended.':'Microphone allowed. Microphone test has ended.'};
  }catch(error){
    const name=(error as DOMException)?.name;
    return {ok:false,message:name==='NotAllowedError'||name==='SecurityError'
      ?'Access was not granted. Allow this permission in your device or browser settings, then try again.'
      :name==='NotFoundError'?'No matching device was found. Connect a camera or microphone and retry.'
      :'This device is unavailable or busy. Close other apps using it and retry.'};
  }finally{stream?.getTracks().forEach(track=>track.stop());}
}
export async function localStorageInfo(){
  try{
    const estimate=await navigator.storage?.estimate?.();
    const persistent=await navigator.storage?.persisted?.();
    return {usage:estimate?.usage,quota:estimate?.quota,persistent};
  }catch{return {};}
}
export async function requestStoragePersistence():Promise<string>{
  try{
    if(!navigator.storage?.persist)return 'This browser manages local storage automatically. Keep an encrypted backup of important chats.';
    const granted=await navigator.storage.persist();
    return granted?'Device storage retained: the browser granted persistent storage.':'Persistent storage was not granted. Normal local storage still works; keep an encrypted backup.';
  }catch{return 'This device manages storage automatically. Normal local storage may still work.';}
}


// Startup onboarding uses the same permission checks as Settings. Native
// Android private storage is managed by the app sandbox and does not require
// a broad filesystem permission; attachments use the system file picker.
export type StartupPermissionKind=DevicePermissionKind|'storage'|'notifications';
export type StoragePermissionLabel='Granted'|'Ask when needed'|'Managed by device';
export type StartupPermissionsState=Record<DevicePermissionKind,PermissionLabel>&{storage:StoragePermissionLabel;notifications:PermissionLabel|'Managed by device'};
export async function storagePermissionStatus():Promise<StoragePermissionLabel>{
  if(nativePermissionSettingsAvailable()||typeof navigator.storage?.persist!=='function')return 'Managed by device';
  try{return await navigator.storage.persisted?.()?'Granted':'Ask when needed';}
  catch{return 'Ask when needed';}
}
export async function readStartupPermissions():Promise<StartupPermissionsState>{
  const [camera,microphone,storage]=await Promise.all([
    mediaPermissionStatus('camera').catch(()=> 'Unavailable' as const),
    mediaPermissionStatus('microphone').catch(()=> 'Unavailable' as const),
    storagePermissionStatus().catch(()=> 'Managed by device' as const),
  ]);
  return {camera,microphone,storage,notifications:notificationPermissionLabel()};
}
export function needsStartupPermissions(permissions:StartupPermissionsState):boolean{
  return Object.values(permissions).some(value=>value==='Ask when needed'||value==='Not granted');
}
