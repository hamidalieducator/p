/** Status attachments use one encrypted source cache and one owner-scoped copy
 * per recipient. A status's signed compact manifest contains no file bytes. */
import {createEncryptedFileManifest,deleteEncryptedFile,encryptFileChunk,encodeEncryptedChunk,storeEncryptedFileChunk,freezeFileManifest,isValidFileManifest,fileChunkSize,receivedFilePrefix,type PaksapFileManifest} from './paksapFileTransfer';
const uidPattern=/^[A-Za-z0-9_-]{1,64}$/;
export const statusSourceConversation=(author:string)=>`status_${author}`;
export const statusRecipientConversation=(owner:string,author:string)=>`status_${owner}_${author}`;
export function isStatusSourceManifest(m:unknown,author?:string):m is PaksapFileManifest{
  if(!m||typeof m!=='object')return false;
  const manifest=m as PaksapFileManifest;
  if(!isValidFileManifest(manifest)||manifest.version!==2)return false;
  const match=/^conversations\/status_([A-Za-z0-9_-]{1,64})\/files\/([A-Za-z0-9_-]{1,64})\/status\/([A-Za-z0-9_-]{20,32})$/.exec(manifest.storagePath);
  return !!match&&match[1]===match[2]&&match[3]===manifest.fileId&&(!author||match[1]===author);
}
export function statusLocalManifest(manifest:PaksapFileManifest,owner:string,author:string):PaksapFileManifest{
  if(!uidPattern.test(owner)||!uidPattern.test(author)||!isStatusSourceManifest(manifest,author))throw Error('Invalid status attachment address.');
  if(owner===author)return freezeFileManifest(manifest);
  const local=statusRecipientConversation(owner,author);
  return freezeFileManifest({...manifest,storagePath:`conversations/${local}/files/${author}/${owner}/${manifest.fileId}`});
}
export async function hasAttachmentSpace(size:number,remainingChunks?:number){
  const chunk=fileChunkSize(size),estimate=await navigator.storage?.estimate?.().catch(()=>undefined);
  const required=(remainingChunks===undefined?size:Math.min(size,remainingChunks*chunk))+ (remainingChunks??Math.ceil(size/chunk))*1024+2*1024*1024;
  return !(estimate?.quota!==undefined&&estimate.usage!==undefined&&estimate.quota-estimate.usage<required);
}
export async function prepareStatusFile(file:File,author:string,guard:()=>boolean,onProgress?:(percent:number)=>void){
  if(!uidPattern.test(author))throw Error('Invalid account.');
  if(!await hasAttachmentSpace(file.size))throw Error('Not enough free device storage to save this update.');
  const conversationId=statusSourceConversation(author);
  const manifest=await createEncryptedFileManifest({file,conversationId,senderUid:author,recipientUid:'status',compact:true});
  try{
    let lastProgress=-1;
    for(let index=0;index<manifest.chunkCount;index++){
      if(!guard())throw Error('Update preparation stopped because the account changed.');
      const data=encodeEncryptedChunk(await encryptFileChunk(file,manifest,index));
      await storeEncryptedFileChunk({conversationId,fileId:manifest.fileId,index,chunkCount:manifest.chunkCount,data});
      const progress=Math.round((index+1)/manifest.chunkCount*100);
      if(progress!==lastProgress){lastProgress=progress;onProgress?.(progress);}
    }
    return manifest;
  }catch(e){await deleteEncryptedFile(manifest).catch(()=>{});throw e;}
}
export async function statusFilePrefix(manifest:PaksapFileManifest,owner:string,author:string){
  const local=statusLocalManifest(manifest,owner,author);
  return receivedFilePrefix(local.storagePath.split('/')[1],local.fileId,local.chunkCount);
}
