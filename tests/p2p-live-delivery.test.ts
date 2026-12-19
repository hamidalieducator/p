import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canRelayDeviceMessage,canRelayEnvelope,isLiveFilePacket,LIVE_MAX_FILE_CHUNKS} from '../src/services/liveDelivery.ts';
import {signVoiceRecall,verifyVoiceRecall,isVoiceRecallPacket} from '../src/services/voiceRecall.ts';
import {generateIdentityBundle} from '../src/crypto/paksapCrypto.ts';

test('live relay has bounded text, voice and file frame sizes',()=>{
  assert.equal(canRelayEnvelope({msgType:'voice_note',ciphertext:'V'.repeat(450000)}),true);
  assert.equal(canRelayEnvelope({msgType:'voice_note',ciphertext:'V'.repeat(700001)}),false);
  assert.equal(canRelayEnvelope({msgType:'text',ciphertext:'T'.repeat(85001)}),false);
  assert.equal(canRelayEnvelope({msgType:'file',ciphertext:'F'.repeat(30000)}),true);
  assert.equal(canRelayEnvelope({msgType:'call_event',ciphertext:'F'}),false);
});
test('online-only file frames bind sender, recipient, conversation and size',()=>{
  const packet={kind:'paksap:file-chunk:v1',senderUid:'alice',recipientUid:'bob',conversationId:'alice_bob',fileId:'a'.repeat(24),index:0,chunkCount:2,data:'a'.repeat(174784)};
  assert.equal(isLiveFilePacket(packet,'alice','bob'),true);
  assert.equal(isLiveFilePacket(packet,'bob','alice'),false);
  assert.equal(isLiveFilePacket({...packet,conversationId:'alice_charlie'},'alice','bob'),false);
  assert.equal(isLiveFilePacket({...packet,chunkCount:LIVE_MAX_FILE_CHUNKS+1},'alice','bob'),false);
  assert.equal(isLiveFilePacket({...packet,index:2},'alice','bob'),false);
  assert.equal(isLiveFilePacket({...packet,data:'a'.repeat(180001)},'alice','bob'),false);
});
test('voice withdrawal signatures bind response, original message, and destination',async()=>{
  const alice=await generateIdentityBundle(),bob=await generateIdentityBundle();
  const packet=await signVoiceRecall({kind:'paksap:voice-recall:v1',senderUid:'alice',recipientUid:'bob',messageId:'voice1',originalSignature:'original'},alice.identitySignPrivJwk);
  assert.equal(isVoiceRecallPacket(packet),true);
  assert.equal(await verifyVoiceRecall(packet,alice.identitySignPub),true);
  assert.equal(await verifyVoiceRecall(packet,bob.identitySignPub),false);
  assert.equal(await verifyVoiceRecall({...packet,messageId:'voice2'},alice.identitySignPub),false);
  assert.equal(await verifyVoiceRecall({...packet,originalSignature:'other'},alice.identitySignPub),false);
  const result=await signVoiceRecall({kind:'paksap:voice-recall-result:v1',senderUid:'bob',recipientUid:'alice',messageId:'voice1',originalSignature:'original',outcome:'withdrawn'},bob.identitySignPrivJwk);
  assert.equal(await verifyVoiceRecall(result,bob.identitySignPub),true);
  assert.equal(await verifyVoiceRecall({...result,outcome:'not-confirmed'},bob.identitySignPub),false);
});

test('device-only online fallback is limited to encrypted text and voice, not files or control traffic',()=>{
 for(const msgType of ['text','voice_note'])assert.equal(canRelayDeviceMessage({msgType,ciphertext:'abc'}),true);
 for(const msgType of ['file','group_update','profile_media','message_control','status_update','social_update','call_event'])assert.equal(canRelayDeviceMessage({msgType,ciphertext:'abc'}),false);
 assert.equal(canRelayDeviceMessage({msgType:'text',ciphertext:''}),false);
 assert.equal(canRelayDeviceMessage({msgType:'voice_note',ciphertext:'X'.repeat(700001)}),false);
});
