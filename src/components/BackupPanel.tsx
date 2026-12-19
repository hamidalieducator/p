import {useAppBackLayer} from '../hooks/useAppBackLayer';
import React,{useEffect,useRef,useState} from 'react';
import {X,Download,FolderOpen,Share2,FileCheck2,ShieldCheck} from './PaksapIcons';
import {createDeviceBackup,restoreDeviceBackup,MAX_BACKUP_BYTES} from '../services/deviceBackup';
import {type OwnedUser} from '../services/ownedAccountClient';
import {listHostedBackups,uploadHostedBackup,getHostedBackup,deleteHostedBackup,type HostedBackup,MAX_HOSTED_BACKUP_BYTES} from '../services/ownedReelClient';
import {makeBackupFile,canShareBackup,sharePreparedBackup,downloadPreparedBackup} from '../services/backupFileExport';

export function BackupPanel({ownerId,accountUser,initialMode='restore',onClose}:{ownerId?:string;accountUser?:OwnedUser;initialMode?:'backup'|'restore';onClose:()=>void}){
  const [mode,setMode]=useState(initialMode),[passphrase,setPassphrase]=useState(''),[confirm,setConfirm]=useState(''),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[error,setError]=useState(''),[file,setFile]=useState<File|null>(null),[restored,setRestored]=useState(false),[encrypted,setEncrypted]=useState<{file:File;ownerId:string}|null>(null);
  const [replaceExisting,setReplaceExisting]=useState(false);
  const [hosted,setHosted]=useState<HostedBackup[]>([]),[hostedLoading,setHostedLoading]=useState(false),[hostedError,setHostedError]=useState('');
  const hostedUser=accountUser?.uid===ownerId?accountUser:undefined;
  const refreshHosted=async()=>{if(!hostedUser)return;setHostedLoading(true);setHostedError('');try{setHosted(await listHostedBackups(hostedUser));}catch(e){setHostedError(e instanceof Error?e.message:'Online backups unavailable.');}finally{setHostedLoading(false);}};
  useEffect(()=>{setHosted([]);if(hostedUser)void refreshHosted();},[hostedUser?.uid]);
  const picker=useRef<HTMLInputElement>(null);
  const [dragging,setDragging]=useState(false);
  useAppBackLayer(true,110,()=>{if(!busy){if(restored)location.reload();else onClose();}return true;});
  const prepared=encrypted?.ownerId===ownerId?encrypted?.file:undefined;
  const backupBridge=(window as Window & {PaksapBackup?:{saveEncryptedBackup:(data:string,name:string)=>void}}).PaksapBackup;
  const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError('');setStatus('');try{await fn();}catch(e){setError(e instanceof Error?e.message:'Backup operation failed.');}finally{setBusy(false);}};
  const setModeSafe=(next:'backup'|'restore')=>{setMode(next);setStatus('');setError('');setPassphrase('');setConfirm('');setEncrypted(null);setFile(null);setReplaceExisting(false);};
  const chooseFile=(selected?:File|null)=>{
    if(!selected||busy)return;setError('');setStatus('');
    if(!selected.size||selected.size>MAX_BACKUP_BYTES){setFile(null);setError('Choose an encrypted PakSAP file no larger than 256 MiB.');return;}
    // File providers sometimes label .paksap as an unknown MIME type. The
    // authenticated archive header is validated during restore, not by extension.
    setFile(selected);setStatus('File selected. Enter your original backup recovery passphrase.');
  };
  const getBackup=async()=>{if(!ownerId)throw new Error('Sign in to your primary device before making a backup.');if(passphrase!==confirm)throw new Error('The backup passphrases do not match.');const file=makeBackupFile(await createDeviceBackup(ownerId,passphrase,setStatus));setEncrypted({file,ownerId});return file;};
  const saveFile=async(file:File)=>{
    if(backupBridge){
      if(file.size>32*1024*1024)throw new Error('Android file export is limited to 32 MiB. Use the web app for larger backups.');
      const url=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('Could not prepare the encrypted file.'));reader.readAsDataURL(file);});
      backupBridge.saveEncryptedBackup(url.split(',')[1],file.name);setStatus('Choose a cloud or device folder in the Android save dialog.');return;
    }
    downloadPreparedBackup(file);setStatus('Download requested. Check your Downloads folder, or upload the encrypted .paksap file to your preferred cloud storage.');
  };
  const prepareFile=()=>void run(async()=>{const file=await getBackup();if(backupBridge){await saveFile(file);}else{setStatus('Backup encrypted and ready. Save the file to your device or share it to your chosen app.');}});
  const shareFile=()=>{if(!prepared)return;void run(async()=>{const result=await sharePreparedBackup(prepared);setStatus(result==='shared'?'Encrypted backup handed to the sharing app. Check that it was saved.':result==='cancelled'?'Sharing cancelled. Your encrypted backup is still ready to save.':'Sharing was blocked. Save the encrypted file to Downloads instead.');});};
  const restore=async(blob:Blob)=>{const result=await restoreDeviceBackup(blob,passphrase,ownerId,setStatus,replaceExisting);setPassphrase('');setRestored(true);setStatus(`Restored ${result.records} local records and ${result.attachments} attachment manifests. Saved snapshot restored. ${ownerId?'Reopen your account to view them.':'Sign in to the original PakSAP account (the original username).'}`);};
  const saveOnline=()=>{if(!hostedUser)return;void run(async()=>{const sealed=prepared||await getBackup();if(sealed.size>MAX_HOSTED_BACKUP_BYTES)throw Error('Online backups are limited to 64 MiB. Save this file locally instead.');await uploadHostedBackup(hostedUser,sealed);setStatus('Encrypted backup saved to your PAKSAP account. Use the same recovery passphrase to restore it on another signed-in device.');await refreshHosted();});};
  const restoreOnline=(id:string)=>{if(!hostedUser)return;void run(async()=>restore(await getHostedBackup(hostedUser,id)));};
  const removeOnline=(id:string)=>{if(!hostedUser||!window.confirm('Delete this encrypted recovery snapshot from PAKSAP?'))return;void run(async()=>{await deleteHostedBackup(hostedUser,id);await refreshHosted();setStatus('Online recovery snapshot removed.');});};
  const btn='paksap-premium-control px-4 py-3 min-h-11 flex justify-center items-center gap-2 rounded-xl border text-sm font-semibold disabled:opacity-50';
  const primary='paksap-primary-control px-4 py-3 min-h-11 flex justify-center items-center gap-2 rounded-xl font-semibold disabled:opacity-50';
  return <div className="fixed inset-0 z-[100] bg-black/70 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-label="Encrypted backup and restore"><div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[#111B21] border border-[#2A3942] p-5 text-[#E9EDEF] space-y-4">
    <div className="flex items-center justify-between gap-2"><div className="flex items-center gap-2"><ShieldCheck className="text-[#00A884] shrink-0" size={24}/><h2 className="text-xl font-semibold">Encrypted backup & restore</h2></div><button className="paksap-premium-control p-2 rounded-xl" aria-label="Close" disabled={busy} onClick={restored?()=>location.reload():onClose}><X size={20}/></button></div>
    {ownerId&&!restored&&<div className="grid grid-cols-2 gap-2" role="group" aria-label="Backup mode"><button aria-pressed={mode==='backup'} disabled={busy} className={mode==='backup'?primary:btn} onClick={()=>setModeSafe('backup')}>Back up my data</button><button aria-pressed={mode==='restore'} disabled={busy} className={mode==='restore'?primary:btn} onClick={()=>setModeSafe('restore')}>Restore data</button></div>}
    {!restored&&<><p className="text-sm text-[#AEBAC1]">{mode==='backup'?'Create a protected copy of your chats, attachments, contacts, local settings, wallpaper and identity keys. Save it to this device or your preferred cloud storage.':'Restore a .paksap backup on any phone or computer from a local file or a file downloaded from cloud storage. Use the original backup passphrase and sign in with the original PakSAP username and account passphrase. Restore reproduces the saved snapshot, excluding expired and disappearing content.'}</p>
    {mode==='restore'&&<div className="space-y-2">
      <input ref={picker} type="file" aria-label="Choose encrypted backup file" className="sr-only" disabled={busy} onChange={e=>{chooseFile(e.target.files?.[0]);e.target.value='';}}/>
      <button type="button" aria-label="Choose backup from this device" disabled={busy} onClick={()=>picker.current?.click()} onDragOver={e=>{e.preventDefault();if(!busy)setDragging(true);}} onDragLeave={()=>setDragging(false)} onDrop={e=>{e.preventDefault();setDragging(false);chooseFile(e.dataTransfer.files?.[0]);}} className={'paksap-backup-drop w-full rounded-2xl px-4 py-5 text-left '+(dragging?'is-dragging':'')}>
        <span className="flex items-center gap-3"><span className="paksap-backup-file-icon">{file?<FileCheck2 size={24}/>:<FolderOpen size={24}/>}</span><span className="min-w-0 flex-1"><span className="block font-semibold">{file?'Backup file selected':'Choose file from phone or computer'}</span><span className="block text-xs mt-1 text-[#AEBAC1] break-all">{file?file.name:'Browse Downloads, Files, Documents or your cloud storage folder. On PC, you can also drag a file here.'}</span></span></span>
      </button>
      <p className="text-xs text-[#AEBAC1]">Choose a local file or a file from your device’s cloud-storage provider.</p>
    </div>}
    {mode==='restore'&&ownerId&&<label className="flex items-start gap-3 text-sm rounded-xl border border-[#34505b] p-3"><input type="checkbox" checked={replaceExisting} disabled={busy} onChange={e=>setReplaceExisting(e.target.checked)} className="mt-1"/><span>Replace this account’s local data with the selected snapshot. Save a fresh backup first; newer local records will be removed. Other accounts are not affected.</span></label>}
    <label className="block text-sm font-medium">Backup recovery passphrase<input type="password" autoComplete="off" className="mt-1 w-full rounded-xl border border-[#34505b] bg-[#0B141A] p-3" value={passphrase} onChange={e=>{setPassphrase(e.target.value);setEncrypted(null);}} disabled={busy} placeholder="At least 15 characters"/></label>
    {mode==='backup'?<><label className="block text-sm font-medium">Confirm recovery passphrase<input type="password" autoComplete="off" value={confirm} onChange={e=>{setConfirm(e.target.value);setEncrypted(null);}} disabled={busy} className="mt-1 w-full rounded-xl border border-[#34505b] bg-[#0B141A] p-3"/></label><div className="grid gap-2">
      {prepared?<><button className={primary} disabled={busy} onClick={()=>void run(()=>saveFile(prepared))}><Download size={18}/> Save encrypted backup file</button>{!backupBridge&&canShareBackup(prepared)&&<button className={btn} disabled={busy} onClick={shareFile}><Share2 size={18}/> Share encrypted backup file</button>}</>:<button className={primary} disabled={busy} onClick={prepareFile}><Download size={18}/> {backupBridge?'Save encrypted backup file':'Prepare encrypted backup file'}</button>}
      {hostedUser&&<button type="button" className={btn} disabled={busy||passphrase.length<15||passphrase!==confirm} onClick={saveOnline}>Save encrypted backup to PAKSAP account</button>}
      <p className="text-xs text-[#AEBAC1]">Save your .paksap file first. Copy it to your preferred cloud storage, or keep it on this device.</p>
    </div></>:<div className="grid gap-2"><button className={primary} disabled={busy||!file||passphrase.length<15} onClick={()=>void run(async()=>restore(file!))}><FolderOpen size={18}/> Restore selected file</button></div>}
    {hostedUser&&<section className="ps-social-card"><div className="flex items-center justify-between gap-2"><h3 className="font-bold">Encrypted account backups</h3><button type="button" className={btn} disabled={busy||hostedLoading} onClick={()=>void refreshHosted()}>Refresh</button></div><p className="text-xs text-[var(--ps-muted)]">Optional password-protected snapshots stay encrypted in your PAKSAP account. Up to five copies, 64 MiB each. They do not overwrite one another. PAKSAP cannot recover your backup passphrase.</p>{hostedLoading?<p role="status" className="text-sm">Checking saved backups…</p>:hostedError?<p role="alert" className="text-sm">{hostedError}</p>:hosted.length?hosted.map(item=><div key={item.id} className="flex flex-wrap items-center gap-2"><div className="flex-1 min-w-0"><strong className="text-sm">{new Date(item.createdAt).toLocaleString()}</strong><p className="text-xs text-[var(--ps-muted)]">{(item.bytes/1024/1024).toFixed(1)} MiB</p></div>{mode==='restore'&&<button className={primary} disabled={busy||passphrase.length<15} onClick={()=>restoreOnline(item.id)}>Restore</button>}<button className={btn} disabled={busy} onClick={()=>removeOnline(item.id)}>Delete</button></div>):<p className="text-sm text-[var(--ps-muted)]">No online recovery snapshots saved.</p>}</section>}
    <p className="text-xs text-[#AEBAC1]">A forgotten recovery passphrase cannot be recovered. You may use your account passphrase, but a strong separate backup passphrase is recommended. Backup limit: 256 MiB.</p></>}
    {status&&<p role="status" className="text-sm text-[#42dbc0]">{status}</p>}{error&&<p role="alert" className="text-sm text-[#ff8181]">{error}</p>}{restored&&<button className={primary+' w-full'} onClick={()=>location.reload()}>Open restored account</button>}
  </div></div>;
}
