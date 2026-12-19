import type { DeviceIdentityBundle } from '../crypto/paksapCrypto';
import type { LinkedPcSessionState, UserPublicProfile, UserPrivateSettings, ContactEntry, BlockedEntry, CallRecord } from '../types/paksap';
import { readLocalMessages, saveLocalMessage } from './localEncryptedHistory';

// A verified QR-linked device may reopen ONLY within the originally issued
// session lifetime. Store secrets separately from transferable account backups.
const SELECTOR='paksap-offline-linked-owner-v1';
export interface OfflineLinkedSnapshot {
  session:LinkedPcSessionState;
  identity:DeviceIdentityBundle;
  profile:UserPublicProfile;
  settings:UserPrivateSettings;
  contacts:ContactEntry[];
  blocked:BlockedEntry[];
  calls:CallRecord[];
}
export function forgetOfflineLinked():void {try{localStorage.removeItem(SELECTOR);}catch{}}
export async function rememberOfflineLinked(value:OfflineLinkedSnapshot):Promise<void>{
  const id='offline-linked:'+value.session.uid;
  await saveLocalMessage({id,conversationId:id,ownerId:id,createdAt:0,payload:value});
  localStorage.setItem(SELECTOR,value.session.uid);
}
export async function restoreOfflineLinked():Promise<OfflineLinkedSnapshot|null>{
  const uid=localStorage.getItem(SELECTOR);if(!uid)return null;
  const id='offline-linked:'+uid,value=(await readLocalMessages<OfflineLinkedSnapshot>(id,id))[0]?.payload;
  if(!value||value.session.uid!==uid||value.profile.uid!==uid||value.settings.ownerId!==uid||value.session.deviceId!==value.identity.deviceId||value.profile.identityKeyPub!==value.identity.identitySignPub||value.profile.ecdhKeyPub!==value.identity.ecdhPub||!Number.isFinite(value.session.sessionExpiresAt)||value.session.sessionExpiresAt<=Date.now()){
    forgetOfflineLinked();return null;
  }
  if(navigator.onLine){
    try{
      const response=await fetch('/api/linked/session',{headers:{Authorization:'Bearer '+value.session.pcSessionToken},cache:'no-store',signal:AbortSignal.timeout(5000)});
      if(response.status<500){
        const verified=await response.json().catch(()=>null);
        if(!response.ok||!verified?.valid||verified.uid!==uid||verified.deviceId!==value.session.deviceId||verified.expiresAt!==value.session.sessionExpiresAt){forgetOfflineLinked();return null;}
      }
    }catch{/* Transport failure: preserve verified local data until expiry. */}
  }
  return value;
}
