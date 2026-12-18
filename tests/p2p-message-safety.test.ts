import assert from 'node:assert/strict';
import {test} from 'node:test';
import {evaluateMessageSafety,isPendingContact,acceptsUntrustedPacket,changeContactInbox} from '../src/services/messageSafety';

test('strong extremist recruitment and violence advocacy are rejected independent of contact status',()=>{
  for(const unknown of [true,false]){
    assert.equal(evaluateMessageSafety('Please join our terrorist organization.',unknown),'violent-extremism');
    assert.equal(evaluateMessageSafety('We must attack innocent civilians.',unknown),'violent-extremism');
    assert.equal(evaluateMessageSafety('Please j\u200boin our terrorist organization.',unknown),'violent-extremism');
  }
});
test('ordinary and educational messages including safety discussion are not blocked by topic words',()=>{
  for(const msg of ['Hello! How are you?', 'The news reported a terrorism investigation.', 'We must prevent terrorist recruitment.', 'Do not join a terrorist organization.', 'I need help reporting harassment.', 'My lesson explains violent extremism.']){
    assert.equal(evaluateMessageSafety(msg,true),'allow');
    assert.equal(evaluateMessageSafety(msg,false),'allow');
  }
});
test('direct threats and explicit unwanted abuse are suppressed for unaccepted contacts',()=>{
  assert.equal(evaluateMessageSafety('I will hurt you',true),'unknown-harassment');
  assert.equal(evaluateMessageSafety('Send me your nudes',true),'unknown-harassment');
  assert.equal(evaluateMessageSafety('I will hurt you',false),'allow');
});
test('unaccepted contacts receive only text; explicit ignore is separate from blocks',()=>{
  assert(acceptsUntrustedPacket('text'));
  for(const kind of ['file','voice_note','group_update','message_control','profile_media'])assert(!acceptsUntrustedPacket(kind));
  const contacts=[{contactUid:'a',inbox:'request' as const},{contactUid:'b'}];
  const spam=changeContactInbox(contacts,[],'a','spam');
  assert.equal(spam.contacts[0].inbox,'spam');
  assert(isPendingContact(spam.contacts[0]));
  const accepted=changeContactInbox(spam.contacts,[],'a','accept');
  assert(!isPendingContact(accepted.contacts[0]));
  const declined=changeContactInbox(contacts,['x'],'a','ignore');
  assert.deepEqual(declined.contacts,[{contactUid:'b'}]);
  assert.deepEqual(declined.ignoredContacts,['x','a']);
});
