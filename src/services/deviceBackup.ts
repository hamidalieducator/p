import {reelVaultId,readReelCatalogue,validReelDescriptor} from './reels';
import {statusSourceConversation} from './statusFiles';
import {validStatusPolicy,validStatusViewPolicy,DEFAULT_STATUS_POLICY,DEFAULT_STATUS_VIEW_POLICY} from './socialProtocol';
import {wallpaperRecordId,isChatWallpaper} from './chatWallpaper';
import { readLocalOwnerRecords, restoreLocalOwnerSnapshot, type LocalHistoryRecord } from './localEncryptedHistory';
import { loadOwnedIdentity } from './ownedAccountClient';
import {credentialsId,profileId,validCredentialRecord,indexCredentials,findLocalUid,type CredentialRecord} from './deviceCredentials';
import { getDeterministicConvId } from './paksapPrivacy';
import { isValidFileManifest, readEncryptedFileChunk, encodeEncryptedChunk, verifyEncryptedFileChunk, storeEncryptedFileChunk, type PaksapFileManifest } from './paksapFileTransfer';
import type { StoredIdentityBundle } from '../crypto/paksapCrypto';
import { importEcdsaPrivate, importEcdsaPublic, importEcdhPrivate, importEcdhPublic, sha256Hex } from '../crypto/cryptoPrimitives';
import {GROUP_ROOM_ID} from './groupCallProtocol';
import type { PaksapLocalMessage } from './deviceOutbox';
const MAGIC=new TextEncoder().encode('PAKSAP-BACKUP-V1\n');
const ITERATIONS=600000;
export const MAX_BACKUP_BYTES=256*1024*1024;
const idPattern=/^[A-Za-z0-9_-]{1,128}$/;
type Attachment={manifest:PaksapFileManifest;conversationId:string;chunks:{index:number;data:string}[]};
type Archive={version:1;ownerId:string;records:LocalHistoryRecord[];attachments:Attachment[]};
function buffer(bytes:Uint8Array){return Uint8Array.from(bytes).buffer;}
function secret(passphrase:string){if([...passphrase].length<15||new TextEncoder().encode(passphrase).length>256)throw new Error('Use a backup passphrase of 15–256 characters.');return new TextEncoder().encode(passphrase);}
async function derive(passphrase:string,salt:Uint8Array){const key=await crypto.subtle.importKey('raw',secret(passphrase),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',iterations:ITERATIONS,salt:buffer(salt)},key,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
async function verifyIdentity(bundle:StoredIdentityBundle){
  if(!bundle?.identitySignPub||!bundle.ecdhPub||!bundle.identitySignPrivJwk||!bundle.ecdhPrivJwk)throw new Error('Backup identity is missing.');
  const sign=await importEcdsaPrivate(bundle.identitySignPrivJwk),pub=await importEcdsaPublic(bundle.identitySignPub),challenge=crypto.getRandomValues(new Uint8Array(32));
  const signed=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},sign,challenge);
  if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},pub,signed,challenge))throw new Error('Backup signing keys do not match.');
  const ephemeral=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
  const priv=await importEcdhPrivate(bundle.ecdhPrivJwk),exchange=await importEcdhPublic(bundle.ecdhPub);
  const a=await crypto.subtle.deriveBits({name:'ECDH',public:ephemeral.publicKey},priv,256),b=await crypto.subtle.deriveBits({name:'ECDH',public:exchange},ephemeral.privateKey,256);
  if(!new Uint8Array(a).every((x,i)=>x===new Uint8Array(b)[i])||bundle.keyFingerprint!==(await sha256Hex(`${bundle.identitySignPub}:${bundle.ecdhPub}`)).slice(0,32).toUpperCase())throw new Error('Backup encryption keys do not match.');
}
function messageManifest(row:LocalHistoryRecord,owner:string){
  const p=row.payload as PaksapLocalMessage;
  if(p?.envelope?.msgType!=='file'||typeof p.plaintext!=='string')return null;
  if(!p.plaintext.startsWith('PAKSAP_FILE_V1:'))throw new Error('Invalid local attachment descriptor.');
  const manifest=JSON.parse(p.plaintext.slice('PAKSAP_FILE_V1:'.length)) as PaksapFileManifest;
  if(!isValidFileManifest(manifest))throw new Error('Invalid attachment descriptor.');
  const match=/^conversations\/([^/]+)\/files\/([^/]+)\/([^/]+)\//.exec(manifest.storagePath)!;
  if(match[1]!==row.conversationId||match[2]!==p.envelope.senderUid||match[3]!==p.envelope.recipientUid||![match[2],match[3]].includes(owner))throw new Error('Attachment ownership mismatch.');
  return manifest;
}
function reelManifests(row:LocalHistoryRecord,owner:string){
  if(row.id!==reelVaultId(owner)||row.conversationId!==row.id)return [];
  const raw=row.payload as {version?:number;items?:unknown[]}|null;
  if(raw===null)return [];
  if(validReelDescriptor(raw,owner))return [raw.attachment];
  if(raw?.version!==2||!Array.isArray(raw.items)||raw.items.length>100||raw.items.some(r=>!validReelDescriptor(r,owner)))throw Error('Invalid Reel catalogue.');
  return readReelCatalogue(raw,owner,{audience:'contacts'},'everyone').items.map(r=>r.attachment);
}
function validRecord(row:LocalHistoryRecord,owner:string){
  if(!row||row.ownerId!==owner||typeof row.id!=='string'||typeof row.conversationId!=='string'||typeof row.createdAt!=='number')throw new Error('Backup record owner mismatch.');
  if(row.id===reelVaultId(owner)&&row.conversationId===row.id){reelManifests(row,owner);return;}
  if(row.id===credentialsId(owner)&&row.conversationId===row.id){if(!validCredentialRecord(row.payload,owner))throw Error('Invalid local credential backup.');return;}
  if(row.id===profileId(owner)&&row.conversationId===row.id){const p=row.payload as import('../types/paksap').UserPublicProfile;if(p?.uid!==owner||!p.identityKeyPub||!p.ecdhKeyPub)throw Error('Invalid local profile backup.');return;}
  if(row.id===`owned-vault:promotion:${owner}`&&row.conversationId===row.id)return;
  if(row.id===`owned-vault:social:${owner}`&&row.conversationId===row.id){const v=row.payload as {statusPolicy?:unknown;viewPolicy?:unknown;enabled?:unknown;statuses?:unknown;statusNames?:unknown;viewers?:unknown};if(!validStatusPolicy(v.statusPolicy)||!validStatusViewPolicy(v.viewPolicy)||v.enabled!==false||Object.keys(v.statuses||{}).length||Object.keys(v.statusNames||{}).length||!Array.isArray(v.viewers)||v.viewers.length)throw Error('Invalid privacy preferences backup.');return;}
  if(row.id===wallpaperRecordId(owner)&&row.conversationId===row.id){if(!isChatWallpaper(row.payload))throw new Error('Invalid backup wallpaper.');return;}
  if(row.id===`owned-vault:workspace:${owner}`&&row.conversationId===row.id){
    const w=row.payload as import('./ownedAccountClient').OwnedWorkspace;
    if(w?.settings?.ownerId!==owner||!Array.isArray(w.contacts)||!Array.isArray(w.blocked)||!Array.isArray(w.calls)||[...w.contacts,...w.blocked,...w.calls].some(r=>r?.ownerId!==owner))throw new Error('Backup workspace owner mismatch.');
    return;
  }
  if(row.id===`owned-vault:echo:${owner}`&&row.conversationId===row.id){if(!Array.isArray(row.payload))throw new Error('Invalid backup Echo history.');return;}
  if(row.id===`owned-vault:identity:${owner}`&&row.conversationId===row.id)return;
  if(row.conversationId==='local-groups:'+owner){
    const g=row.payload as {id?:unknown;name?:unknown};
    if(g&&typeof g.id==='string'&&GROUP_ROOM_ID.test(g.id)&&row.id===row.conversationId+':'+g.id&&typeof g.name==='string'&&g.name.length>0&&g.name.length<=64)return;
    throw new Error('Invalid saved group backup record.');
  }
  const p=row.payload as PaksapLocalMessage,e=p?.envelope;
  if(!e||typeof p.plaintext!=='string'||typeof e.id!=='string'||row.id!==owner+':'+e.id||![e.senderUid,e.recipientUid].includes(owner)||row.conversationId!==getDeterministicConvId(e.senderUid,e.recipientUid))throw new Error('Unsupported or foreign backup record.');
}
export async function sealBackup(archive:Archive,passphrase:string):Promise<Blob>{
  const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
  const text=new TextEncoder().encode(JSON.stringify(archive));
  if(text.byteLength+MAGIC.length+44>MAX_BACKUP_BYTES)throw new Error('This backup exceeds the 256 MiB preview limit. No data was skipped.');
  const key=await derive(passphrase,salt);
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:MAGIC},key,text);
  return new Blob([MAGIC,salt,iv,cipher],{type:'application/octet-stream'});
}
export async function openBackup(file:Blob,passphrase:string):Promise<Archive>{
  if(file.size>MAX_BACKUP_BYTES||file.size<MAGIC.length+44)throw new Error('Invalid backup file size.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(!MAGIC.every((v,i)=>bytes[i]===v))throw new Error('Select a PAKSAP encrypted backup file.');
  const salt=bytes.slice(MAGIC.length,MAGIC.length+16),iv=bytes.slice(MAGIC.length+16,MAGIC.length+28);
  const key=await derive(passphrase,salt);
  let decrypted:ArrayBuffer;
  try{decrypted=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:MAGIC},key,bytes.slice(MAGIC.length+28));}catch{throw new Error('Incorrect backup passphrase or damaged backup. No data was restored.');}
  const archive=JSON.parse(new TextDecoder().decode(decrypted)) as Archive;
  if(archive.version!==1||!idPattern.test(archive.ownerId)||!Array.isArray(archive.records)||!Array.isArray(archive.attachments))throw new Error('Unsupported backup format.');
  return archive;
}
export async function createDeviceBackup(ownerId:string,passphrase:string,progress?:(message:string)=>void):Promise<Blob>{
  secret(passphrase);
  const records=(await readLocalOwnerRecords(ownerId)).filter(row=>row.id!==`owned-vault:recovery:${ownerId}`).map(row=>{
    if(row.id!==`owned-vault:social:${ownerId}`)return row;
    const p=row.payload as {statusPolicy?:unknown;viewPolicy?:unknown};
    return {...row,payload:{enabled:false,statuses:{},statusNames:{},viewers:[],statusPolicy:validStatusPolicy(p?.statusPolicy)?p.statusPolicy:DEFAULT_STATUS_POLICY,viewPolicy:validStatusViewPolicy(p?.viewPolicy)?p.viewPolicy:DEFAULT_STATUS_VIEW_POLICY}};
  }).filter(row=>{const p=row.payload as PaksapLocalMessage;return !p?.burned&&p?.envelope?.retention!=='seen'&&(!p?.envelope?.expiresAtMs||p.envelope.expiresAtMs>Date.now());});
  const echo=records.find(r=>r.id===`owned-vault:echo:${ownerId}`);if(echo&&Array.isArray(echo.payload))echo.payload=echo.payload.filter((m:{expiresAtMs?:number})=>!m.expiresAtMs||m.expiresAtMs>Date.now());
  const identity=records.find(r=>r.id===`owned-vault:identity:${ownerId}`)?.payload as StoredIdentityBundle|undefined;
  if(!identity)throw new Error('Open this account on its primary device before creating a backup.');
  await verifyIdentity(identity);
  let total=0;const attachments:Attachment[]=[];const seen=new Set<string>();
  for(const row of records){validRecord(row,ownerId);total+=JSON.stringify(row).length*2;if(total>MAX_BACKUP_BYTES)throw new Error('Backup exceeds the 256 MiB preview limit. No data was skipped.');
    const ownReels=reelManifests(row,ownerId);for(const manifest of [...ownReels,...(messageManifest(row,ownerId)?[messageManifest(row,ownerId)!]:[])]){if(seen.has(manifest.fileId))continue;seen.add(manifest.fileId);const conversationId=ownReels.length?statusSourceConversation(ownerId):row.conversationId;
    const item:Attachment={manifest,conversationId,chunks:[]};
    progress?.(`Preparing attachment ${attachments.length+1}…`);
    for(let index=0;index<manifest.chunkCount;index++){
      let data:string;try{data=encodeEncryptedChunk(await readEncryptedFileChunk(conversationId,manifest.fileId,index));}catch(error){if(ownReels.length||(row.payload as PaksapLocalMessage).fileTransferComplete||((row.payload as PaksapLocalMessage).envelope.senderUid===ownerId))throw error;continue;}
      await verifyEncryptedFileChunk(manifest,index,data);total+=data.length;if(total>MAX_BACKUP_BYTES)throw new Error('Backup exceeds the 256 MiB preview limit. No data was skipped.');item.chunks.push({index,data});
    }attachments.push(item);}
  }
  progress?.('Encrypting backup on this device…');return sealBackup({version:1,ownerId,records,attachments},passphrase);
}
export async function restoreDeviceBackup(file:Blob,passphrase:string,expectedOwner?:string,progress?:(message:string)=>void,replaceExisting=false){
  const archive=await openBackup(file,passphrase),owner=archive.ownerId;
  if(expectedOwner&&expectedOwner!==owner)throw new Error('This backup belongs to a different PAKSAP account.');
  if(replaceExisting&&!expectedOwner)throw new Error('Sign in to the original account before replacing local data.');
  // After-seen content and its attachments must never be revived by a backup.
  const excluded=new Set<string>();
  archive.records=archive.records.filter(row=>{
    const p=row.payload as PaksapLocalMessage;
    if(!p?.burned&&p?.envelope?.retention!=='seen')return true;
    if(!p.burned&&p.envelope.msgType==='file'){const m=messageManifest(row,owner);if(m)excluded.add(m.fileId);}
    return false;
  });
  archive.attachments=archive.attachments.filter(item=>!excluded.has(item.manifest?.fileId));
  const ids=new Set<string>();const manifests=new Map<string,{manifest:PaksapFileManifest;conversationId:string;complete:boolean;expired:boolean}>();
  for(const row of archive.records){validRecord(row,owner);if(ids.has(row.id))throw new Error('Duplicate backup record.');ids.add(row.id);for(const manifest of reelManifests(row,owner))manifests.set(manifest.fileId,{manifest,conversationId:statusSourceConversation(owner),complete:true,expired:false});const manifest=messageManifest(row,owner);if(manifest){const p=row.payload as PaksapLocalMessage;manifests.set(manifest.fileId,{manifest,conversationId:row.conversationId,complete:p.fileTransferComplete===true||p.envelope.senderUid===owner,expired:!!p.envelope.expiresAtMs&&p.envelope.expiresAtMs<=Date.now()});}}
  const identity=archive.records.find(r=>r.id===`owned-vault:identity:${owner}`)?.payload as StoredIdentityBundle;
  await verifyIdentity(identity);
  const credential=archive.records.find(r=>r.id===credentialsId(owner))?.payload as CredentialRecord|undefined;
  const profile=archive.records.find(r=>r.id===profileId(owner))?.payload as import('../types/paksap').UserPublicProfile|undefined;
  if(credential){const existingUid=await findLocalUid(credential.username);if(existingUid&&existingUid!==owner)throw Error('This username belongs to another local account.');if(!profile||profile.identityKeyPub!==identity.identitySignPub||profile.ecdhKeyPub!==identity.ecdhPub)throw Error('Backup profile does not match identity.');}
  const existing=await loadOwnedIdentity(owner);
  if(existing&&(existing.identitySignPub!==identity.identitySignPub||existing.ecdhPub!==identity.ecdhPub))throw new Error('This device has a different identity for that account. Nothing was overwritten.');
  // Validate ALL chunks before writing. Repeated restores are idempotent.
  const filesSeen=new Set<string>();
  for(const item of archive.attachments){const target=manifests.get(item.manifest?.fileId);if(!target||filesSeen.has(item.manifest.fileId)||JSON.stringify(target.manifest)!==JSON.stringify(item.manifest)||target.conversationId!==item.conversationId||!Array.isArray(item.chunks))throw new Error('Backup attachment mismatch.');filesSeen.add(item.manifest.fileId);const indices=new Set<number>();for(const chunk of item.chunks){if(indices.has(chunk.index))throw new Error('Duplicate attachment chunk.');indices.add(chunk.index);await verifyEncryptedFileChunk(item.manifest,chunk.index,chunk.data);let existing:Uint8Array|undefined;try{existing=await readEncryptedFileChunk(item.conversationId,item.manifest.fileId,chunk.index);}catch{/* Chunk not present. */}if(existing&&encodeEncryptedChunk(existing)!==chunk.data)throw new Error("An existing attachment has different bytes. No records were overwritten.");}if(target.complete&&indices.size!==item.manifest.chunkCount)throw new Error("Complete attachment is missing chunks in backup.");}
  if(filesSeen.size!==manifests.size)throw new Error('Backup is missing an attachment descriptor.');
  const records=archive.records.filter(row=>{const p=row.payload as PaksapLocalMessage;return !p?.envelope?.expiresAtMs||p.envelope.expiresAtMs>Date.now();});
  const echo=records.find(r=>r.id===`owned-vault:echo:${owner}`);
  if(echo&&Array.isArray(echo.payload))echo.payload=echo.payload.filter((m:{expiresAtMs?:number})=>!m.expiresAtMs||m.expiresAtMs>Date.now());
  // Fail on existing divergent records before writing any attachment chunks.
  const existingRecords=await readLocalOwnerRecords(owner),incoming=new Map(records.map(r=>[r.id,r]));
  if(!replaceExisting&&existingRecords.some(r=>{const next=incoming.get(r.id);return !next||next.conversationId!==r.conversationId||next.createdAt!==r.createdAt||JSON.stringify(next.payload)!==JSON.stringify(r.payload);}))throw new Error('This device has other local data. Sign in to the original account, save a fresh backup, and confirm replacement to restore the saved snapshot.');
  // Existing deletion tombstones must not be overwritten by an earlier backup.
  const burnedIds=new Set(existingRecords.filter(r=>(r.payload as PaksapLocalMessage)?.burned).map(r=>r.id));
  if(records.some(r=>burnedIds.has(r.id)))throw new Error('This backup contains messages already deleted by disappearing-message rules on this device. Restore a newer backup.');
  progress?.('Restoring encrypted attachments…');
  for(const item of archive.attachments)if(!manifests.get(item.manifest.fileId)?.expired)for(const chunk of item.chunks)await storeEncryptedFileChunk({conversationId:item.conversationId,fileId:item.manifest.fileId,index:chunk.index,chunkCount:item.manifest.chunkCount,data:chunk.data});
  progress?.('Restoring local records…');
  await restoreLocalOwnerSnapshot(owner,records,replaceExisting);
  if(credential)await indexCredentials(credential);
  return {ownerId:owner,records:records.length,attachments:archive.attachments.filter(a=>!manifests.get(a.manifest.fileId)?.expired).length};
}
