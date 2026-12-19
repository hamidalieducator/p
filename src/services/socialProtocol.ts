/** Signed private social packets. Live coordinates never enter durable chat history. */
import {isStatusCategory,validReelDescriptor,type ReelDescriptor,type StatusCategory} from './reels';
import {validProfilePicture} from './profileMedia';
import {isStatusSourceManifest} from './statusFiles';
import {MAX_FILE_CHUNKS,type PaksapFileManifest} from './paksapFileTransfer';
export const SOCIAL_PREFIX='PAKSAP_SOCIAL_V1:';
export const LIVE_LOCATION_TTL=90_000;
export const REQUEST_TTL=180_000;
export const SOCIAL_ENVELOPE_TTL=120_000;
export type GeoFix={latitude:number;longitude:number;accuracy:number;at:number};
export type StatusAudience='everyone'|'contacts'|'selected'|'nobody';
export type StatusViewPolicy='everyone'|'contacts'|'nobody';
export const DEFAULT_STATUS_VIEW_POLICY:StatusViewPolicy='everyone';
export function validStatusViewPolicy(value:unknown):value is StatusViewPolicy{return value==='everyone'||value==='contacts'||value==='nobody';}
export function statusViewAllowed(policy:StatusViewPolicy,isContact:boolean,blocked:boolean){return !blocked&&(policy==='everyone'||(policy==='contacts'&&isContact));}
export type StatusPolicy={audience:StatusAudience;selectedUid?:string};
export const DEFAULT_STATUS_POLICY:StatusPolicy={audience:'contacts'};
export function validStatusPolicy(p:unknown):p is StatusPolicy{
  if(!p||typeof p!=='object')return false;
  const v=p as StatusPolicy;
  return ['everyone','contacts','selected','nobody'].includes(v.audience)&&(v.audience!=='selected'||typeof v.selectedUid==='string'&&/^pk_[a-f0-9]{32}$/.test(v.selectedUid));
}
export function statusAllowed(policy:StatusPolicy,viewer:string,isContact:boolean,blocked:boolean):boolean{
  if(blocked||!viewer)return false;
  return policy.audience==='everyone'||(policy.audience==='contacts'&&isContact)||(policy.audience==='selected'&&policy.selectedUid===viewer&&isContact);
}
export const isStatusPacket=(p:SocialPacket)=>p.kind==='status'||p.kind==='status_sync'||p.kind==='status_file_request'||p.kind==='reel_query'||p.kind==='reel_meta'||p.kind==='reel_file_request';
export type PublicStatusAuthor={uid:string;displayName:string;revision:number};
export type StatusUpdate={revision:number;text:string;photo:string;createdAt:number;category?:StatusCategory;attachment?:PaksapFileManifest};
export type SocialPacket=
  | {kind:'location';scope:'profile'|'chat';fix:GeoFix}
  | {kind:'location_stop';scope:'profile'|'chat';at:number}
  | {kind:'location_request'|'location_accept'|'location_decline';id:string;at:number}
  | {kind:'status';status:StatusUpdate}
  | {kind:'reel_query';revision:number;at:number}
  | {kind:'reel_meta';reel:ReelDescriptor}
  | {kind:'reel_file_request';revision:number;fileId:string;next:number;at:number}
  | {kind:'status_sync';at:number}
  | {kind:'location_query';at:number}
  | {kind:'status_file_request';fileId:string;revision:number;next:number;at:number};
const validTime=(n:unknown,now:number,ttl:number):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0&&n<=now+30_000&&n>=now-ttl;
const scope=(value:unknown):value is 'profile'|'chat'=>value==='profile'||value==='chat';
export function validFix(f:unknown):f is GeoFix{
  if(!f||typeof f!=='object')return false;
  const v=f as GeoFix;
  return Number.isFinite(v.latitude)&&Math.abs(v.latitude)<=90&&Number.isFinite(v.longitude)&&Math.abs(v.longitude)<=180&&Number.isFinite(v.accuracy)&&v.accuracy>=0&&v.accuracy<=100000&&Number.isSafeInteger(v.at)&&v.at>0;
}
export function validStatus(v:unknown):v is StatusUpdate{
  if(!v||typeof v!=='object')return false;
  const s=v as StatusUpdate;
  return Number.isSafeInteger(s.revision)&&s.revision>0&&Number.isSafeInteger(s.createdAt)&&s.createdAt>0&&typeof s.text==='string'&&s.text.length<=1000&&validProfilePicture(s.photo,35000)&&(s.category===undefined||isStatusCategory(s.category))&&(s.attachment===undefined||isStatusSourceManifest(s.attachment));
}
export function parseSocialPacket(plaintext:string,now=Date.now()):SocialPacket|null{
  try{
    if(!plaintext.startsWith(SOCIAL_PREFIX)||plaintext.length>39000)return null;
    const p=JSON.parse(plaintext.slice(SOCIAL_PREFIX.length));
    if(!p||typeof p!=='object')return null;
    switch(p.kind){
      case 'location':return scope(p.scope)&&validFix(p.fix)&&validTime(p.fix.at,now,LIVE_LOCATION_TTL)?{kind:p.kind,scope:p.scope,fix:{latitude:p.fix.latitude,longitude:p.fix.longitude,accuracy:p.fix.accuracy,at:p.fix.at}}:null;
      case 'location_stop':return scope(p.scope)&&validTime(p.at,now,SOCIAL_ENVELOPE_TTL)?{kind:p.kind,scope:p.scope,at:p.at}:null;
      case 'location_request':case 'location_accept':case 'location_decline':
        return typeof p.id==='string'&&/^[a-f0-9-]{36}$/i.test(p.id)&&validTime(p.at,now,REQUEST_TTL)?{kind:p.kind,id:p.id,at:p.at}:null;
      case 'status':return validStatus(p.status)&&p.status.revision<=now+300_000&&p.status.createdAt<=now+300_000?{kind:'status',status:{revision:p.status.revision,createdAt:p.status.createdAt,text:p.status.text,photo:p.status.photo,...(p.status.category?{category:p.status.category}:{}),...(p.status.attachment?{attachment:p.status.attachment}:{})}}:null;
      case 'reel_query':return Number.isSafeInteger(p.revision)&&p.revision>0&&validTime(p.at,now,SOCIAL_ENVELOPE_TTL)?{kind:p.kind,revision:p.revision,at:p.at}:null;
      case 'reel_meta':return validReelDescriptor(p.reel)&&p.reel.revision<=now+300000?{kind:'reel_meta',reel:p.reel}:null;
      case 'reel_file_request':case 'status_file_request':return typeof p.fileId==='string'&&/^[A-Za-z0-9_-]{20,32}$/.test(p.fileId)&&Number.isSafeInteger(p.revision)&&p.revision>0&&Number.isSafeInteger(p.next)&&p.next>=0&&p.next<MAX_FILE_CHUNKS&&validTime(p.at,now,SOCIAL_ENVELOPE_TTL)?{kind:p.kind,fileId:p.fileId,revision:p.revision,next:p.next,at:p.at}:null;
      case 'location_query':case 'status_sync':return validTime(p.at,now,SOCIAL_ENVELOPE_TTL)?{kind:p.kind,at:p.at}:null;
      default:return null;
    }
  }catch{return null;}
}
export const socialBinding=(id:string,createdAtMs:number,expiresAtMs:number)=>JSON.stringify(['paksap-social-v1',id,createdAtMs,expiresAtMs]);
export function freshFix(f:GeoFix|undefined,now=Date.now()){return f&&validFix(f)&&validTime(f.at,now,LIVE_LOCATION_TTL)?f:undefined;}
export function fixFromPosition(p:GeolocationPosition):GeoFix{
  const fix={latitude:p.coords.latitude,longitude:p.coords.longitude,accuracy:p.coords.accuracy,at:Math.floor(p.timestamp)};
  if(!validFix(fix))throw Error('The device returned an invalid location.');return fix;
}
let pendingFix:Promise<GeoFix>|undefined;
export function getCurrentFix():Promise<GeoFix>{
  if(!navigator.geolocation)return Promise.reject(Error('Location is not available on this device.'));
  // Concurrent location actions share one permission/fix request, rather than
  // starting competing high-accuracy acquisition operations on mobile.
  if(pendingFix)return pendingFix;
  const request=new Promise<GeoFix>((resolve,reject)=>navigator.geolocation.getCurrentPosition(p=>{try{resolve(fixFromPosition(p));}catch(e){reject(e);}},e=>reject(Error(e.code===1?'Location permission is not granted.':e.code===3?'Location timed out. Try again outdoors.':'Location is currently unavailable.')),{enableHighAccuracy:true,timeout:18000,maximumAge:0}));
  pendingFix=request;
  void request.finally(()=>{if(pendingFix===request)pendingFix=undefined;}).catch(()=>{});
  return request;
}
/** Google Maps URLs never include names, account IDs or other app metadata. */
function mapCoordinates(f:GeoFix){if(!validFix(f))throw Error('Invalid map coordinates.');return f.latitude.toFixed(6)+','+f.longitude.toFixed(6);}
export function mapsUrl(f:GeoFix){return 'https://www.google.com/maps/search/?'+new URLSearchParams({api:'1',query:mapCoordinates(f)});}
export function googleMapsEmbedUrl(f:GeoFix,key=''){
  const q=mapCoordinates(f);
  // With a domain-restricted public key, use the official Google Maps Embed
  // API. Without one, use Google's consumer-share map embed (best effort).
  if(key.trim())return 'https://www.google.com/maps/embed/v1/place?'+new URLSearchParams({key:key.trim(),q,zoom:'16'});
  return 'https://www.google.com/maps?'+new URLSearchParams({q,z:'16',output:'embed'});
}
export const CURRENT_LOCATION_PREFIX='PAKSAP_LOCATION_V1:';
export function currentLocationText(f:GeoFix){return CURRENT_LOCATION_PREFIX+JSON.stringify(f);}
export function parseCurrentLocation(text:string):GeoFix|null{
  try{if(!text.startsWith(CURRENT_LOCATION_PREFIX)||text.length>250)return null;const v=JSON.parse(text.slice(CURRENT_LOCATION_PREFIX.length));return validFix(v)?v:null;}catch{return null;}
}
export function distanceMeters(a:GeoFix,b:GeoFix){
  const rad=Math.PI/180, dLat=(b.latitude-a.latitude)*rad,dLon=(b.longitude-a.longitude)*rad;
  const h=Math.sin(dLat/2)**2+Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*Math.sin(dLon/2)**2;
  return 6371000*2*Math.asin(Math.min(1,Math.sqrt(h)));
}
export function newerStatus(old:StatusUpdate|undefined,next:StatusUpdate){return !old||next.revision>old.revision;}
