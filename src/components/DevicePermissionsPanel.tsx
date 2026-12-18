import React,{useEffect,useState} from 'react';
import {Camera,Mic,Bell,HardDrive,FolderOpen,ShieldCheck,Settings2,RefreshCw} from './PaksapIcons';
import {mediaPermissionStatus,requestMediaPermission,localStorageInfo,requestStoragePersistence,storagePermissionStatus,openNativePermissionSettings,nativePermissionSettingsAvailable,type DevicePermissionKind,type PermissionLabel,type StoragePermissionLabel} from '../services/devicePermissions';
import {notificationPermission,requestDeviceNotifications,deviceNotificationsEnabled,disableDeviceNotifications} from '../services/deviceNotifications';

const statusColor=(status:string)=>status==='Granted'||status==='granted'?'text-[#42dbc0]':'text-[#AEBAC1]';
const formatBytes=(bytes:number)=>bytes<1024*1024?Math.round(bytes/1024)+' KB':(bytes/(1024*1024)).toFixed(1)+' MB';
export function DevicePermissionsPanel(){
  const [media,setMedia]=useState<Record<DevicePermissionKind,PermissionLabel>>({camera:'Ask when needed',microphone:'Ask when needed'});
  const [notification,setNotification]=useState(()=>notificationPermission());
  const [notificationsEnabled,setNotificationsEnabled]=useState(()=>deviceNotificationsEnabled());
  const [storage,setStorage]=useState<Awaited<ReturnType<typeof localStorageInfo>>>({});
  const [storageStatus,setStorageStatus]=useState<StoragePermissionLabel>('Managed by device');
  const [busy,setBusy]=useState('');
  const [notice,setNotice]=useState('');
  const refresh=async()=>{
    const [camera,microphone,info,storageMode]=await Promise.all([mediaPermissionStatus('camera'),mediaPermissionStatus('microphone'),localStorageInfo(),storagePermissionStatus()]);
    setMedia({camera,microphone});setStorage(info);setStorageStatus(storageMode);setNotification(notificationPermission());setNotificationsEnabled(deviceNotificationsEnabled());
  };
  useEffect(()=>{
    void refresh();
    const update=()=>{if(document.visibilityState==='visible')void refresh();};
    window.addEventListener('focus',update);document.addEventListener('visibilitychange',update);window.addEventListener('paksap:notification-permission',update);
    return()=>{window.removeEventListener('focus',update);document.removeEventListener('visibilitychange',update);window.removeEventListener('paksap:notification-permission',update);};
  },[]);
  const run=async(kind:string,action:()=>Promise<string>)=>{
    setBusy(kind);setNotice('');
    try{setNotice(await action());}catch{setNotice('Permission could not be requested. Use device or browser settings and try again.');}
    finally{setBusy('');void refresh();}
  };
  const rows=[
    {kind:'camera',icon:Camera,label:'Camera',description:'Video calls and scanning device-link QR codes.',status:media.camera},
    {kind:'microphone',icon:Mic,label:'Microphone',description:'Voice calls, voice notes and video calls.',status:media.microphone},
  ] as const;
  return <section aria-label="Device permissions" className="rounded-xl border border-[#2A3942] bg-[#111B21] p-4 sm:p-6 space-y-4">
    <div className="flex items-start justify-between gap-2"><div><h2 className="text-base font-semibold flex items-center gap-2"><ShieldCheck size={19} className="text-[#42dbc0]"/> Device permissions</h2><p className="text-sm text-[#AEBAC1] mt-1">Choose what PAKSAP may access. You can decline a permission and continue using other features.</p></div><button aria-label="Refresh permissions" className="shrink-0 p-2 rounded-lg hover:bg-[#2A3942]" onClick={()=>void refresh()}><RefreshCw size={19}/></button></div>
    {rows.map(({kind,icon:Icon,label,description,status})=><div key={kind} className="flex flex-wrap gap-3 items-center border-t border-[#2A3942] pt-3">
      <div className="w-10 h-10 rounded-xl bg-[#202C33] grid place-items-center shrink-0"><Icon size={21}/></div>
      <div className="min-w-[110px] flex-1"><p className="font-medium text-sm">{label}</p><p className="text-xs text-[#AEBAC1]">{description}</p><p className={'text-xs mt-1 '+statusColor(status)}>{status}</p></div>
      <button type="button" aria-label={'Allow '+kind} disabled={Boolean(busy)||status==='Unavailable'} onClick={()=>void run(kind,async()=> (await requestMediaPermission(kind)).message)} className="min-h-10 px-3 rounded-lg border border-[#34505b] text-sm text-[#E9EDEF] font-semibold disabled:opacity-50">{busy===kind?'Checking…':status==='Granted'?'Test':'Allow'}</button>
    </div>)}
    <div className="flex flex-wrap gap-3 items-center border-t border-[#2A3942] pt-3"><div className="w-10 h-10 rounded-xl bg-[#202C33] grid place-items-center shrink-0"><Bell size={21}/></div><div className="min-w-[110px] flex-1"><p className="font-medium text-sm">Notifications</p><p className="text-xs text-[#AEBAC1]">Message and call alerts, including queued messages and files while away on supported browsers. No message previews.</p><p className={'text-xs mt-1 '+statusColor(notification)}>{notificationsEnabled?notification:"Paused on this device"}</p></div><button type="button" aria-label="Enable notifications" disabled={Boolean(busy)} onClick={()=>void run('notifications',requestDeviceNotifications)} className="min-h-10 px-3 rounded-lg border border-[#34505b] text-sm font-semibold disabled:opacity-50">Enable</button>{notificationsEnabled&&<button type="button" aria-label="Pause notifications" disabled={Boolean(busy)} onClick={()=>void run('notifications',disableDeviceNotifications)} className="min-h-10 px-3 rounded-lg border border-[#34505b] text-sm font-semibold disabled:opacity-50">Pause</button>}</div>
    <div className="flex flex-wrap gap-3 items-center border-t border-[#2A3942] pt-3"><div className="w-10 h-10 rounded-xl bg-[#202C33] grid place-items-center shrink-0"><HardDrive size={21}/></div><div className="min-w-[110px] flex-1"><p className="font-medium text-sm">Local storage</p><p className="text-xs text-[#AEBAC1]">Keep encrypted chats on this device. {typeof storage.usage==='number'?'App storage used: '+formatBytes(storage.usage)+'.':''}</p><p className={'text-xs mt-1 '+statusColor(storageStatus)}>{storageStatus==='Granted'?'Persistent storage granted':storageStatus==='Ask when needed'?'Permission needed':'Managed by your device or browser'}</p></div>{storageStatus==='Ask when needed'&&<button type="button" disabled={Boolean(busy)} onClick={()=>void run('storage',requestStoragePersistence)} className="min-h-10 px-3 rounded-lg border border-[#34505b] text-sm font-semibold disabled:opacity-50">Keep data</button>}</div>
    <div className="flex gap-3 items-start border-t border-[#2A3942] pt-3"><div className="w-10 h-10 rounded-xl bg-[#202C33] grid place-items-center shrink-0"><FolderOpen size={21}/></div><div className="min-w-0"><p className="font-medium text-sm">Photos, files and backups</p><p className="text-xs text-[#AEBAC1]">Choose files or folders in your system's picker when attaching a file or saving a backup. PAKSAP does not need access to every file, your address book or your location.</p></div></div>
    {notice&&<p role="status" className="rounded-lg border border-[#34505b] bg-[#202C33] p-3 text-sm text-[#E9EDEF]">{notice}</p>}
    {nativePermissionSettingsAvailable()?<button type="button" onClick={openNativePermissionSettings} className="inline-flex items-center gap-2 px-3 py-2.5 rounded-lg border border-[#34505b] text-sm font-semibold"><Settings2 size={17}/> Open device app settings</button>:<p className="text-xs text-[#AEBAC1]">To revoke or retry a denied permission, open this site's permissions in your browser or your operating system's app privacy settings. Camera and microphone tests stop immediately without recording or sending anything.</p>}
  </section>;
}
