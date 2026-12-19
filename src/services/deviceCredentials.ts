/** Device-only account credential vault. The passphrase never leaves this module. */
import { readLocalMessages, saveLocalMessage } from './localEncryptedHistory';
import { bytesToBase64Url, base64UrlToBytes, sha256Hex } from '../crypto/cryptoPrimitives';
import type { UserPublicProfile } from '../types/paksap';
export interface DeviceAccount {uid:string; username:string; displayName:string; certificate:string}
export interface CredentialRecord {version:1; uid:string; username:string; salt:string; iv:string; cipher:string}
export const credentialsId=(uid:string)=>'owned-vault:credentials:'+uid;
export const profileId=(uid:string)=>'owned-vault:profile:'+uid;
const indexKey=async(username:string)=>'paksap-device-user:'+await sha256Hex(username.trim().toLowerCase());
const bytes=(a:Uint8Array)=>Uint8Array.from(a).buffer;
async function key(password:string,salt:Uint8Array){
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:bytes(salt),iterations:600000},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
export function validCredentialRecord(value:unknown,uid:string):value is CredentialRecord {
  const r=value as CredentialRecord;
  return !!r&&r.version===1&&r.uid===uid&&/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(r.username)&&/^[A-Za-z0-9_-]{22}$/.test(r.salt)&&/^[A-Za-z0-9_-]{16}$/.test(r.iv)&&typeof r.cipher==='string'&&r.cipher.length<8192&&/^[A-Za-z0-9_-]+$/.test(r.cipher);
}
export async function indexCredentials(record:CredentialRecord){
  if(!validCredentialRecord(record,record.uid))throw Error('Invalid local account record.');
  const name=await indexKey(record.username),existing=localStorage.getItem(name);
  if(existing&&existing!==record.uid)throw Error('This username is already used by another account on this device.');
  localStorage.setItem(name,record.uid);
}
export async function findLocalUid(username:string){return localStorage.getItem(await indexKey(username));}
export async function sealDeviceCredentials(account:DeviceAccount,password:string):Promise<CredentialRecord>{
  if([...password].length<15||new TextEncoder().encode(password).length>256)throw Error('Use a passphrase of at least 15 characters.');
  const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
  const aad=new TextEncoder().encode('paksap-device-account-v1:'+account.uid+':'+account.username);
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},await key(password,salt),new TextEncoder().encode(JSON.stringify(account)));
  const record:CredentialRecord={version:1,uid:account.uid,username:account.username,salt:bytesToBase64Url(salt),iv:bytesToBase64Url(iv),cipher:bytesToBase64Url(new Uint8Array(cipher))};
  return record;
}
export async function saveDeviceCredentials(account:DeviceAccount,password:string){
  const record=await sealDeviceCredentials(account,password);
  const id=credentialsId(account.uid);
  await saveLocalMessage({id,conversationId:id,ownerId:account.uid,createdAt:0,payload:record});
  await indexCredentials(record);
}
export async function unlockDeviceCredentials(username:string,password:string):Promise<DeviceAccount>{
  username=username.trim().toLowerCase();
  const uid=await findLocalUid(username);
  if(!uid)throw Error('No matching account is saved here. Check your username. If this is a new device, make sure your other device is online and transfer the account, or restore your encrypted backup file.');
  const r=(await readLocalMessages<CredentialRecord>(credentialsId(uid),uid))[0]?.payload;
  if(!validCredentialRecord(r,uid)||r.username!==username)throw Error('Local account record is missing. Restore your backup.');
  return openDeviceCredentials(r,password);
}
export async function openDeviceCredentials(r:CredentialRecord,password:string):Promise<DeviceAccount>{
  const {uid,username}=r;
  if(!validCredentialRecord(r,uid))throw Error('Invalid local account record.');
  try{
    const aad=new TextEncoder().encode('paksap-device-account-v1:'+uid+':'+username);
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(base64UrlToBytes(r.iv)),additionalData:aad},await key(password,base64UrlToBytes(r.salt)),bytes(base64UrlToBytes(r.cipher)));
    const a=JSON.parse(new TextDecoder().decode(plain)) as DeviceAccount;
    if(a.uid!==uid||a.username!==username||!a.certificate?.startsWith('paksap-id-v1.'))throw Error();
    return a;
  }catch{throw Error('Incorrect passphrase or damaged local account.');}
}
export async function saveDeviceProfile(profile:UserPublicProfile){
  const id=profileId(profile.uid);
  await saveLocalMessage({id,conversationId:id,ownerId:profile.uid,createdAt:0,payload:profile});
}
export async function loadDeviceProfile(uid:string){
  return (await readLocalMessages<UserPublicProfile>(profileId(uid),uid))[0]?.payload||null;
}
