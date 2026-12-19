import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {canRelayDeviceMessage} from '../src/services/liveDelivery.ts';
const hook=readFileSync(new URL('../src/hooks/usePaksapEngine.ts',import.meta.url),'utf8');
const server=readFileSync(new URL('../server.ts',import.meta.url),'utf8');
test('device-only text and voice can use an authenticated online fallback while files remain direct',()=>{
  for(const msgType of ['text','voice_note'])assert.ok(canRelayDeviceMessage({msgType,ciphertext:'encrypted'}));
  for(const msgType of ['file','group_update','profile_media','message_control','call_event'])assert.equal(canRelayDeviceMessage({msgType,ciphertext:'encrypted'}),false);
  assert.equal(canRelayDeviceMessage({msgType:'text',ciphertext:'X'.repeat(85001)}),false);
  assert.match(server,/deviceOnly&&e\?\.msgType!==.*canRelayDeviceMessage\(e\)/);
  assert.match(hook,/const relay=\(canRelayDeviceMessage\(envelope\)/);
});
test('outbox still prefers direct delivery and removes pending state only upon recipient receipt',()=>{
  assert.match(hook,/const preferRelay=relay&&\(!direct\|\|Boolean\(outboxAttemptRef\.current\.get\(messageKey\)\)\)/);
  assert.match(hook,/applyDeliveryReceipt\(current,ownerUid,peerUid,status\)/);
  assert.match(hook,/pendingDelivery: true/);
  assert.match(server,/isBlockedEitherWay\(senderUid, targetUid\)/);
  assert.match(server,/sendToUser\(targetUid,\{type:'chat:live-envelope',fromUid:senderUid,envelope\}\)/);
});
