import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const transfer = readFileSync(new URL('../src/services/paksapFileTransfer.ts', import.meta.url), 'utf8');
const hook = readFileSync(new URL('../src/hooks/usePaksapEngine.ts', import.meta.url), 'utf8');
const transport = readFileSync(new URL('../src/services/p2pDataChannel.ts', import.meta.url), 'utf8');
const appConfig = JSON.parse(readFileSync(new URL('../firebase-applet-config.json', import.meta.url), 'utf8')) as Record<string, unknown>;

test('file service has no cloud storage or server network dependency', () => {
  assert.doesNotMatch(transfer, /firebase\/storage|uploadBytesResumable|getBytes\(|deleteObject\(|fetch\(/);
  assert.match(transfer, /indexedDB\.open/);
  assert.match(transfer, /AES-GCM/);
  assert.match(transfer, /SHA-256/);
  assert.equal('storageBucket' in appConfig, false);
});

test('sender transfers encrypted chunks over DataChannel and persists them locally for resume', () => {
  assert.match(hook, /kind: 'paksap:file-chunk:v1'/);
  assert.match(hook, /kind: 'paksap:file-ack:v1'/);
  assert.match(hook, /sendWithBackpressure\(peerUid, packet\)/);
  assert.match(hook, /const resumeFileTransfer = async/);
  assert.match(hook, /readEncryptedFileChunk\(status\?\.sourceConversationId\?\?conversationId, manifest\.fileId, index\)/);
});

test('file sender does not write attachment messages to Firestore or persist them in a server mailbox', () => {
  const start = hook.indexOf('const sendFile = async');
  const end = hook.indexOf('const downloadFile = async', start);
  assert.ok(start >= 0 && end > start);
  const section = hook.slice(start, end);
  assert.doesNotMatch(section, /setDoc\(|chat:envelope|uploadEncryptedFile/);
  assert.match(section, /transport\.send\(peerUid/);
  assert.match(section, /transmitStoredFileChunks/);
});

test('receiver authenticates file descriptor before accepting chunks and acknowledges stored chunks', () => {
  assert.match(hook, /row\.payload\.envelope\.msgType === 'file'/);
  assert.match(hook, /isValidFileManifest\(candidate\)/);
  assert.match(hook, /await verifyEncryptedFileChunk\(manifest, index, packet\.data\)/);
  assert.ok(hook.indexOf('await verifyEncryptedFileChunk(manifest, index, packet.data)') < hook.indexOf('await storeEncryptedFileChunk({ conversationId, fileId, index, chunkCount, data: packet.data })'));
  assert.match(hook, /await storeEncryptedFileChunk/);
  assert.match(hook, /kind: 'paksap:file-ack:v1'/);
});

test('DataChannel file transfer applies bounded buffering and retries chunk acknowledgements', () => {
  assert.match(transport, /async sendWithBackpressure/);
  assert.match(transport, /bufferedAmount/);
  assert.match(transport, /FRAGMENT_KIND/);
  assert.match(transport, /pending\.received === pending\.count/);
  assert.match(hook, /attempt < 3/);
  assert.match(hook, /8_000/);
});

test('file chunks round-trip through AES-GCM with authenticated SHA-256 metadata', async () => {
  const { webcrypto } = await import('node:crypto');
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  const { createEncryptedFileManifest, encryptFileChunk, isValidFileManifest, verifyEncryptedFileChunk, encodeEncryptedChunk } = await import('../src/services/paksapFileTransfer.ts');
  const plain = new TextEncoder().encode('PAKSAP encrypted direct transfer test');
  const file = new File([plain], 'paksap-test.txt', { type: 'text/plain' });
  const manifest = await createEncryptedFileManifest({ file, conversationId: 'conversation_123', senderUid: 'alice_uid', recipientUid: 'bob_uid' });
  const encrypted = await encryptFileChunk(file, manifest, 0);
  await verifyEncryptedFileChunk(manifest, 0, encodeEncryptedChunk(encrypted));
  const corrupted = encrypted.slice();
  corrupted[0] ^= 0xff;
  await assert.rejects(() => verifyEncryptedFileChunk(manifest, 0, encodeEncryptedChunk(corrupted)));
  const rawKey = Uint8Array.from(atob(manifest.key.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
  const prefix = Uint8Array.from(atob(manifest.fileId.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0)).slice(0, 8);
  const iv = new Uint8Array(12);
  iv.set(prefix);
  new DataView(iv.buffer).setUint32(8, 0, false);
  const decrypted = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv,
    additionalData: new TextEncoder().encode(`${manifest.fileId}:0:${manifest.size}`),
  }, key, encrypted);
  assert.equal(new TextDecoder().decode(decrypted), 'PAKSAP encrypted direct transfer test');
  assert.equal(isValidFileManifest(manifest), true);
  assert.equal(manifest.chunkHashes?.length, 1);
  const changedFile = new File([new TextEncoder().encode('PAKSAP tampered direct transfer test')], 'paksap-test.txt', { type: 'text/plain' });
  await assert.rejects(() => encryptFileChunk(changedFile, manifest, 0), /source file changed/i);
});

test('DataChannel transport fragments and reassembles large application packets', async () => {
  const { webcrypto } = await import('node:crypto');
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  class FakeChannel {
    label = 'paksap-chat-v1';
    ordered = true;
    readyState = 'open';
    bufferedAmount = 0;
    bufferedAmountLowThreshold = 0;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    peer?: FakeChannel;
    listeners = new Map<string, Set<() => void>>();
    send(data: string) { this.peer?.onmessage?.({ data }); }
    close() { this.readyState = 'closed'; this.onclose?.(); for (const fn of this.listeners.get('close') || []) fn(); }
    addEventListener(name: string, fn: () => void) { const set = this.listeners.get(name) || new Set(); set.add(fn); this.listeners.set(name, set); }
    removeEventListener(name: string, fn: () => void) { this.listeners.get(name)?.delete(fn); }
  }
  class FakePeerConnection {
    static instances: FakePeerConnection[] = [];
    connectionState = 'new';
    signalingState = 'stable';
    localDescription: { type: string; sdp: string } | null = null;
    onicecandidate: ((event: any) => void) | null = null;
    onconnectionstatechange: (() => void) | null = null;
    ondatachannel: ((event: { channel: FakeChannel }) => void) | null = null;
    channel?: FakeChannel;
    constructor() { FakePeerConnection.instances.push(this); }
    createDataChannel() { this.channel = new FakeChannel(); return this.channel; }
    async createOffer() { return { type: 'offer', sdp: 'fake-offer' }; }
    async createAnswer() { return { type: 'answer', sdp: 'fake-answer' }; }
    async setLocalDescription(description: { type: string; sdp?: string }) { this.localDescription = { type: description.type, sdp: description.sdp || 'fake' }; this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable'; }
    async setRemoteDescription() { this.signalingState = 'stable'; }
    async addIceCandidate() { return undefined; }
    close() { this.connectionState = 'closed'; }
  }
  Object.defineProperty(globalThis, 'RTCPeerConnection', { value: FakePeerConnection, configurable: true });
  const { P2PDataChannelTransport } = await import('../src/services/p2pDataChannel.ts');
  let offer: any;
  let received: unknown;
  const sender = new P2PDataChannelTransport({ enablePsp:false, iceServers: [], getLocalUid: () => 'alice', sendSignal: signal => { offer = signal; }, onMessage: () => undefined, maxMessageBytes: 1024 * 1024 });
  const receiver = new P2PDataChannelTransport({ enablePsp:false, iceServers: [], getLocalUid: () => 'bob', sendSignal: () => undefined, onMessage: (_peer, payload) => { received = payload; }, maxMessageBytes: 1024 * 1024 });
  await sender.connect('bob');
  await receiver.handleSignal({ type: 'rtc:offer', fromUid: 'alice', sessionId: offer.sessionId, sdp: offer.sdp });
  const senderChannel = FakePeerConnection.instances[0].channel!;
  const receiverPc = FakePeerConnection.instances[1];
  const receiverChannel = new FakeChannel();
  senderChannel.peer = receiverChannel;
  receiverChannel.peer = senderChannel;
  receiverPc.ondatachannel?.({ channel: receiverChannel });
  const payload = { kind: 'large-test', content: 'x'.repeat(18_000) };
  sender.send('bob', payload);
  assert.deepEqual(received, payload);
  const secondPayload = { kind: 'large-backpressure-test', content: 'y'.repeat(96_000) };
  await sender.sendWithBackpressure('bob', secondPayload);
  assert.deepEqual(received, secondPayload);
  const maxDescriptor={kind:'large-attachment-descriptor-fixture',content:'z'.repeat(920_000)};
  await sender.sendWithBackpressure('bob',maxDescriptor);
  assert.deepEqual(received,maxDescriptor);

  sender.closeAll();
  receiver.closeAll();
});

test('5 GB boundary is accepted without enlarging the 1 MiB message transport or changing the legacy format',async()=>{
  const { HASHED_MANIFEST_MAX_BYTES:MAX_FILE_BYTES,LEGACY_MAX_FILE_BYTES,FILE_CHUNK_BYTES,LARGE_FILE_CHUNK_BYTES,fileChunkSize,isValidFileManifest,freezeFileManifest,encryptFileChunk,verifyEncryptedFileChunk,encodeEncryptedChunk,createEncryptedFileManifest,downloadEncryptedFile }=await import('../src/services/paksapFileTransfer.ts');
  const {generateIdentityBundle,encryptMessageForPeer,decryptMessageEnvelope}=await import('../src/crypto/paksapCrypto.ts');
  const {sha256Hex}=await import('../src/crypto/cryptoPrimitives.ts');
  const MAX_FILE_CHUNKS=MAX_FILE_BYTES/LARGE_FILE_CHUNK_BYTES;
  assert.equal(MAX_FILE_BYTES,5*1024**3);
  assert.equal(fileChunkSize(LEGACY_MAX_FILE_BYTES),FILE_CHUNK_BYTES);
  assert.equal(fileChunkSize(LEGACY_MAX_FILE_BYTES+1),LARGE_FILE_CHUNK_BYTES);
  assert.equal(fileChunkSize(MAX_FILE_BYTES+1),LARGE_FILE_CHUNK_BYTES);
  // Simulate a 5 GiB source without allocating or reading 5 GiB during CI.
  // The final real 512 KiB chunk is encrypted and authenticated at its exact offset.
  const data=new Uint8Array(LARGE_FILE_CHUNK_BYTES).fill(91);
  const hash=await sha256Hex(data);
  const fileId=encodeEncryptedChunk(crypto.getRandomValues(new Uint8Array(16)));
  const key=encodeEncryptedChunk(crypto.getRandomValues(new Uint8Array(32)));
  const manifest=freezeFileManifest({version:1,fileId,name:'five-gigabytes.bin',mimeType:'application/octet-stream',size:MAX_FILE_BYTES,chunkSize:LARGE_FILE_CHUNK_BYTES,chunkCount:MAX_FILE_CHUNKS,chunkHashes:Array(MAX_FILE_CHUNKS).fill(hash),key,storagePath:`conversations/alice_bob/files/alice/bob/${fileId}`});
  assert.equal(manifest.chunkCount,10240);
  assert.equal(isValidFileManifest(manifest),true);
  assert.equal(isValidFileManifest({...manifest,size:MAX_FILE_BYTES+1}),false);
  assert.equal(isValidFileManifest({...manifest,chunkSize:FILE_CHUNK_BYTES}),false);
  assert.equal(isValidFileManifest({...manifest,chunkCount:MAX_FILE_CHUNKS+1}),false);
  const requested:number[][]=[];
  const fixture={size:MAX_FILE_BYTES,slice(start:number,end:number){requested.push([start,end]);return new Blob([data]);}} as unknown as File;
  const final=await encryptFileChunk(fixture,manifest,MAX_FILE_CHUNKS-1);
  assert.deepEqual(requested,[[MAX_FILE_BYTES-LARGE_FILE_CHUNK_BYTES,MAX_FILE_BYTES]]);
  assert.equal(final.byteLength,LARGE_FILE_CHUNK_BYTES+16);
  await verifyEncryptedFileChunk(manifest,MAX_FILE_CHUNKS-1,encodeEncryptedChunk(final));
  await assert.rejects(()=>verifyEncryptedFileChunk(manifest,0,encodeEncryptedChunk(final)));
  const packet={kind:'paksap:file-chunk:v1',conversationId:'alice_bob',senderUid:'alice',recipientUid:'bob',fileId,index:MAX_FILE_CHUNKS-1,chunkCount:MAX_FILE_CHUNKS,data:encodeEncryptedChunk(final)};
  assert.ok(Buffer.byteLength(JSON.stringify(packet))<1024*1024);
  const sender=await generateIdentityBundle(),recipient=await generateIdentityBundle();
  const plaintext='PAKSAP_FILE_V1:'+JSON.stringify(manifest);
  const encrypted=await encryptMessageForPeer({senderUid:'alice',recipientUid:'bob',plaintext,ratchetCounter:1,senderIdentity:sender,recipientEcdhPub:recipient.ecdhPub});
  const envelope={id:'manifest_fixture',senderUid:'alice',recipientUid:'bob',...encrypted,msgType:'file',status:'sent',expiresAtMs:0,createdAtMs:Date.now()};
  assert.ok(Buffer.byteLength(JSON.stringify({kind:'paksap:message:v1',envelope}))<1024*1024);
  const opened=await decryptMessageEnvelope({senderUid:'alice',recipientUid:'bob',...encrypted,myIdentity:recipient,senderIdentitySignPub:sender.identitySignPub});
  assert.equal(opened.verifiedSignature,true);assert.equal(opened.plaintext,plaintext);
  await assert.rejects(()=>downloadEncryptedFile(manifest),/streaming download/);
  const oversize={size:2**32*LARGE_FILE_CHUNK_BYTES+1,slice(){throw Error('Oversized file was read');}} as unknown as File;
  await assert.rejects(()=>createEncryptedFileManifest({file:oversize,conversationId:'alice_bob',senderUid:'alice',recipientUid:'bob'}),/chunk counter/);
});

test('10 GiB and protocol-address-space descriptors stay compact; authenticated final chunk rejects tampering and wrong addresses',async()=>{
  const {createEncryptedFileManifest,encryptFileChunk,verifyEncryptedFileChunk,encodeEncryptedChunk,isValidFileManifest,MAX_FILE_BYTES,LARGE_FILE_CHUNK_BYTES,fileChunkSize}=await import('../src/services/paksapFileTransfer');
  for(const size of [10*1024**3,MAX_FILE_BYTES]){
    let reads=0;
    const bytes=new Uint8Array(LARGE_FILE_CHUNK_BYTES).fill(22);
    const file={name:'huge.bin',type:'application/octet-stream',size,slice(a:number,b:number){reads++;assert.equal(a,size-LARGE_FILE_CHUNK_BYTES);assert.equal(b,size);return new Blob([bytes]);}} as unknown as File;
    const m=await createEncryptedFileManifest({file,conversationId:'alice_bob',senderUid:'alice',recipientUid:'bob'});
    assert.equal(m.version,2);assert.equal(m.chunkHashes.length,0);assert.equal(reads,0);
    assert.ok(JSON.stringify(m).length<1000);
    const n=m.chunkCount-1,encrypted=await encryptFileChunk(file,m,n);
    await verifyEncryptedFileChunk(m,n,encodeEncryptedChunk(encrypted));
    await assert.rejects(()=>verifyEncryptedFileChunk(m,0,encodeEncryptedChunk(encrypted)));
    encrypted[1]^=1;await assert.rejects(()=>verifyEncryptedFileChunk(m,n,encodeEncryptedChunk(encrypted)));
    assert.equal(isValidFileManifest({...m,size:MAX_FILE_BYTES+1}),false);
    assert.equal(isValidFileManifest({...m,version:1}),false);
  }
  assert.throws(()=>fileChunkSize(MAX_FILE_BYTES+1),/chunk counter/);
});
