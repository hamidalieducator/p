import {useState,type CSSProperties} from 'react';
import {ImagePlus,RotateCcw} from './PaksapIcons';
import {isChatWallpaper} from '../services/chatWallpaper';

export function chatWallpaperStyle(image:string):CSSProperties|undefined{
  // Only canvas-generated JPEG data URLs are accepted by the wallpaper storage service.
  return isChatWallpaper(image)?{'--ps-custom-wallpaper':`url("${image}")`} as CSSProperties:undefined;
}

export function ChatWallpaperSettings({image,loading,onChange}:{image:string;loading:boolean;onChange:(file?:File)=>Promise<void>}){
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const update=async(file?:File)=>{
    setBusy(true);setNotice('');setError('');
    try{await onChange(file);setNotice(file?'Chat wallpaper saved.':'Default PakSAP wallpaper restored.');}
    catch(e){setError(e instanceof Error?e.message:'Wallpaper could not be saved.');}
    finally{setBusy(false);}
  };
  return <section aria-label="Chat wallpaper" className="space-y-3 pt-4 border-t" style={{borderColor:'var(--ps-line)'}}>
    <div><h3 className="text-base font-semibold">Chat wallpaper</h3><p className="text-sm mt-1" style={{color:'var(--ps-muted)'}}>Applies to all your chats on this device. Your photo is kept locally and will not be shared or included in backups.</p></div>
    <div aria-label="Chat wallpaper preview" className="paksap-chat-wallpaper paksap-chat-wallpaper-preview" data-custom={!!image} style={chatWallpaperStyle(image)}>
      <span className="paksap-wallpaper-sample">{image?'Your custom wallpaper':'PakSAP signature wallpaper'}</span>
    </div>
    <div className="flex flex-wrap gap-2">
      <label className="paksap-wallpaper-upload"><ImagePlus size={18}/> {busy?'Updating…':'Upload background'}<input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif" aria-label="Upload chat background" disabled={busy||loading} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void update(file);}}/></label>
      <button type="button" className="inline-flex min-h-11 items-center gap-2 px-4 py-2 rounded-lg border text-sm font-semibold disabled:opacity-50" style={{background:'var(--ps-control)',borderColor:'var(--ps-line)'}} disabled={busy||loading||!image} onClick={()=>void update()}><RotateCcw size={16}/> Restore default</button>
    </div>
    {notice&&<p className="text-sm" role="status" style={{color:'var(--ps-accent)'}}>{notice}</p>}
    {error&&<p className="text-sm" role="alert" style={{color:'var(--ps-danger)'}}>{error}</p>}
  </section>;
}
