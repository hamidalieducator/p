/** User-selected profile images only. Stored locally, then sent as authenticated
 * E2EE contact updates; no public image bucket or external image host. */
export type ProfileMedia={photoUrl:string;coverUrl:string;revision:number;shared:boolean};
export const PROFILE_MEDIA_PREFIX='PAKSAP_PROFILE_MEDIA_V1:';
const jpeg='data:image/jpeg;base64,';
export function validProfilePicture(url:unknown,limit:number):url is string{
  return typeof url==='string'&&(url===''||(url.length<=limit&&url.startsWith(jpeg)&&/^[A-Za-z0-9+/]+={0,2}$/.test(url.slice(jpeg.length))&&url.slice(jpeg.length).startsWith('/9j/')));
}
export function parseProfileMedia(plaintext:string):ProfileMedia|null{
  try{
    if(!plaintext.startsWith(PROFILE_MEDIA_PREFIX)||plaintext.length>52000)return null;
    const v=JSON.parse(plaintext.slice(PROFILE_MEDIA_PREFIX.length));
    if(!validProfilePicture(v.photoUrl,15000)||!validProfilePicture(v.coverUrl,35000)||!Number.isSafeInteger(v.revision)||v.revision<1||typeof v.shared!=='boolean')return null;
    if(!v.shared&&(v.photoUrl||v.coverUrl))return null;
    return {photoUrl:v.photoUrl,coverUrl:v.coverUrl,revision:v.revision,shared:v.shared};
  }catch{return null;}
}
export async function prepareProfilePicture(file:File,kind:'photoUrl'|'coverUrl'):Promise<string>{
  if(!/^image\/(jpeg|png|webp|heic|heif|avif)$/i.test(file.type)||file.size>20*1024*1024)throw Error('Choose a supported photo under 20 MB.');
  const source=URL.createObjectURL(file);
  try{
    const img=new Image();img.src=source;await img.decode();
    if(!img.naturalWidth||!img.naturalHeight||img.naturalWidth*img.naturalHeight>120_000_000)throw Error('This photo is too large to process.');
    const canvas=document.createElement('canvas');
    const ctx=canvas.getContext('2d');if(!ctx)throw Error('Image editing is unavailable.');
    const isCover=kind==='coverUrl',limit=isCover?35000:15000;
    for(const scale of [1,0.8,0.6,0.45,0.3]){
      const width=Math.floor((isCover?640:224)*scale),height=Math.floor((isCover?320:224)*scale);canvas.width=width;canvas.height=height;
      const factor=Math.max(width/img.naturalWidth,height/img.naturalHeight),w=img.naturalWidth*factor,h=img.naturalHeight*factor;
      ctx.fillStyle='#193b65';ctx.fillRect(0,0,width,height);ctx.drawImage(img,(width-w)/2,(height-h)/2,w,h);
      for(const quality of [0.8,0.64,0.48,0.32]){const data=canvas.toDataURL('image/jpeg',quality);if(validProfilePicture(data,limit))return data;}
    }
    throw Error('This photo could not be compressed. Choose a smaller one.');
  }finally{URL.revokeObjectURL(source);}
}
