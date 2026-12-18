import {wallpaperRecordId} from './chatWallpaper';
import { readLocalOwnerRecords, saveLocalMessage, type LocalHistoryRecord } from './localEncryptedHistory';
import { loadOwnedIdentity } from './ownedAccountClient';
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
function secret(passphrase:string){if([...passphrase].length<15||new TextEncoder().encode(passphrase).length>256)throw new Error('Use a separate backup passphrase of 15–256 characters.');return new TextEncoder().encode(passphrase);}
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
function validRecord(row:LocalHistoryRecord,owner:string){
  if(!row||row.ownerId!==owner||typeof row.id!=='string'||typeof row.conversationId!=='string'||typeof row.createdAt!=='number')throw new Error('Backup record owner mismatch.');
  if(['identity','workspace','echo'].some(k=>row.id===`owned-vault:${k}:${owner}`&&row.conversationId===row.id))return;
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
  const records=(await readLocalOwnerRecords(ownerId)).filter(row=>row.id!==`owned-vault:recovery:${ownerId}`&&row.id!==wallpaperRecordId(ownerId)).filter(row=>{const p=row.payload as PaksapLocalMessage;return !p?.burned&&p?.envelope?.retention!=='seen'&&(!p?.envelope?.expiresAtMs||p.envelope.expiresAtMs>Date.now());});
  const echo=records.find(r=>r.id===`owned-vault:echo:${ownerId}`);if(echo&&Array.isArray(echo.payload))echo.payload=echo.payload.filter((m:{expiresAtMs?:number})=>!m.expiresAtMs||m.expiresAtMs>Date.now());
  const identity=records.find(r=>r.id===`owned-vault:identity:${ownerId}`)?.payload as StoredIdentityBundle|undefined;
  if(!identity)throw new Error('Open this account on its primary device before creating a backup.');
  await verifyIdentity(identity);
  let total=0;const attachments:Attachment[]=[];const seen=new Set<string>();
  for(const row of records){validRecord(row,ownerId);total+=JSON.stringify(row).length*2;if(total>MAX_BACKUP_BYTES)throw new Error('Backup exceeds the 256 MiB preview limit. No data was skipped.');
    const manifest=messageManifest(row,ownerId);if(!manifest||seen.has(manifest.fileId))continue;seen.add(manifest.fileId);
    const item:Attachment={manifest,conversationId:row.conversationId,chunks:[]};
    progress?.(`Preparing attachment ${attachments.length+1}…`);
    for(let index=0;index<manifest.chunkCount;index++){
      let data:string;try{data=encodeEncryptedChunk(await readEncryptedFileChunk(row.conversationId,manifest.fileId,index));}catch(error){if((row.payload as PaksapLocalMessage).fileTransferComplete||((row.payload as PaksapLocalMessage).envelope.senderUid===ownerId))throw error;continue;}
      await verifyEncryptedFileChunk(manifest,index,data);total+=data.length;if(total>MAX_BACKUP_BYTES)throw new Error('Backup exceeds the 256 MiB preview limit. No data was skipped.');item.chunks.push({index,data});
    }attachments.push(item);
  }
  progress?.('Encrypting backup on this device…');return sealBackup({version:1,ownerId,records,attachments},passphrase);
}
export async function restoreDeviceBackup(file:Blob,passphrase:string,expectedOwner?:string,progress?:(message:string)=>void){
  const archive=await openBackup(file,passphrase),owner=archive.ownerId;
  // After-seen content and its attachments must never be revived by a backup.
  const excluded=new Set<string>();
  archive.records=archive.records.filter(row=>{
    const p=row.payload as PaksapLocalMessage;
    if(!p?.burned&&p?.envelope?.retention!=='seen')return true;
    if(!p.burned&&p.envelope.msgType==='file'){const m=messageManifest(row,owner);if(m)excluded.add(m.fileId);}
    return false;
  });
  archive.attachments=archive.attachments.filter(item=>!excluded.has(item.manifest?.fileId));
  if(expectedOwner&&expectedOwner!==owner)throw new Error('This backup belongs to a different PAKSAP account.');
  const ids=new Set<string>();const manifests=new Map<string,{manifest:PaksapFileManifest;conversationId:string;complete:boolean;expired:boolean}>();
  for(const row of archive.records){validRecord(row,owner);if(ids.has(row.id))throw new Error('Duplicate backup record.');ids.add(row.id);const manifest=messageManifest(row,owner);if(manifest){const p=row.payload as PaksapLocalMessage;manifests.set(manifest.fileId,{manifest,conversationId:row.conversationId,complete:p.fileTransferComplete===true||p.envelope.senderUid===owner,expired:!!p.envelope.expiresAtMs&&p.envelope.expiresAtMs<=Date.now()});}}
  const identity=archive.records.find(r=>r.id===`owned-vault:identity:${owner}`)?.payload as StoredIdentityBundle;
  await verifyIdentity(identity);
  const existing=await loadOwnedIdentity(owner);
  if(existing&&(existing.identitySignPub!==identity.identitySignPub||existing.ecdhPub!==identity.ecdhPub))throw new Error('This device has a different identity for that account. Nothing was overwritten.');
  // Validate ALL chunks before writing. Repeated restores are idempotent.
  const filesSeen=new Set<string>();
  for(const item of archive.attachments){const target=manifests.get(item.manifest?.fileId);if(!target||filesSeen.has(item.manifest.fileId)||JSON.stringify(target.manifest)!==JSON.stringify(item.manifest)||target.conversationId!==item.conversationId||!Array.isArray(item.chunks))throw new Error('Backup attachment mismatch.');filesSeen.add(item.manifest.fileId);const indices=new Set<number>();for(const chunk of item.chunks){if(indices.has(chunk.index))throw new Error('Duplicate attachment chunk.');indices.add(chunk.index);await verifyEncryptedFileChunk(item.manifest,chunk.index,chunk.data);let existing:Uint8Array|undefined;try{existing=await readEncryptedFileChunk(item.conversationId,item.manifest.fileId,chunk.index);}catch{/* Chunk not present. */}if(existing&&encodeEncryptedChunk(existing)!==chunk.data)throw new Error("An existing attachment has different bytes. No records were overwritten.");}if(target.complete&&indices.size!==item.manifest.chunkCount)throw new Error("Complete attachment is missing chunks in backup.");}
  if(filesSeen.size!==manifests.size)throw new Error('Backup is missing an attachment descriptor.');
  progress?.('Restoring encrypted attachments…');
  for(const item of archive.attachments)if(!manifests.get(item.manifest.fileId)?.expired)for(const chunk of item.chunks)await storeEncryptedFileChunk({conversationId:item.conversationId,fileId:item.manifest.fileId,index:chunk.index,chunkCount:item.manifest.chunkCount,data:chunk.data});
  progress?.('Restoring local records…');
  for(const row of archive.records){const p=row.payload as PaksapLocalMessage;if(p?.envelope?.expiresAtMs&&p.envelope.expiresAtMs<=Date.now())continue;await saveLocalMessage(row,true);}
  return {ownerId:owner,records:archive.records.length,attachments:archive.attachments.length};
}
