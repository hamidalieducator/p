import React,{useEffect,useRef,useState} from 'react';
import {Camera,Mic,HardDrive,CheckCircle2,Settings2,Bell} from './PaksapIcons';
import {requestDeviceNotifications} from '../services/deviceNotifications';
import {useAppBackLayer} from '../hooks/useAppBackLayer';
import {
  readStartupPermissions,needsStartupPermissions,requestMediaPermission,
  requestStoragePersistence,nativePermissionSettingsAvailable,openNativePermissionSettings,
  type StartupPermissionKind,type StartupPermissionsState,
} from '../services/devicePermissions';

/** Permission checks never activate a camera or microphone. The actual OS or
 * browser prompt is requested by the corresponding Allow button. */
export function StartupPermissions(){
  const [permissions,setPermissions]=useState<StartupPermissionsState|null>(null);
  const [visible,setVisible]=useState(false);
  const [busy,setBusy]=useState<StartupPermissionKind|null>(null);
  const [notices,setNotices]=useState<Partial<Record<StartupPermissionKind,string>>>({});
  const dialogRef=useRef<HTMLDialogElement>(null);
  const sequence=useRef(0);
  const requesting=useRef(false);
  const dismiss=()=>setVisible(false);

  useEffect(()=>{
    let mounted=true;
    // Check on each new app document, even before sign-in. Do not repeatedly
    // reopen the dialog in the same session after the user chooses Continue.
    void readStartupPermissions().then(result=>{
      if(!mounted)return;
      setPermissions(result);
      if(needsStartupPermissions(result))setVisible(true);
    }).catch(()=>{ /* Settings retains the manual permission controls. */ });
    return()=>{mounted=false;};
  },[]);

  useEffect(()=>{
    if(!visible)return;
    const dialog=dialogRef.current;
    if(dialog&&!dialog.open){
      try{if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');}
      catch{dialog.setAttribute('open','');}
    }
    const refresh=async()=>{
      if(document.visibilityState!=='visible'||requesting.current)return;
      const id=++sequence.current;
      const result=await readStartupPermissions();
      if(id===sequence.current)setPermissions(result);
    };
    const onFocus=()=>{void refresh().catch(()=>{});};
    window.addEventListener('focus',onFocus);
    document.addEventListener('visibilitychange',onFocus);window.addEventListener('paksap:notification-permission',onFocus);
    return()=>{
      window.removeEventListener('focus',onFocus);
      document.removeEventListener('visibilitychange',onFocus);window.removeEventListener('paksap:notification-permission',onFocus);
      // Close the top-layer modal if unmounted. Other app controls stay
      // accessible again when the user dismisses it.
      if(dialog?.open&&typeof dialog.close==='function')dialog.close();
    };
  },[visible]);

  useAppBackLayer(visible,300,()=>{dismiss();return true;});

  const request=async(kind:StartupPermissionKind)=>{
    if(requesting.current)return;
    requesting.current=true;
    ++sequence.current;
    setBusy(kind);
    setNotices(previous=>({...previous,[kind]:undefined}));
    try{
      let message:string;
      let granted=false;
      if(kind==='storage')message=await requestStoragePersistence();
      else if(kind==='notifications')message=await requestDeviceNotifications();
      else{
        const result=await requestMediaPermission(kind);
        message=result.message;granted=result.ok;
      }
      const updated=await readStartupPermissions();
      // A successful media test also proves access in browsers that do not
      // implement the Permissions API for camera/microphone.
      if(granted&&(kind==='camera'||kind==='microphone'))updated[kind]='Granted';
      setPermissions(updated);
      setNotices(previous=>({...previous,[kind]:message}));
    }catch{
      setNotices(previous=>({...previous,[kind]:'Could not request access. You can retry from Settings.'}));
    }finally{requesting.current=false;setBusy(null);}
  };

  if(!visible||!permissions)return null;

  const rows=[
    {kind:'camera',label:'Camera',icon:Camera,description:'Video calls and device-link QR scanning.'},
    {kind:'microphone',label:'Microphone',icon:Mic,description:'Voice calls, video calls and voice notes.'},
    {kind:'notifications',label:'Notifications',icon:Bell,description:'New encrypted messages and calls. No private message previews.'},
    {kind:'storage',label:'Storage',icon:HardDrive,description:permissions.storage==='Managed by device'
      ?'Storage is managed by this device. Choose photos and files when attaching them.'
      :'Keep encrypted chats and attachments in local browser storage.'},
  ] as const;
  const remaining=needsStartupPermissions(permissions);

  return <dialog ref={dialogRef} className="paksap-startup-permissions" aria-label="Set up device permissions"
    aria-describedby="paksap-permission-intro" onCancel={event=>{event.preventDefault();dismiss();}}>
    <header className="paksap-permission-heading">
      <img src="/paksap-icon-192.png?v=2" alt="" width={52} height={52}/>
      <div><h1>Set up device permissions</h1><p id="paksap-permission-intro">Allow the features you want to use in PakSAP.</p></div>
    </header>
    <div className="paksap-permission-list">
      {rows.map(({kind,label,icon:Icon,description})=>{
        const status=permissions[kind];
        const complete=status==='Granted'||status==='Managed by device';
        return <section key={kind} className="paksap-permission-row" aria-label={label}>
          <Icon aria-hidden size={23} className="paksap-permission-icon"/>
          <div className="paksap-permission-description">
            <h2>{label}</h2><p>{description}</p>
            <p className={complete?'paksap-permission-ready':'paksap-permission-status'}>{complete&&<CheckCircle2 aria-hidden size={15}/>}
              {status==='Ask when needed'?'Permission needed':status}
            </p>
            {notices[kind]&&<p role="status">{notices[kind]}</p>}
          </div>
          {!complete&&status!=='Unavailable'&&<button type="button" aria-label={'Allow '+kind+' at startup'} disabled={Boolean(busy)} onClick={()=>void request(kind)}>
            {busy===kind?'Requesting…':'Allow'}
          </button>}
        </section>;
      })}
    </div>
    <p className="paksap-permission-note">Permissions are optional. Camera and microphone checks stop immediately; nothing is recorded or sent. You can change your choices later in Settings.</p>
    {nativePermissionSettingsAvailable()&&rows.some(row=>permissions[row.kind]==='Not granted')&&<button type="button" className="paksap-permission-settings" onClick={openNativePermissionSettings}><Settings2 aria-hidden size={17}/> Open Android app settings</button>}
    <button type="button" className="paksap-permission-continue" onClick={dismiss}>{remaining?'Continue for now':'Continue to PakSAP'}</button>
    <a href="/downloads.html" id="permission-downloads-link" className="block text-center text-sm font-semibold text-[var(--ps-accent)] py-2">Downloads for all devices</a>
  </dialog>;
}
