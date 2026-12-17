import {copyChatText} from './chatExport';

export type ShareResult = 'shared' | 'opened' | 'copied' | 'cancelled' | 'unavailable';
export async function shareText(data:{title:string;text?:string;url?:string}):Promise<ShareResult>{
  const content=[data.text,data.url].filter(Boolean).join('\n');
  if(!content)return 'unavailable';
  try{if(window.PaksapChatExport?.shareInvite?.(content))return 'opened';}catch{/* Fall back to browser sharing. */}
  if(typeof navigator.share==='function'){
    try{await navigator.share(data);return 'shared';}
    catch(error){if(error instanceof DOMException&&error.name==='AbortError')return 'cancelled';}
  }
  try{await copyChatText(content);return 'copied';}catch{return 'unavailable';}
}
