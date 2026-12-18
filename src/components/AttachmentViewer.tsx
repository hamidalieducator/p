import React,{useEffect,useState,useRef} from 'react';
import {X,Download} from 'lucide-react';
import {loadAttachmentPreview,type PreviewKind} from '../services/attachmentPreview';
interface Props{descriptor:string;sender:string;recipient:string;name:string;onClose:()=>void;onDownload:()=>void;}
export function AttachmentViewer({descriptor,sender,recipient,name,onClose,onDownload}:Props){
  const [result,setResult]=useState<{kind:PreviewKind;url:string;text:string}|null>(null);
  const [error,setError]=useState('');
  const closeRef=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    const prior=document.activeElement as HTMLElement|null;closeRef.current?.focus();
    const handle=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();onClose();}};
    window.addEventListener('keydown',handle);
    return()=>{window.removeEventListener('keydown',handle);prior?.focus({preventScroll:true});};
  },[]);
  useEffect(()=>{
    let cancelled=false,url='';
    loadAttachmentPreview(descriptor,sender,recipient).then(async r=>{
      if(cancelled)return;
      const text=r.kind==='text'?await r.blob.text():'';
      if(cancelled)return;
      if(r.kind!=='text')url=URL.createObjectURL(r.blob);
      setResult({kind:r.kind,url,text});
    }).catch(e=>{if(!cancelled)setError(e instanceof Error?e.message:'The attachment is not ready. Try again when it has arrived.');});
    return()=>{cancelled=true;if(url)URL.revokeObjectURL(url);};
  },[descriptor,sender,recipient]);
  return <div className="fixed inset-0 z-[95] bg-black/80 p-3 flex items-center justify-center" onClick={onClose}>
    <section role="dialog" aria-modal="true" aria-label="Attachment viewer" onClick={e=>e.stopPropagation()} className="w-full max-w-4xl max-h-[92dvh] flex flex-col bg-[#111B21] rounded-xl border border-[#34505b] overflow-hidden">
      <header className="shrink-0 flex items-center gap-2 border-b border-[#34505b] px-3 py-2"><h2 className="font-semibold min-w-0 flex-1 truncate">{name}</h2><button type="button" onClick={onDownload} className="min-h-11 px-2 flex items-center gap-1 text-sm rounded-lg hover:bg-[#2A3942]"><Download size={18}/> Save</button><button ref={closeRef} type="button" aria-label="Close attachment viewer" onClick={onClose} className="min-w-11 min-h-11 grid place-items-center"><X/></button></header>
      <div className="min-h-0 overflow-auto p-3 sm:p-6">
        {error?<p role="alert" className="text-sm text-[#AEBAC1]">{error}</p>:!result?<p role="status" className="text-sm">Verifying and decrypting attachment…</p>:
        result.kind==='image'?<img src={result.url} alt={name} className="mx-auto max-w-full max-h-[73dvh] object-contain"/>:
        result.kind==='video'?<video src={result.url} controls playsInline className="w-full max-h-[73dvh]"/>:
        result.kind==='audio'?<audio src={result.url} controls className="w-full"/>:
        <pre className="text-sm whitespace-pre-wrap break-words select-text">{result.text}</pre>}
      </div>
    </section>
  </div>
}
