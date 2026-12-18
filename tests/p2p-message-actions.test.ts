import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MESSAGE_CONTROL_PREFIX,parseMessageControl,matchesTextTarget,mayAcceptEdit} from '../src/services/messageActions';
import {PROFILE_MEDIA_PREFIX,parseProfileMedia,validProfilePicture} from '../src/services/profileMedia';
import type {PaksapLocalMessage} from '../src/services/deviceOutbox';
const message:PaksapLocalMessage={envelope:{id:'msg_example',senderUid:'sender',recipientUid:'recipient',ciphertext:'cipher',iv:'iv',ephemeralPub:'pub',signature:'valid-original-signature',ratchetCounter:1,msgType:'text',status:'delivered',expiresAtMs:0,createdAtMs:1},plaintext:'hello',verifiedSignature:true,textUnseen:true};
const target={targetId:message.envelope.id,signature:message.envelope.signature};
test('text actions bind to original signed message, direction and expiry',()=>{
  assert(matchesTextTarget(message,target,'sender','recipient'));
  assert(!matchesTextTarget(message,target,'recipient','sender'));
  assert(!matchesTextTarget(message,{...target,signature:'other'},'sender','recipient'));
  assert(!matchesTextTarget({...message,envelope:{...message.envelope,expiresAtMs:1}},target,'sender','recipient',2));
});
test('recipient must be unseen with read receipts enabled; legacy records are not presumed unread',()=>{
  assert(mayAcceptEdit(message,true,false));
  assert(!mayAcceptEdit(message,true,true));
  assert(!mayAcceptEdit(message,false,false));
  assert(!mayAcceptEdit({...message,textUnseen:false},true,false));
  assert(!mayAcceptEdit({...message,textUnseen:undefined},true,false));
});
test('bounded message actions permit known emoji and nonempty edits only',()=>{
  const parse=(v:object)=>parseMessageControl(MESSAGE_CONTROL_PREFIX+JSON.stringify({...target,...v}));
  assert.equal(parse({action:'react',emoji:'❤️',revision:1})?.action,'react');
  assert.equal(parse({action:'react',emoji:'',revision:2})?.action,'react');
  assert.equal(parse({action:'react',emoji:'anything',revision:1}),null);
  assert.equal(parse({action:'react',emoji:'👍',revision:-1}),null);
  assert.equal(parse({action:'edit',id:'abc',text:'corrected message',revision:1})?.action,'edit');
  assert.equal(parse({action:'edit',id:'abc',text:'x'.repeat(2001),revision:1}),null);
  assert.equal(parse({action:'edit_result',id:'abc',accepted:false})?.action,'edit_result');
});
test('profile photo updates accept only bounded JPEG data and explicit sharing consent',()=>{
  const parse=(v:object)=>parseProfileMedia(PROFILE_MEDIA_PREFIX+JSON.stringify(v));
  const photoUrl='data:image/jpeg;base64,/9j/AA==';
  assert(validProfilePicture(photoUrl,15000));
  assert(!validProfilePicture('https://example.com/avatar.jpg',15000));
  assert(!validProfilePicture('data:image/svg+xml;base64,AAAA',15000));
  assert(!validProfilePicture('data:image/jpeg;base64,/9j/'+'A'.repeat(16000),15000));
  assert(parse({photoUrl,coverUrl:'',revision:2,shared:true}));
  assert.equal(parse({photoUrl,coverUrl:'',revision:2,shared:false}),null);
  assert(parse({photoUrl:'',coverUrl:'',revision:3,shared:false}));
});
