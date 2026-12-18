import type { DecryptedMessage } from '../types/paksap';

const MAX_IMAGE_MESSAGES=12;
const MAX_IMAGE_CHARS=280;

export function messageSearchText(message: DecryptedMessage): string {
  if(message.msgType==='voice_note') return 'Voice message';
  if(message.msgType==='file') {
    try {
      const prefix='PAKSAP_FILE_V1:';
      if(message.plaintext.startsWith(prefix)){
        const data=JSON.parse(message.plaintext.slice(prefix.length));
        return typeof data.name==='string' ? 'Attachment: '+data.name.slice(0,500) : 'Attachment';
      }
    }catch{/* Never export the raw attachment descriptor. */}
    return 'Attachment';
  }
  if(message.msgType==='key_notice') return 'Security notice';
  return message.plaintext;
}

export function conversationMessages(messages: DecryptedMessage[], me: string, peer: string) {
  return messages.filter(m=>(m.senderUid===me && m.recipientUid===peer)||(m.senderUid===peer && m.recipientUid===me));
}

export function exportableMessages(messages: DecryptedMessage[], me: string, peer: string) {
  return conversationMessages(messages,me,peer).filter(m=>m.expiresAtMs===0 && !m.retention && ['text','file','voice_note'].includes(m.msgType));
}
const validTime=(m:DecryptedMessage)=>Number.isFinite(m.createdAtMs)&&m.createdAtMs>0;
const timestamp=(m:DecryptedMessage)=>validTime(m)?new Date(m.createdAtMs).toLocaleString():'Time unavailable';
export function chatTranscript(messages: DecryptedMessage[], me: string, peer: string, name: string) {
  const eligible=exportableMessages(messages,me,peer);
  return ['PAKSAP · Chat with '+name, 'Local copy · Disappearing messages and attachment contents are not included.', '',
    ...eligible.map(m=>`[${timestamp(m)}] ${m.senderUid===me?'You':name}: ${messageSearchText(m)}`)].join('\n');
}
export function imageChatEntries(messages: DecryptedMessage[], me:string,peer:string,name:string){
  return exportableMessages(messages,me,peer).slice(-MAX_IMAGE_MESSAGES).map(m=>{
    const chars=[...messageSearchText(m)];
    return {name:m.senderUid===me?'You':name, time:timestamp(m), text:chars.slice(0,MAX_IMAGE_CHARS).join('')+(chars.length>MAX_IMAGE_CHARS?'…':'')};
  });
}
function wrapText(ctx:CanvasRenderingContext2D,text:string,width:number):string[]{
  const lines:string[]=[];
  for (const paragraph of text.split(/\r?\n/)){
    let line='';
    for(const character of paragraph){
      if(line && ctx.measureText(line+character).width>width){lines.push(line);line='';}
      line+=character;
    }
    lines.push(line);
  }
  return lines;
}
export async function chatImage(messages: DecryptedMessage[],me:string,peer:string,name:string):Promise<Blob>{
  const entries=imageChatEntries(messages,me,peer,name);
  if(!entries.length)throw Error('No non-disappearing messages to save.');
  const canvas=document.createElement('canvas'),width=800;
  const ctx=canvas.getContext('2d');
  if(!ctx)throw Error('This device cannot create a chat image.');
  ctx.font='24px system-ui, sans-serif';
  const blocks=entries.map(entry=>({...entry,lines:wrapText(ctx,entry.text,680).slice(0,12)}));
  canvas.width=width;canvas.height=180+blocks.reduce((n,x)=>n+100+x.lines.length*32,0);
  ctx.fillStyle='#0b1422';ctx.fillRect(0,0,width,canvas.height);
  ctx.fillStyle='#9acbff';ctx.font='bold 24px system-ui, sans-serif';ctx.fillText('PAKSAP  •  Chat copy',36,48);
  ctx.fillStyle='#f0f5fd';ctx.font='bold 32px system-ui, sans-serif';ctx.fillText(name.slice(0,60),36,94,728);
  ctx.fillStyle='#c4d3e7';ctx.font='20px system-ui, sans-serif';ctx.fillText('Up to 12 recent messages · long messages abbreviated',36,132,728);
  let y=155;
  for(const block of blocks){
    const h=82+block.lines.length*32;
    ctx.fillStyle='#1a3454';ctx.fillRect(28,y,744,h);
    ctx.font='bold 21px system-ui, sans-serif';ctx.fillStyle='#9acbff';ctx.fillText(block.name,50,y+32,700);
    ctx.font='18px system-ui, sans-serif';ctx.fillStyle='#c4d3e7';ctx.fillText(block.time,50,y+57,700);
    ctx.fillStyle='#f0f5fd';ctx.font='24px system-ui, sans-serif';
    block.lines.forEach((line,i)=>ctx.fillText(line,50,y+88+i*32,700));
    y+=h+18;
  }
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('Unable to create image.')),'image/png'));
}
declare global {
  interface Window { PaksapChatExport?: {saveChatFile(data:string,name:string,mime:string):void; copyChatText(text:string):boolean;shareInvite?(text:string):boolean} }
}
export async function copyChatText(text:string):Promise<void>{
  if(window.PaksapChatExport?.copyChatText(text)) return;
  if(!navigator.clipboard?.writeText)throw Error('Clipboard access is unavailable. Select and copy the text below.');
  await navigator.clipboard.writeText(text);
}
export async function saveChatFile(blob:Blob,extension:'txt'|'png'):Promise<'picker'|'download'>{
  const name=`PAKSAP-chat-${new Date().toISOString().replace(/[:.]/g,'-')}.${extension}`;
  if(window.PaksapChatExport){
    if(blob.size>8*1024*1024)throw Error('This export is too large for the Android save dialog.');
    const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('Could not prepare the local export.'));reader.readAsDataURL(blob);});
    window.PaksapChatExport.saveChatFile(data,name,extension==='png'?'image/png':'text/plain');
    return 'picker';
  }
  const href=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=href;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(href),60000);
  return 'download';
}
