import {base64UrlToBytes,bytesToBase64Url,importEcdsaPrivate,importEcdsaPublic} from '../crypto/cryptoPrimitives.ts';
export type VoiceRecallState='requested'|'withdrawn'|'not-confirmed';
export type VoiceRecallPacket={
  kind:'paksap:voice-recall:v1'|'paksap:voice-recall-result:v1';
  senderUid:string;recipientUid:string;messageId:string;originalSignature:string;
  outcome?:'withdrawn'|'not-confirmed';signature:string;
};
const id=/^[A-Za-z0-9_-]{1,128}$/;
const sig=/^[A-Za-z0-9_-]{1,512}$/;
export function isVoiceRecallPacket(v:unknown):v is VoiceRecallPacket{
  if(!v||typeof v!=='object')return false;
  const p=v as VoiceRecallPacket;
  return typeof p.senderUid==='string'&&id.test(p.senderUid)&&typeof p.recipientUid==='string'&&id.test(p.recipientUid)&&
    typeof p.messageId==='string'&&id.test(p.messageId)&&typeof p.originalSignature==='string'&&sig.test(p.originalSignature)&&
    typeof p.signature==='string'&&sig.test(p.signature)&&
    ((p.kind==='paksap:voice-recall:v1'&&p.outcome===undefined)||(p.kind==='paksap:voice-recall-result:v1'&&(p.outcome==='withdrawn'||p.outcome==='not-confirmed')));
}
const bytes=(p:Omit<VoiceRecallPacket,'signature'>)=>new TextEncoder().encode(JSON.stringify([p.kind,p.senderUid,p.recipientUid,p.messageId,p.originalSignature,p.outcome||'']));
export async function signVoiceRecall(p:Omit<VoiceRecallPacket,'signature'>,key:JsonWebKey):Promise<VoiceRecallPacket>{
  const signed=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},await importEcdsaPrivate(key),bytes(p));
  return {...p,signature:bytesToBase64Url(new Uint8Array(signed))};
}
export async function verifyVoiceRecall(p:VoiceRecallPacket,key:string):Promise<boolean>{
  try{return isVoiceRecallPacket(p)&&await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},await importEcdsaPublic(key),base64UrlToBytes(p.signature),bytes(p));}catch{return false;}
}
