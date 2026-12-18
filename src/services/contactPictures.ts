import type {ContactEntry} from '../types/paksap';
import {validProfilePicture} from './profileMedia';
export type ContactPictureMode='original'|'hidden'|'custom'|'default';
/** The original must already have passed the peer's visibility policy.
 * Custom images are private presentation preferences, not public profile updates. */
export function contactPicture(contact:Pick<ContactEntry,'localPictureMode'|'localPictureUrl'>|undefined,authorizedOriginal:string,globalHide:boolean,blocked=false):string{
  if(blocked)return '';
  if(contact?.localPictureMode==='hidden')return '';
  if(contact?.localPictureMode==='custom')return validProfilePicture(contact.localPictureUrl,15000)?contact.localPictureUrl||'':'';
  if(contact?.localPictureMode==='original')return authorizedOriginal;
  return globalHide?'':authorizedOriginal;
}
export function contactPicturePatch(mode:ContactPictureMode,photo=''):Pick<ContactEntry,'localPictureMode'|'localPictureUrl'>{
  if(!['default','original','hidden','custom'].includes(mode)||mode==='custom'&&(!photo||!validProfilePicture(photo,15000)))throw Error('Invalid contact picture preference.');
  return {localPictureMode:mode==='default'?undefined:mode,localPictureUrl:mode==='custom'?photo:undefined};
}
