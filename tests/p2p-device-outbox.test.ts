import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPendingDelivery, applyDeliveryReceipt, completeQueuedFile, type PaksapLocalMessage } from '../src/services/deviceOutbox';
const message: PaksapLocalMessage = {
  envelope: {id:'msg_1', senderUid:'alice', recipientUid:'bob', ciphertext:'cipher', iv:'iv',
    ephemeralPub:'pub', signature:'sig', ratchetCounter:1, msgType:'text', status:'sent', createdAtMs:1, expiresAtMs:0},
  plaintext:'hello', verifiedSignature:true, pendingDelivery:true
};
const row = {id:'alice:msg_1', conversationId:'c1', createdAt:1, ownerId:'alice', payload:message};
test('queue eligibility is owner/peer scoped and expires unsent disappearing messages', () => {
  assert.equal(isPendingDelivery(row,'alice','bob'),true);
  assert.equal(isPendingDelivery(row,'bob','alice'),false);
  assert.equal(isPendingDelivery(row,'alice','eve'),false);
  assert.equal(isPendingDelivery({...row,ownerId:'bob'},'alice','bob'),false);
  assert.equal(isPendingDelivery({...row,payload:{...message,envelope:{...message.envelope,expiresAtMs:10}}},'alice','bob',11),false);
});
test('only correctly addressed receipts retire the queue, and read states never regress', () => {
  assert.equal(applyDeliveryReceipt(message,'alice','eve','read'),null);
  const delivered = applyDeliveryReceipt(message,'alice','bob','delivered')!;
  assert.equal(delivered.pendingDelivery,false);
  assert.equal(isPendingDelivery({...row,payload:delivered},'alice','bob'),false);
  const read = applyDeliveryReceipt(delivered,'alice','bob','read')!;
  assert.equal(applyDeliveryReceipt(read,'alice','bob','delivered')!.envelope.status,'read');
});
test('a file descriptor receipt does not mark incomplete attachment delivered', () => {
  const file: PaksapLocalMessage = {...message, envelope:{...message.envelope,msgType:'file'},fileTransferComplete:false};
  assert.equal(applyDeliveryReceipt(file,'alice','bob','delivered'),null);
  const completed = completeQueuedFile(file);
  assert.equal(completed.pendingDelivery,false);
  assert.equal(completed.fileTransferComplete,true);
  assert.equal(completed.envelope.status,'delivered');
});
