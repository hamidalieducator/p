import assert from 'node:assert/strict';
import {test} from 'node:test';
import {evaluateMessageSafety,safetyNotice,isPendingContact,acceptsUntrustedPacket,changeContactInbox} from '../src/services/messageSafety';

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
test('direct threats and explicit abuse are withheld for ALL contacts, without blocking a person',()=>{
  for(const unknown of [true,false]){
    for(const msg of ['I will hurt you',"I'll harm your family",'Main tumhein maar dunga'])assert.equal(evaluateMessageSafety(msg,unknown),'threat');
    for(const msg of ['Send me your nudes','You are a worthless person','You idiot','Shut the fuck up'])assert.equal(evaluateMessageSafety(msg,unknown),'abuse');
    for(const msg of ['Forwarded:\nPlease join our terrorist organization.','I support terrorist violence.'])assert.equal(evaluateMessageSafety(msg,unknown),'violent-extremism');
  }
  for(const decision of ['threat','abuse','violent-extremism'] as const){
    assert.match(safetyNotice(decision),/Message not sent/);
    assert.match(safetyNotice(decision),/No contact has been blocked/);
  }
  for(const msg of ['You can report a threat to the authorities.','I will help you.','I killed time reading a book.','Please do not support terrorism.','We should stop violent extremism.','A documentary about terrorism'])assert.equal(evaluateMessageSafety(msg),'allow');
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
