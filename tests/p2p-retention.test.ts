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
test('rolling ten active Google sessions evicts first and second without changing account identity',()=>{
  const store=new OwnedAccountStore(':memory:');
  try{
    const sessions=Array.from({length:12},()=>store.loginGoogle('rolling-google','Test User'));
    assert(!store.verify(sessions[0].token));assert(!store.verify(sessions[1].token));
    for(const session of sessions.slice(2)){assert.equal(store.verify(session.token)?.account.uid,sessions[0].account.uid);}
    assert.equal(store.listSessions(sessions[11].token).length,10);
  }finally{store.close();}
});
test('rolling ten password sessions keeps most recent logins',async()=>{
  const store=new OwnedAccountStore(':memory:');
  try{
    const input={username:'rolling_password',displayName:'User',password:'a unique passphrase, for tests!'};
    const first=await store.register(input);
    // Preserve normal brute-force limits: use distinct time windows after eight attempts.
    let clock=Date.now();
    // Separate fixture uses an injected clock and tests the same password-login path.
    const timed=new OwnedAccountStore(':memory:',()=>clock);
    try{
      const sessions=[await timed.register(input)];
      for(let i=1;i<12;i++){clock+=16*60_000;sessions.push(await timed.login(input));}
      assert(!timed.verify(sessions[0].token));assert(!timed.verify(sessions[1].token));
      assert.equal(timed.listSessions(sessions[11].token).length,10);
      assert(sessions.slice(2).every(s=>timed.verify(s.token)));
    }finally{timed.close();}
    assert(store.verify(first.token));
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
