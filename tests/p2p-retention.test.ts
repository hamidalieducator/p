import test from 'node:test';
import assert from 'node:assert/strict';
import { generateIdentityBundle,encryptMessageForPeer,decryptMessageEnvelope } from '../src/crypto/paksapCrypto.ts';
import { retentionMetadata,retentionBinding,validRetention,shouldBurn,burnMatches,burnedMessage } from '../src/services/messageRetention.ts';
import { OwnedAccountStore } from '../src/server/ownedAccountStore.ts';
import { parseMessageControl,MESSAGE_CONTROL_PREFIX } from '../src/services/messageActions.ts';
import type { PaksapLocalMessage } from '../src/services/deviceOutbox.ts';

test('retention is bound to signed encrypted content; downgrades or ID changes are rejected',async()=>{
  const sender=await generateIdentityBundle(),recipient=await generateIdentityBundle();
  for(const seconds of [-1,86400,604800]){
    const meta=retentionMetadata(seconds,'msg_test','text',Date.now());
    assert(validRetention(meta));
    const env=await encryptMessageForPeer({senderUid:'alice',recipientUid:'bob',plaintext:'private message',ratchetCounter:1,senderIdentity:sender,recipientEcdhPub:recipient.ecdhPub,retentionBinding:retentionBinding(meta)});
    const input={senderUid:'alice',recipientUid:'bob',...env,myIdentity:recipient,senderIdentitySignPub:sender.identitySignPub};
    assert.equal((await decryptMessageEnvelope({...input,retentionBinding:retentionBinding(meta)})).plaintext,'private message');
    assert.equal((await decryptMessageEnvelope(input)).verifiedSignature,false);
    assert.equal((await decryptMessageEnvelope({...input,retentionBinding:retentionBinding({...meta,id:'altered'})})).verifiedSignature,false);
  }
  assert.equal(retentionMetadata(-1,'control','message_control',Date.now()).retention,undefined);
});
test('only viewed messages burn, while unread and ordinary messages stay; tombstones contain no content',()=>{
  const meta=retentionMetadata(-1,'msg_test','file',Date.now());
  const row:PaksapLocalMessage={envelope:{...meta,senderUid:'alice',recipientUid:'bob',ciphertext:'secret',iv:'iv',ephemeralPub:'public',signature:'signed-message',ratchetCounter:1,status:'delivered'},plaintext:'encrypted manifest with private file key',verifiedSignature:true,pendingDelivery:false};
  assert(!shouldBurn(row,'bob','alice'));
  const viewed={...row,seenSession:'old-view'};
  assert(shouldBurn(viewed,'bob','alice'));
  assert(!shouldBurn(viewed,'bob','alice','old-view'));
  assert(shouldBurn(viewed,'bob','alice','new-view'));
  assert(!shouldBurn(viewed,'alice','bob'));
  assert(!shouldBurn({...viewed,envelope:{...viewed.envelope,retention:undefined}},'bob','alice'));
  assert(burnMatches(viewed,'alice','bob','signed-message'));
  assert(!burnMatches(viewed,'alice','bob','forged'));
  const burned=burnedMessage(viewed,true);
  assert(burned.burned&&burned.burnNoticePending);
  assert.equal(burned.plaintext,'');assert.equal(burned.envelope.ciphertext,'');assert.equal(burned.envelope.iv,'');
  assert(!shouldBurn(burned,'bob','alice'));
  assert.equal(parseMessageControl(MESSAGE_CONTROL_PREFIX+JSON.stringify({action:'burn',targetId:'msg_test',signature:'a'.repeat(86)}))?.action,'burn');
});
test('existing provider sessions are not evicted by additional logins',()=>{
  const store=new OwnedAccountStore(':memory:');
  try{
    const sessions=Array.from({length:12},()=>store.loginGoogle('rolling-google','Test User'));
    for(const session of sessions)assert.equal(store.verify(session.token)?.account.uid,sessions[0].account.uid);
    assert.equal(store.listSessions(sessions[11].token).length,12);
  }finally{store.close();}
});
test('more than ten password sessions succeed without evicting any device',async()=>{
  const store=new OwnedAccountStore(':memory:');
  try{
    const input={username:'rolling_password',displayName:'User',password:'a unique passphrase, for tests!'};
    const sessions=[await store.register(input)];
    // Every valid login is in the same rate-limit window, including a burst.
    sessions.push(...await Promise.all(Array.from({length:12},()=>store.login(input))));
    assert.equal(store.listSessions(sessions[12].token).length,13);
    assert(sessions.every(s=>store.verify(s.token)?.account.uid===sessions[0].account.uid));
    assert.equal(store.revokeOtherSessions(sessions[12].token),12);
    assert.equal(store.listSessions(sessions[12].token).length,1);
  }finally{store.close();}
});
test('shared preference and deletion markers are isolated to authenticated conversation participants',()=>{
  const store=new OwnedAccountStore(':memory:');
  try{
    const alice=store.loginGoogle('alice-fixture','Alice').account.uid,bob=store.loginGoogle('bob-fixture','Bob').account.uid,carol=store.loginGoogle('carol-fixture','Carol').account.uid;
    assert.equal(store.retention.policy(alice,bob),null);
    assert.equal(store.retention.setPolicy(alice,bob,-1),-1);
    assert.equal(store.retention.policy(bob,alice),-1);
    assert.equal(store.retention.policy(carol,bob),null);
    assert.throws(()=>store.retention.setPolicy(alice,bob,-2));
    const signature='a'.repeat(86);
    store.retention.burn(bob,alice,'msg_test',signature);
    store.retention.burn(bob,alice,'msg_test',signature);
    const expected=[{senderUid:alice,recipientUid:bob,messageId:'msg_test',signature}];
    assert.deepEqual(store.retention.check(alice,bob,['msg_test']),expected);
    assert.deepEqual(store.retention.check(bob,alice,['msg_test']),expected);
    assert.deepEqual(store.retention.check(carol,alice,['msg_test']),[]);
    assert.deepEqual(store.retention.check(alice,bob,['other']),[]);
  }finally{store.close();}
});
