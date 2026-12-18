import React,{useRef,useState,useEffect} from 'react';
import {Copy, Download, Image, X} from './PaksapIcons';
import type {DecryptedMessage} from '../types/paksap';
import {chatTranscript,chatImage,copyChatText,saveChatFile,exportableMessages} from '../services/chatExport';

export function ChatExportDialog({messages,me,peer,name,onClose}:{messages:DecryptedMessage[];me:string;peer:string;name:string;onClose:()=>void}){
 const [status,setStatus]=useState(''),[busy,setBusy]=useState(false);
 const closeRef=useRef<HTMLButtonElement>(null);
 const previewRef=useRef<HTMLTextAreaElement>(null);
 const panelRef=useRef<HTMLDivElement>(null);
 useEffect(()=>{const old=document.activeElement as HTMLElement|null;closeRef.current?.focus();return()=>old?.focus();},[]);
 useEffect(()=>{const fn=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!busy){e.preventDefault();onClose();}if(e.key==='Tab'){
 const focusable=panelRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]),textarea:not([disabled])');
 if(!focusable?.length)return;
 const first=focusable[0],last=focusable[focusable.length-1];
 if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
 }};window.addEventListener('keydown',fn);return()=>window.removeEventListener('keydown',fn);},[busy,onClose]);
 const text=chatTranscript(messages,me,peer,name), count=exportableMessages(messages,me,peer).length;
 const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setStatus('');try{await fn();}catch(e){setStatus(e instanceof Error?e.message:'Could not export. Local chat is unchanged.');}finally{setBusy(false);}};
 const copy=()=>void run(async()=>{try{await copyChatText(text);setStatus('Chat copied. Your clipboard contains readable text.');}catch{previewRef.current?.focus();previewRef.current?.select();setStatus('Clipboard unavailable. Select and copy the text below.');}});
 const save=(format:'png'|'txt')=>void run(async()=>{const blob=format==='png'?await chatImage(messages,me,peer,name):new Blob([text],{type:'text/plain;charset=utf-8'});const result=await saveChatFile(blob,format);setStatus(result==='picker'?'Choose a destination in the system save dialog.':'Download requested. Check your downloads.');});
 const btn='flex items-center justify-center gap-2 min-h-12 px-3 rounded-xl border border-[#34505b] bg-[#202C33] font-medium text-sm disabled:opacity-40 hover:bg-[#2A3942] focus-visible:ring-2 focus-visible:ring-[#42dbc0]';
 return <div role="dialog" aria-modal="true" aria-label="Copy or save chat" className="fixed inset-0 z-[90] bg-black/70 flex items-center justify-center p-3">
 <div ref={panelRef} className="w-full max-w-xl max-h-[90dvh] overflow-auto rounded-2xl bg-[#111B21] border border-[#34505b] p-4 sm:p-6 space-y-4">
 <header className="flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">Copy or save chat</h2><button ref={closeRef} type="button" disabled={busy} className="p-2 rounded-lg" aria-label="Close chat export" onClick={onClose}><X size={22}/></button></header>
 <p className="text-sm text-[#c2d0d5]">{count} messages available. Exports are readable, not encrypted. Keep them private. Disappearing messages and actual attachment contents are excluded. The image is a local summary of the 12 latest eligible messages, not a recording of your screen.</p>
 <div className="grid gap-2 sm:grid-cols-3"><button disabled={!count||busy} className={btn} onClick={copy}><Copy size={17}/> Copy text</button><button disabled={!count||busy} className={btn} onClick={()=>save('txt')}><Download size={17}/> Save text</button><button disabled={!count||busy} className={btn} onClick={()=>save('png')}><Image size={17}/> Save image</button></div>
 <label className="block text-sm">Text preview<textarea ref={previewRef} readOnly value={text} className="mt-2 w-full min-h-36 max-h-64 rounded-xl bg-[#0B141A] border border-[#34505b] p-3 text-sm" aria-label="Chat transcript preview"/></label>
 {status&&<p role="status" className="text-sm text-[#42dbc0]">{status}</p>}
 </div></div>;
}
