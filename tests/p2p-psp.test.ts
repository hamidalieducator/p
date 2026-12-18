import test from 'node:test';
import assert from 'node:assert/strict';
import {encodePspPayload,decodePspPayload,PspEncoder,PspDecoder,PSP_HEADER_BYTES,PSP_MAX_PACKET_BYTES,PSP_FRAGMENT_BYTES,pspWireBytes} from '../src/services/psp/codec.ts';
import {generateIdentityBundle,encryptMessageForPeer,decryptMessageEnvelope} from '../src/crypto/paksapCrypto.ts';
import {encodeEncryptedChunk} from '../src/services/paksapFileTransfer.ts';
import {randomBytes} from 'node:crypto';

const id='00'.repeat(16);
const packet=(size=128*1024+16)=>({kind:'paksap:file-chunk:v1',conversationId:'alice_bob',senderUid:'alice',recipientUid:'bob',fileId:'test-file',index:2,chunkCount:3,data:randomBytes(size).toString('base64url')});
function roundtrip(value:unknown){const p=encodePspPayload(value);const tx=new PspEncoder(id),rx=new PspDecoder(id);let decoded:unknown;for(const frame of tx.frames(p))decoded=rx.accept(frame)??decoded;return decoded;}

test('PSP reconstructs signed AES-GCM envelope exactly and recipient verifies/decrypts it',async()=>{
  const alice=await generateIdentityBundle(),bob=await generateIdentityBundle();
  const plaintext='PSP/1 encrypted message — سلام!';
  const e=await encryptMessageForPeer({senderUid:'alice',recipientUid:'bob',plaintext,ratchetCounter:1,senderIdentity:alice,recipientEcdhPub:bob.ecdhPub});
  const original={kind:'paksap:message:v1',envelope:{...e,id:'msg',senderUid:'alice',recipientUid:'bob'}};
  assert.equal(encodePspPayload(original).type,2);
  const reconstructed=roundtrip(original) as typeof original;
  assert.deepEqual(reconstructed,original);
  const decrypted=await decryptMessageEnvelope({...reconstructed.envelope,myIdentity:bob,senderIdentitySignPub:alice.identitySignPub});
  assert.equal(decrypted.plaintext,plaintext);assert.equal(decrypted.verifiedSignature,true);
});
test('encrypted chunk and control losslessly reconstruct, binary lowers actual frame overhead',()=>{
  for(const size of [128*1024+16,512*1024+16]){
    const p=packet(size),body=encodePspPayload(p);
    assert.equal(body.type,3);assert.deepEqual(roundtrip(p),p);
    const json=Buffer.byteLength(JSON.stringify(p));assert.ok(pspWireBytes(body.bytes.length)<json*.77);
  }
  const receipt={kind:'paksap:receipt:v1',messageId:'abc',status:'read'};
  assert.deepEqual(roundtrip(receipt),receipt);
});
test('replays, wrong sessions, malformed lengths and reassembly order fail closed',()=>{
  const value=packet(),encoded=encodePspPayload(value),sender=new PspEncoder(id),receiver=new PspDecoder(id);
  const frames=[...sender.frames(encoded)];
  assert.throws(()=>new PspDecoder('01'.repeat(16)).accept(frames[0]),/session/);
  assert.throws(()=>receiver.accept(frames[1]),/reassembly/);
  const malformed=frames[0].slice(0);new DataView(malformed).setUint32(52,0xffffffff);
  assert.throws(()=>receiver.accept(malformed));
  assert.equal(receiver.accept(frames[0]),null);
  assert.throws(()=>receiver.accept(frames[0]),/replayed/);
  let result:unknown;for(const frame of frames.slice(1))result=receiver.accept(frame)??result;
  assert.deepEqual(result,value);
  assert.throws(()=>receiver.accept(frames.at(-1)!),/replayed/);
  assert.throws(()=>receiver.accept(new ArrayBuffer(PSP_HEADER_BYTES)));
  const bad=encoded.bytes.slice();new DataView(bad.buffer).setUint32(0,0xffffffff);
  assert.throws(()=>decodePspPayload(3,bad));
});
test('bounded reassembly supports interleaved priority control and rejects expired packets',()=>{
  const now={v:100};const tx=new PspEncoder(id),rx=new PspDecoder(id,PSP_MAX_PACKET_BYTES,()=>now.v);
  const chunk=packet();const it=tx.frames(encodePspPayload(chunk));
  assert.equal(rx.accept(it.next().value!),null);
  const control={kind:'paksap:receipt:v1',messageId:'a',status:'read'};
  assert.deepEqual(rx.accept(tx.frames(encodePspPayload(control)).next().value!),control);
  let result:unknown;for(const frame of it)result=rx.accept(frame)??result;
  assert.deepEqual(result,chunk);
  const expired=tx.frames(encodePspPayload(chunk));rx.accept(expired.next().value!);
  now.v+=61_000;
  assert.throws(()=>rx.accept(expired.next().value!),/reassembly/);
});
test('PSP parser refuses expanded legacy overflow, trailing fields and oversized messages',()=>{
  const p=packet(512*1024+16),body=encodePspPayload(p);
  assert.throws(()=>decodePspPayload(body.type,body.bytes,body.bytes.length),/Expanded/);
  const extra=new Uint8Array(body.bytes.length+1);extra.set(body.bytes);
  assert.throws(()=>decodePspPayload(body.type,extra),/Trailing/);
  assert.throws(()=>encodePspPayload({kind:'control',value:'x'.repeat(PSP_MAX_PACKET_BYTES)}));
});
