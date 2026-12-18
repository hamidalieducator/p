import {useAppBackLayer} from '../hooks/useAppBackLayer';
import React,{useEffect,useRef,useState} from 'react';
import {CloudDownload,CloudUpload,X,Download,FolderOpen,Share2,FileCheck2,ShieldCheck,ExternalLink} from './PaksapIcons';
import {createDeviceBackup,restoreDeviceBackup,MAX_BACKUP_BYTES} from '../services/deviceBackup';
import {makeBackupFile,canShareBackup,sharePreparedBackup,downloadPreparedBackup} from '../services/backupFileExport';
import {directDriveAvailable,prepareDrive,authorizeDrive,listDriveBackups,readDriveBackup,uploadDriveBackup,type DriveBackupFile} from '../services/driveBackup';

export function BackupPanel({ownerId,initialMode='restore',onClose}:{ownerId?:string;initialMode?:'backup'|'restore';onClose:()=>void}){
  const [mode,setMode]=useState(initialMode),[passphrase,setPassphrase]=useState(''),[confirm,setConfirm]=useState(''),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[error,setError]=useState(''),[file,setFile]=useState<File|null>(null),[driveReady,setDriveReady]=useState(false),[token,setToken]=useState(''),[files,setFiles]=useState<DriveBackupFile[]>([]),[selection,setSelection]=useState(''),[restored,setRestored]=useState(false),[encrypted,setEncrypted]=useState<{file:File;ownerId:string}|null>(null);
  const picker=useRef<HTMLInputElement>(null);
  const [dragging,setDragging]=useState(false);
  useAppBackLayer(true,110,()=>{if(!busy)onClose();return true;});
  const prepared=encrypted?.ownerId===ownerId?encrypted?.file:undefined;
  const driveTarget=/PAKSAPAndroid\//.test(navigator.userAgent)?'_self':'_blank';
  const backupBridge=(window as Window & {PaksapBackup?:{saveEncryptedBackup:(data:string,name:string)=>void}}).PaksapBackup;
  useEffect(()=>{let active=true;if(directDriveAvailable())void prepareDrive().then(()=>{if(active)setDriveReady(true);}).catch(()=>{});return()=>{active=false;};},[]);
  const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError('');setStatus('');try{await fn();}catch(e){setError(e instanceof Error?e.message:'Backup operation failed.');}finally{setBusy(false);}};
  const setModeSafe=(next:'backup'|'restore')=>{setMode(next);setStatus('');setError('');setPassphrase('');setConfirm('');setEncrypted(null);setFile(null);setToken('');setFiles([]);setSelection('');};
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
      backupBridge.saveEncryptedBackup(url.split(',')[1],file.name);setStatus('Choose a Drive or device folder in the Android save dialog.');return;
    }
    downloadPreparedBackup(file);setStatus('Download requested. Check your Downloads folder, or upload the encrypted .paksap file to your own Google Drive.');
  };
  const prepareFile=()=>void run(async()=>{const file=await getBackup();if(backupBridge){await saveFile(file);}else{setStatus('Backup encrypted and ready. Save the file to your device or share it to your chosen app.');}});
  const shareFile=()=>{if(!prepared)return;void run(async()=>{const result=await sharePreparedBackup(prepared);setStatus(result==='shared'?'Encrypted backup handed to the sharing app. Check that it was saved.':result==='cancelled'?'Sharing cancelled. Your encrypted backup is still ready to save.':'Sharing was blocked. Save the encrypted file to Downloads instead.');});};
  const restore=async(blob:Blob)=>{const result=await restoreDeviceBackup(blob,passphrase,ownerId,setStatus);setPassphrase('');setToken('');setRestored(true);setStatus(`Restored ${result.records} local records and ${result.attachments} attachment manifests. Existing records were not overwritten. ${ownerId?'Reopen your account to view them.':'Sign in to the original PakSAP account (the same Google account if you used Google).'}`);};
  const driveUpload=()=>void run(async()=>{if(passphrase!==confirm||passphrase.length<15)throw new Error('Enter matching recovery passphrases (at least 15 characters).');const access=await authorizeDrive();const blob=await getBackup();setStatus('Uploading only encrypted backup bytes to your Google Drive…');await uploadDriveBackup(access,blob,blob.name);setStatus('Google Drive confirmed your encrypted backup. Keep your recovery passphrase safe.');setPassphrase('');setConfirm('');setEncrypted(null);});
  const btn='paksap-premium-control px-4 py-3 min-h-11 flex justify-center items-center gap-2 rounded-xl border text-sm font-semibold disabled:opacity-50';
  const primary='paksap-primary-control px-4 py-3 min-h-11 flex justify-center items-center gap-2 rounded-xl font-semibold disabled:opacity-50';
  return <div className="fixed inset-0 z-[100] bg-black/70 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-label="Encrypted backup and restore"><div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[#111B21] border border-[#2A3942] p-5 text-[#E9EDEF] space-y-4">
    <div className="flex items-center justify-between gap-2"><div className="flex items-center gap-2"><ShieldCheck className="text-[#00A884] shrink-0" size={24}/><h2 className="text-xl font-semibold">Encrypted backup & restore</h2></div><button className="paksap-premium-control p-2 rounded-xl" aria-label="Close" disabled={busy} onClick={onClose}><X size={20}/></button></div>
    {ownerId&&!restored&&<div className="grid grid-cols-2 gap-2" role="group" aria-label="Backup mode"><button aria-pressed={mode==='backup'} disabled={busy} className={mode==='backup'?primary:btn} onClick={()=>setModeSafe('backup')}>Back up my data</button><button aria-pressed={mode==='restore'} disabled={busy} className={mode==='restore'?primary:btn} onClick={()=>setModeSafe('restore')}>Restore data</button></div>}
    {!restored&&<><p className="text-sm text-[#AEBAC1]">{mode==='backup'?'Create a protected copy of your chats, attachments, contacts, local settings and identity keys. Save it to this device or your own Drive.':'Restore a .paksap backup on any phone or computer from a local file or a file downloaded from Drive. Use the original backup passphrase and original PakSAP account. Existing local records will not be replaced.'}</p>
    {mode==='restore'&&<div className="space-y-2">
      <input ref={picker} type="file" aria-label="Choose encrypted backup file" className="sr-only" disabled={busy} onChange={e=>{chooseFile(e.target.files?.[0]);e.target.value='';}}/>
      <button type="button" aria-label="Choose backup from this device" disabled={busy} onClick={()=>picker.current?.click()} onDragOver={e=>{e.preventDefault();if(!busy)setDragging(true);}} onDragLeave={()=>setDragging(false)} onDrop={e=>{e.preventDefault();setDragging(false);chooseFile(e.dataTransfer.files?.[0]);}} className={'paksap-backup-drop w-full rounded-2xl px-4 py-5 text-left '+(dragging?'is-dragging':'')}>
        <span className="flex items-center gap-3"><span className="paksap-backup-file-icon">{file?<FileCheck2 size={24}/>:<FolderOpen size={24}/>}</span><span className="min-w-0 flex-1"><span className="block font-semibold">{file?'Backup file selected':'Choose file from phone or computer'}</span><span className="block text-xs mt-1 text-[#AEBAC1] break-all">{file?file.name:'Browse Downloads, Files, Documents or your Drive folder. On PC, you can also drag a file here.'}</span></span></span>
      </button>
      <a href="https://drive.google.com/drive/my-drive" target={driveTarget} rel="noopener noreferrer" className={btn}><CloudDownload size={18}/> Open Google Drive <ExternalLink size={14}/></a>
      <p className="text-xs text-[#AEBAC1]">Download your encrypted file from Drive, then choose it here. No Drive permission is required.</p>
      {driveReady&&<><button className={btn} disabled={busy} onClick={()=>void run(async()=>{const access=await authorizeDrive();setFiles(await listDriveBackups(access));setToken(access);setStatus('Select a backup from your Drive.');})}><CloudDownload size={18}/> Connect directly to Google Drive</button>{token&&<><select aria-label="Drive backup" className="w-full rounded-lg bg-[#0B141A] border border-[#34505b] p-3" value={selection} onChange={e=>setSelection(e.target.value)} disabled={busy}><option value="">Select an encrypted backup</option>{files.map(f=><option key={f.id} value={f.id}>{f.name} · {new Date(f.createdTime).toLocaleDateString()}</option>)}</select>{!files.length&&<p className="text-sm">No PakSAP-created backups in this Drive account.</p>}</>}</>}
    </div>}
    <label className="block text-sm font-medium">Backup recovery passphrase<input type="password" autoComplete="off" className="mt-1 w-full rounded-xl border border-[#34505b] bg-[#0B141A] p-3" value={passphrase} onChange={e=>{setPassphrase(e.target.value);setEncrypted(null);}} disabled={busy} placeholder="At least 15 characters"/></label>
    {mode==='backup'?<><label className="block text-sm font-medium">Confirm recovery passphrase<input type="password" autoComplete="off" value={confirm} onChange={e=>{setConfirm(e.target.value);setEncrypted(null);}} disabled={busy} className="mt-1 w-full rounded-xl border border-[#34505b] bg-[#0B141A] p-3"/></label><div className="grid gap-2">
      {prepared?<><button className={primary} disabled={busy} onClick={()=>void run(()=>saveFile(prepared))}><Download size={18}/> Save encrypted backup file</button>{!backupBridge&&canShareBackup(prepared)&&<button className={btn} disabled={busy} onClick={shareFile}><Share2 size={18}/> Share encrypted backup file</button>}</>:<button className={primary} disabled={busy} onClick={prepareFile}><Download size={18}/> {backupBridge?'Save encrypted backup file':'Prepare encrypted backup file'}</button>}
      {driveReady&&<button className={btn} disabled={busy} onClick={driveUpload}><CloudUpload size={18}/> Back up directly to Google Drive</button>}
      <a href="https://drive.google.com/drive/my-drive" target={driveTarget} rel="noopener noreferrer" className={btn}><CloudUpload size={18}/> Open Google Drive <ExternalLink size={14}/></a>
      <p className="text-xs text-[#AEBAC1]">Save your .paksap file first. Upload it to Drive from Downloads, or select Drive in your device file manager.</p>
    </div></>:<div className="grid gap-2"><button className={primary} disabled={busy||!file||passphrase.length<15} onClick={()=>void run(async()=>restore(file!))}><FolderOpen size={18}/> Restore selected file</button>{token&&selection&&<button className={btn} disabled={busy||passphrase.length<15} onClick={()=>void run(async()=>restore(await readDriveBackup(token,files.find(f=>f.id===selection)!)))}>Restore selected Drive backup</button>}</div>}
    <p className="text-xs text-[#AEBAC1]">A forgotten recovery passphrase cannot be recovered. Backup limit: 256 MiB.</p></>}
    {status&&<p role="status" className="text-sm text-[#42dbc0]">{status}</p>}{error&&<p role="alert" className="text-sm text-[#ff8181]">{error}</p>}{restored&&<button className={primary+' w-full'} onClick={()=>location.reload()}>Open restored account</button>}
  </div></div>;
}
