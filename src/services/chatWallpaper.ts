import {deleteLocalMessage,readLocalMessages,saveLocalMessage} from './localEncryptedHistory';

export const MAX_WALLPAPER_FILE_BYTES=20*1024*1024;
const MAX_WALLPAPER_DATA_LENGTH=2_000_000;
const JPEG_PREFIX='data:image/jpeg;base64,';
export const wallpaperRecordId=(ownerId:string)=>'owned-vault:wallpaper:'+ownerId;
export function isChatWallpaper(value:unknown):value is string {
  return typeof value==='string'&&value.length<=MAX_WALLPAPER_DATA_LENGTH&&value.startsWith(JPEG_PREFIX+'/9j/')&&/^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(JPEG_PREFIX.length));
}
export async function prepareChatWallpaper(file:File):Promise<string>{
  if(!/^image\/(jpeg|png|webp|avif|heic|heif)$/i.test(file.type)||file.size===0||file.size>MAX_WALLPAPER_FILE_BYTES)throw Error('Choose a JPEG, PNG, WebP or other supported photo under 20 MB.');
  const source=URL.createObjectURL(file);
  try {
    const image=new Image();image.src=source;
    try{await image.decode();}catch{throw Error('This photo could not be opened. Choose a JPEG, PNG or WebP image.');}
    if(!image.naturalWidth||!image.naturalHeight||image.naturalWidth*image.naturalHeight>80_000_000)throw Error('This photo is too large to process.');
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    if(!ctx)throw Error('Image processing is unavailable on this device.');
    // Downsample and re-encode locally: strips metadata and never uploads originals.
    const maxScale=Math.min(1,1920/Math.max(image.naturalWidth,image.naturalHeight));
    for(const scale of [1,.8,.6,.4]){
      canvas.width=Math.max(1,Math.round(image.naturalWidth*maxScale*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*maxScale*scale));
      ctx.fillStyle='#f0f5fb';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      for(const quality of [.88,.78,.65,.48]){const data=canvas.toDataURL('image/jpeg',quality);if(isChatWallpaper(data))return data;}
    }
    throw Error('Could not prepare this image. Try a smaller photo.');
  }finally{URL.revokeObjectURL(source);}
}
export async function loadChatWallpaper(ownerId:string):Promise<string>{
  if(!ownerId)return '';
  const id=wallpaperRecordId(ownerId);
  const records=await readLocalMessages<string>(id,ownerId);
  const record=records.find(row=>row.id===id);
  return isChatWallpaper(record?.payload)?record.payload:'';
}
export async function saveChatWallpaper(ownerId:string,value:string):Promise<void>{
  if(!ownerId)throw Error('Sign in before changing the chat wallpaper.');
  const id=wallpaperRecordId(ownerId);
  if(value===''){await deleteLocalMessage(id);return;}
  if(!isChatWallpaper(value))throw Error('Invalid chat wallpaper.');
  await saveLocalMessage({id,conversationId:id,ownerId,createdAt:Date.now(),payload:value});
}
