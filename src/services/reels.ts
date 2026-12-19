import {isStatusSourceManifest} from './statusFiles';
import {verifyEncryptedFileChunk,type PaksapFileManifest} from './paksapFileTransfer';
export const STATUS_CATEGORIES=['General','Entertainment','Education','News & information','Sports','Music','Art & creativity','Travel','Food','Technology','Business','Lifestyle','Community','Other'] as const;
export type StatusCategory=typeof STATUS_CATEGORIES[number];
export const isStatusCategory=(value:unknown):value is StatusCategory=>typeof value==='string'&&(STATUS_CATEGORIES as readonly string[]).includes(value);
export const REEL_ONLINE_MS=180_000;
export const REEL_MAX_SECONDS=60;
export const REEL_MAX_BYTES=20*1024*1024;
export const validReelDuration=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>0&&value<=REEL_MAX_SECONDS;
export function isReelAuthorReady(connectedAt:number,now=Date.now()){return Number.isFinite(connectedAt)&&connectedAt>0&&now-connectedAt>=REEL_ONLINE_MS;}
export const validReelMime=(mime:unknown):mime is string=>typeof mime==='string'&&/^video\/(mp4|webm|quicktime|ogg|x-m4v)$/i.test(mime);
export type ReelDescriptor={revision:number;category:StatusCategory;caption:string;duration:number;attachment:PaksapFileManifest;poster?:string};
export type ReelAuthor={uid:string;displayName:string;revision:number;category?:StatusCategory;caption?:string;duration?:number};
export const reelKey=(uid:string,revision:number)=>uid+':'+revision;
export const MAX_ACTIVE_REELS=100;
export const reelVaultId=(uid:string)=>'owned-vault:reel:'+uid;
export type ReelCatalogue={version:2;items:ReelDescriptor[];policy:import('./socialProtocol').StatusPolicy;viewPolicy:import('./socialProtocol').StatusViewPolicy};
export function readReelCatalogue(value:unknown,owner:string,policy:ReelCatalogue['policy'],viewPolicy:ReelCatalogue['viewPolicy']):ReelCatalogue{
  if(validReelDescriptor(value,owner))return {version:2,items:[value],policy,viewPolicy};
  const v=value as ReelCatalogue|undefined;
  if(v?.version!==2||!Array.isArray(v.items))return {version:2,items:[],policy,viewPolicy};
  const p=v.policy,scope=v.viewPolicy,seen=new Set<number>();
  return {version:2,items:v.items.filter(r=>validReelDescriptor(r,owner)&&!seen.has(r.revision)&&!!seen.add(r.revision)).sort((a,b)=>b.revision-a.revision),
    policy:p&&['everyone','contacts','selected','nobody'].includes(p.audience)&&(p.audience!=='selected'||typeof p.selectedUid==='string'&&/^pk_[a-f0-9]{32}$/.test(p.selectedUid))?p:policy,
    viewPolicy:['everyone','contacts','nobody'].includes(scope)?scope:viewPolicy};
}
export function reelSearchMatches(reel:Pick<ReelAuthor,'caption'|'category'|'displayName'>,query:string,category?:string){
  const q=query.normalize('NFKC').toLocaleLowerCase().trim();
  const hay=[reel.displayName,reel.caption||'',reel.category||''].join(' ').normalize('NFKC').toLocaleLowerCase();
  return (!category||reel.category===category)&&q.split(/\s+/).every(word=>hay.includes(word));
}
export const validReelPoster=(value:unknown):value is string=>typeof value==='string'&&value.length<=32000&&/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/=]+$/.test(value);
export function validReelDescriptor(value:unknown,author?:string):value is ReelDescriptor{
  if(!value||typeof value!=='object')return false;
  const r=value as ReelDescriptor;
  return Number.isSafeInteger(r.revision)&&r.revision>0&&isStatusCategory(r.category)&&typeof r.caption==='string'&&r.caption.length<=300&&(r.poster===undefined||validReelPoster(r.poster))&&validReelDuration(r.duration)&&isStatusSourceManifest(r.attachment,author)&&r.attachment.size<=REEL_MAX_BYTES&&validReelMime(r.attachment.mimeType);
}
export async function probeReelDuration(blob:Blob):Promise<number>{
  if(!blob.size||blob.size>REEL_MAX_BYTES||!validReelMime(blob.type))throw Error('Choose a supported video up to 20 MB.');
  const url=URL.createObjectURL(blob),video=document.createElement('video');video.preload='metadata';video.muted=true;
  try{return await new Promise<number>((resolve,reject)=>{
    const timer=window.setTimeout(()=>reject(Error('Could not read this video. Try MP4 or WebM.')),15000);
    video.onloadedmetadata=()=>{clearTimeout(timer);if(!video.videoWidth||!video.videoHeight||!validReelDuration(video.duration))reject(Error('Reels must be a video of 60 seconds or less.'));else resolve(video.duration);};
    video.onerror=()=>{clearTimeout(timer);reject(Error('This video format cannot be played on this device.'));};video.src=url;
  });}finally{video.removeAttribute('src');video.load();URL.revokeObjectURL(url);}
}
// A bounded still from the user's own clip (never external stock imagery).
// A failed poster extraction must not block an otherwise valid upload.
export async function createReelPoster(blob:Blob):Promise<string|undefined>{
  const url=URL.createObjectURL(blob),video=document.createElement('video');video.preload='auto';video.muted=true;video.playsInline=true;
  try{return await new Promise<string|undefined>(resolve=>{
    let done=false;const finish=(value?:string)=>{if(done)return;done=true;clearTimeout(timer);resolve(value);};
    const timer=window.setTimeout(()=>finish(),3500);
    video.onloadeddata=()=>{try{
      const scale=Math.min(1,260/Math.max(video.videoWidth,video.videoHeight)),canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
      const ctx=canvas.getContext('2d');if(!ctx){finish();return;}ctx.drawImage(video,0,0,canvas.width,canvas.height);
      for(const quality of [.74,.52,.32]){const data=canvas.toDataURL('image/jpeg',quality);if(validReelPoster(data)){finish(data);return;}}finish();
    }catch{finish();}};
    video.onerror=()=>finish();video.src=url;
  });}finally{video.removeAttribute('src');video.load();URL.revokeObjectURL(url);}
}
export class TemporaryReelBuffer{
  private chunks:ArrayBuffer[]=[];
  private cancelled=false;
  private completed=false;
  private position=0;
  constructor(readonly manifest:PaksapFileManifest){if(manifest.size>REEL_MAX_BYTES||!validReelMime(manifest.mimeType))throw Error('Invalid reel size or format.');}
  get next(){return this.position;}
  get done(){return this.completed;}
  async accept(index:number,encoded:string):Promise<boolean>{
    if(this.cancelled||!Number.isSafeInteger(index)||index<0||index>=this.manifest.chunkCount||index>this.position)return false;
    if(index<this.position)return true;
    const plain=await verifyEncryptedFileChunk(this.manifest,index,encoded);
    if(this.cancelled||index!==this.position)return false;
    this.chunks.push(plain);this.position++;
    this.completed=this.position===this.manifest.chunkCount;return true;
  }
  takeBlob():Blob{
    if(this.cancelled||!this.completed||this.chunks.length!==this.manifest.chunkCount)throw Error('Reel is not fully buffered.');
    const blob=new Blob(this.chunks,{type:this.manifest.mimeType});this.chunks=[];return blob;
  }
  dispose(){this.cancelled=true;this.chunks=[];}
}
export type ReelTransferTarget={manifest:PaksapFileManifest;accept:(index:number,encoded:string)=>Promise<boolean>};

/** Independent Reel visibility and search; status rules remain unchanged. */
export type ReelAudience='everyone'|'contacts'|'nobody';
export type ReelViewPolicy=ReelAudience;
export type ReelPrivacy={audience:ReelAudience;view:ReelViewPolicy};
export const DEFAULT_REEL_PRIVACY:ReelPrivacy={audience:'contacts',view:'everyone'};
export type ReelListing={id:string;uid:string;displayName:string;category:StatusCategory;caption:string;duration:number;bytes:number;createdAt:number;poster?:string};
export type ReelCursor={at:number;id:string};
export type ReelSearch={query?:string;category?:StatusCategory|'';cursor?:ReelCursor|null};
export type ReelPage={items:ReelListing[];next:ReelCursor|null};
