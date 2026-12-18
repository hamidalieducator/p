/** Local-only outgoing queue state. No content is sent to a mailbox/server.
 * Record the E2EE envelope and local plaintext in encrypted history before
 * attempting transport; only an acknowledgement retires the pending flag.
 */
import type { EncryptedMessageEnvelope } from '../types/paksap';
import type { VoiceRecallPacket,VoiceRecallState } from './voiceRecall';
import type { LocalHistoryRecord } from './localEncryptedHistory';

export type PaksapLocalMessage = {
  envelope: EncryptedMessageEnvelope;
  plaintext: string;
  verifiedSignature: boolean;
  fileTransferComplete?: boolean;
  pendingDelivery?: boolean;
  deliveryAttempted?: boolean;
  voiceUnseen?: boolean;
  textUnseen?: boolean;
  edited?: boolean;
  reaction?: string;
  reactionRevision?: number;
  editRequest?: {id:string;text:string};
  editState?: 'requested' | 'not-confirmed';
  lastEditId?: string;
  editRevision?: number;
  voiceRecallState?: VoiceRecallState;
  voiceRecallRequest?: VoiceRecallPacket;
};

export function isPendingDelivery(row: LocalHistoryRecord<PaksapLocalMessage>, owner: string, peer: string, now = Date.now()): boolean {
  const message = row.payload;
  const envelope = message?.envelope;
  return Boolean(row.ownerId === owner && envelope && envelope.senderUid === owner &&
    envelope.recipientUid === peer && message.pendingDelivery === true &&
    (!envelope.expiresAtMs || envelope.expiresAtMs > now));
}

export function applyDeliveryReceipt(message: PaksapLocalMessage, owner: string, peer: string,
    status: 'delivered' | 'read'): PaksapLocalMessage | null {
  const envelope = message.envelope;
  if (envelope.senderUid !== owner || envelope.recipientUid !== peer) return null;
  // A file descriptor is not evidence of complete file delivery.
  if (envelope.msgType === 'file' && message.fileTransferComplete !== true) return null;
  return { ...message, pendingDelivery: false, envelope: { ...envelope,
    status: envelope.status === 'read' ? 'read' : status } };
}

export function completeQueuedFile(message: PaksapLocalMessage): PaksapLocalMessage {
  return { ...message, pendingDelivery: false, fileTransferComplete: true,
    envelope: { ...message.envelope, status: message.envelope.status === 'read' ? 'read' : 'delivered' } };
}
