import type { EncryptedMessageEnvelope } from '../types/paksap';
import type { PaksapLocalMessage } from './deviceOutbox';

export const AFTER_SEEN = -1;
export function validRetentionSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && (value === AFTER_SEEN || value >= 0 && value <= 7776000);
}
type RetentionMetadata = Pick<EncryptedMessageEnvelope, 'id'|'msgType'|'createdAtMs'|'expiresAtMs'|'retention'>;
export function retentionMetadata(seconds:number, id:string, msgType:EncryptedMessageEnvelope['msgType'], createdAtMs:number):RetentionMetadata {
  const protectedMessage = ['text','voice_note','file'].includes(msgType);
  const mode = protectedMessage && validRetentionSeconds(seconds) ? seconds : 0;
  return { id, msgType, createdAtMs, expiresAtMs:mode>0?createdAtMs+mode*1000:0,
    ...(mode===AFTER_SEEN?{retention:'seen' as const}:mode>0?{retention:'timer' as const}:{}) };
}
export function retentionBinding(message:RetentionMetadata):string|undefined {
  if(!message.retention)return undefined;
  return JSON.stringify([message.id,message.msgType,message.createdAtMs,message.expiresAtMs,message.retention]);
}
export function validRetention(message:RetentionMetadata):boolean {
  if(!Number.isSafeInteger(message.createdAtMs)||!Number.isSafeInteger(message.expiresAtMs)||message.expiresAtMs<0)return false;
  if(message.retention===undefined)return true;
  if(!['text','voice_note','file'].includes(message.msgType))return false;
  return message.retention==='seen'?message.expiresAtMs===0:message.retention==='timer'&&message.expiresAtMs>message.createdAtMs&&message.expiresAtMs-message.createdAtMs<=7776000000;
}
export function shouldBurn(message:PaksapLocalMessage, owner:string, peer:string, session?:string):boolean {
  const e=message.envelope;
  return !message.burned&&message.verifiedSignature&&e.retention==='seen'&&e.senderUid===peer&&e.recipientUid===owner&&
    !!message.seenSession&&(session===undefined||message.seenSession!==session);
}
export function burnMatches(message:PaksapLocalMessage, owner:string, peer:string, signature:string) {
  const e=message.envelope;
  return message.verifiedSignature&&e.retention==='seen'&&e.senderUid===owner&&e.recipientUid===peer&&e.signature===signature;
}
export function burnedMessage(message:PaksapLocalMessage, notify:boolean):PaksapLocalMessage {
  // Keep only the non-content envelope header needed to reject replay and bind
  // an authenticated deletion notice. Never retain decryption keys or plaintext.
  return {envelope:{...message.envelope,ciphertext:'',iv:'',ephemeralPub:''},plaintext:'',verifiedSignature:true,
    burned:true,burnNoticePending:notify,pendingDelivery:false};
}
