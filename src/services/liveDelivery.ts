// Bounded, online-only encrypted transport. No server mailbox.
export const LIVE_MAX_FRAME_BYTES = 768 * 1024;
export const LIVE_MAX_FILE_CHUNKS = 256; // 32 MiB; larger attachments use direct transfer.
export const LIVE_SOCKET_BUFFER_BYTES = 2 * 1024 * 1024;
export function canRelayEnvelope(e: { msgType?: unknown; ciphertext?: unknown }): boolean {
  const limit = (e.msgType === 'text' || e.msgType === 'group_update' || e.msgType === 'profile_media' || e.msgType === 'message_control' || e.msgType === 'social_update' || e.msgType === 'status_update') ? 85000 : e.msgType === 'voice_note' ? 700000 : e.msgType === 'file' ? 48000 : 0;
  return typeof e.ciphertext === 'string' && e.ciphertext.length > 0 && e.ciphertext.length <= limit;
}
// Device-only deployments may forward small authenticated encrypted messages
// while both devices are connected. They are never queued or stored on the server.
export function canRelayDeviceMessage(e: {msgType?:unknown;ciphertext?:unknown}):boolean {
  return (e.msgType==='text'||e.msgType==='voice_note')&&canRelayEnvelope(e);
}
export function isLiveFilePacket(value: unknown, sender: string, recipient: string): boolean {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  if (typeof p.fileId !== 'string' || !/^[A-Za-z0-9_-]{20,32}$/.test(p.fileId) ||
      !Number.isSafeInteger(p.index) || Number(p.index) < 0 || Number(p.index) >= LIVE_MAX_FILE_CHUNKS) return false;
  if (p.kind === 'paksap:file-ack:v1') return true;
  return p.kind === 'paksap:file-chunk:v1' && p.senderUid === sender && p.recipientUid === recipient &&
    p.conversationId === [sender, recipient].sort().join('_') &&
    Number.isSafeInteger(p.chunkCount) && Number(p.chunkCount) > Number(p.index) &&
    Number(p.chunkCount) <= LIVE_MAX_FILE_CHUNKS && typeof p.data === 'string' &&
    p.data.length > 0 && p.data.length <= 180000 && /^[A-Za-z0-9_-]+$/.test(p.data);
}
