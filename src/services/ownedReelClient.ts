import {AccountHttpError,type OwnedUser} from './ownedAccountClient';
import {createEncryptedFileManifest,encryptFileChunk,readEncryptedFileChunk,encodeEncryptedChunk} from './paksapFileTransfer';
import {statusSourceConversation} from './statusFiles';
import {probeReelDuration,createReelPoster,validReelDescriptor,TemporaryReelBuffer,type ReelDescriptor,type StatusCategory,type ReelPrivacy,type ReelListing,type ReelPage,type ReelSearch} from './reels';
export type ReelLibrary={items:ReelListing[];privacy:ReelPrivacy;configured:boolean};
type PrivacyPatch=Partial<ReelPrivacy>&{contacts?:string[];blocked?:string[]};
async function api(user:OwnedUser,path:string,init:RequestInit={},binary=false):Promise<Response>{
  const token=await user.getIdToken(),r=await fetch('/api/account'+path,{...init,credentials:'same-origin',cache:'no-store',signal:init.signal??AbortSignal.timeout(binary?180000:20000),headers:{Authorization:'Bearer '+token,...(init.body?{'Content-Type':binary?'application/octet-stream':'application/json'}:{}),...init.headers}});
  if(!r.ok){const payload=await r.json().catch(()=>null);throw new AccountHttpError(r.status,payload?.error||'Reel or backup service unavailable.');}
  return r;
}
export async function getReelLibrary(user:OwnedUser,signal?:AbortSignal):Promise<ReelLibrary>{return (await api(user,'/reels/library',{signal})).json();}
export async function setReelPrivacy(user:OwnedUser,patch:PrivacyPatch):Promise<ReelPrivacy>{return (await api(user,'/reels/privacy',{method:'PATCH',body:JSON.stringify(patch)})).json();}
export async function findReels(user:OwnedUser,query:ReelSearch,signal?:AbortSignal):Promise<ReelPage>{return (await api(user,'/reels/search',{method:'POST',body:JSON.stringify(query),signal})).json();}
export async function removeReel(user:OwnedUser,id:string){await api(user,'/reels/'+encodeURIComponent(id),{method:'DELETE'});}
export async function getReelDescriptor(user:OwnedUser,id:string,signal?:AbortSignal):Promise<{listing:ReelListing;descriptor:ReelDescriptor}>{return (await api(user,'/reels/'+encodeURIComponent(id)+'/descriptor',{signal})).json();}
async function uploadCiphertext(user:OwnedUser,item:ReelDescriptor,parts:BlobPart[],signal:AbortSignal,progress:(n:number)=>void):Promise<ReelListing>{
  if(signal.aborted)throw new DOMException('Upload cancelled.','AbortError');
  const begin:{id:string;published:boolean}=await (await api(user,'/reels/begin',{method:'POST',body:JSON.stringify(item),signal})).json();
  if(begin.published)return (await getReelDescriptor(user,begin.id,signal)).listing;
  progress(70);
  const blob=new Blob(parts,{type:'application/octet-stream'});
  const r=await api(user,'/reels/'+encodeURIComponent(begin.id)+'/media',{method:'PUT',body:blob,signal},true);
  progress(100);return r.json();
}
export async function publishNewReel(user:OwnedUser,file:File,category:StatusCategory,caption:string,signal:AbortSignal,progress:(n:number)=>void){
  const duration=await probeReelDuration(file),poster=await createReelPoster(file);
  const manifest=await createEncryptedFileManifest({file,conversationId:statusSourceConversation(user.uid),senderUid:user.uid,recipientUid:'status',compact:true});
  const item:ReelDescriptor={revision:Date.now(),category,caption:caption.trim().slice(0,300),duration,attachment:manifest,...(poster?{poster}:{})};
  const parts:BlobPart[]=[];
  for(let i=0;i<manifest.chunkCount;i++){
    if(signal.aborted)throw new DOMException('Upload cancelled.','AbortError');
    parts.push(await encryptFileChunk(file,manifest,i));progress(Math.round((i+1)/manifest.chunkCount*65));
  }
  return uploadCiphertext(user,item,parts,signal,progress);
}
/** Only invoked by an explicit owner import. An old private clip remains local
 * until the owner chooses to make it available through the Reel library. */
export async function importLegacyReel(user:OwnedUser,item:ReelDescriptor,signal:AbortSignal,progress:(n:number)=>void){
  if(!validReelDescriptor(item,user.uid))throw Error('The original reel cannot be verified.');
  const manifest=item.attachment,parts:BlobPart[]=[];
  for(let i=0;i<manifest.chunkCount;i++){if(signal.aborted)throw new DOMException('Upload cancelled.','AbortError');parts.push(await readEncryptedFileChunk(statusSourceConversation(user.uid),manifest.fileId,i));progress(Math.round((i+1)/manifest.chunkCount*65));}
  return uploadCiphertext(user,item,parts,signal,progress);
}
export async function prepareReelPlayback(user:OwnedUser,id:string,signal:AbortSignal,onProgress:(n:number)=>void){
  const {listing,descriptor}=await getReelDescriptor(user,id,signal);
  if(listing.id!==id||!validReelDescriptor(descriptor,listing.uid)||descriptor.attachment.fileId!==id)throw Error('This reel could not be verified.');
  const m=descriptor.attachment,expected=m.size+16*m.chunkCount;
  const response=await api(user,'/reels/'+encodeURIComponent(id)+'/media',{signal},true);
  if(Number(response.headers.get('content-length')||expected)!==expected)throw Error('The video is incomplete.');
  // Read a bounded encrypted response. Never persist the viewer's video.
  const reader=response.body?.getReader();if(!reader)throw Error('Video stream unavailable.');
  const bytes=new Uint8Array(expected);let position=0;
  try{for(;;){const {value,done}=await reader.read();if(done)break;if(signal.aborted||position+value.length>expected)throw Error('Video stream was interrupted.');bytes.set(value,position);position+=value.length;onProgress(Math.floor(position/expected*80));}}
  finally{try{await reader.cancel();}catch{}}
  if(position!==expected)throw Error('The video is incomplete.');
  const buffer=new TemporaryReelBuffer(m);
  try{
    for(let i=0,offset=0;i<m.chunkCount;i++){if(signal.aborted)throw new DOMException('Playback cancelled.','AbortError');const n=Math.min(m.chunkSize,m.size-i*m.chunkSize)+16;if(!await buffer.accept(i,encodeEncryptedChunk(bytes.subarray(offset,offset+n))))throw Error('Video verification failed.');offset+=n;onProgress(80+Math.round((i+1)/m.chunkCount*19));}
    const blob=buffer.takeBlob();await probeReelDuration(blob);if(signal.aborted)throw new DOMException('Playback cancelled.','AbortError');onProgress(100);return blob;
  }finally{buffer.dispose();}
}
export const MAX_HOSTED_BACKUP_BYTES=64*1024*1024;
export type HostedBackup={id:string;createdAt:number;bytes:number};
export async function listHostedBackups(user:OwnedUser):Promise<HostedBackup[]>{return (await (await api(user,'/backups')).json()).items;}
export async function uploadHostedBackup(user:OwnedUser,blob:Blob):Promise<HostedBackup>{if(blob.size>MAX_HOSTED_BACKUP_BYTES)throw Error('Online backups are limited to 64 MiB. Save the full file locally or to your own storage instead.');return (await api(user,'/backups',{method:'POST',body:blob},true)).json();}
export async function getHostedBackup(user:OwnedUser,id:string):Promise<Blob>{return (await api(user,'/backups/'+encodeURIComponent(id),{},true)).blob();}
export async function deleteHostedBackup(user:OwnedUser,id:string){await api(user,'/backups/'+encodeURIComponent(id),{method:'DELETE'});}
