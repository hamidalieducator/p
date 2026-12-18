import {isValidFileManifest,downloadEncryptedFile,type PaksapFileManifest} from './paksapFileTransfer';
import {getDeterministicConvId} from './paksapPrivacy';
/** Never render active HTML, SVG, scripts, archives or executable documents. */
const TYPES:Record<string,'image'|'video'|'audio'|'text'>={
  'image/jpeg':'image','image/png':'image','image/webp':'image','image/gif':'image',
  'video/mp4':'video','video/webm':'video','audio/mpeg':'audio','audio/mp4':'audio','audio/ogg':'audio','audio/wav':'audio','audio/webm':'audio','text/plain':'text',
};
export const PREVIEW_LIMIT=24*1024*1024;
export type PreviewKind='image'|'video'|'audio'|'text';
export function previewKind(mime:string,size:number):PreviewKind|null{
  if(!Number.isSafeInteger(size)||size<=0||size>PREVIEW_LIMIT)return null;
  if(mime==='text/plain'&&size>1024*1024)return null;
  return Object.hasOwn(TYPES,mime)?TYPES[mime]:null;
}
export function previewManifest(descriptor:string,sender:string,recipient:string){
  const prefix='PAKSAP_FILE_V1:';
  if(!descriptor.startsWith(prefix)||descriptor.length>1024*1024)throw Error('Invalid attachment information.');
  const manifest=JSON.parse(descriptor.slice(prefix.length)) as PaksapFileManifest;
  if(!manifest||!isValidFileManifest(manifest)||manifest.storagePath!==`conversations/${getDeterministicConvId(sender,recipient)}/files/${sender}/${recipient}/${manifest.fileId}`)throw Error('Invalid or misaddressed attachment.');
  return manifest;
}
export async function loadAttachmentPreview(descriptor:string,sender:string,recipient:string){
  const manifest=previewManifest(descriptor,sender,recipient);
  const kind=previewKind(manifest.mimeType,manifest.size);
  if(!kind)throw Error('This file needs to be downloaded and opened in a supported application.');
  // The existing reader verifies AES-GCM authentication and chunk integrity;
  // partially received files fail rather than displaying corrupted content.
  const blob=await downloadEncryptedFile(manifest);
  if(!blob||blob.size!==manifest.size)throw Error('Attachment is incomplete.');
  return {kind,blob:blob.slice(0,blob.size,manifest.mimeType),name:manifest.name};
}
