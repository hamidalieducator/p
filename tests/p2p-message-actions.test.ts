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

import {applyMessageReaction,validMessageReaction} from '../src/services/messageActions';
import {CUSTOM_REACTION_PREFIX,isCustomReaction,MAX_REACTION_DATA_LENGTH} from '../src/services/customReactions';
import {generateIdentityBundle,encryptMessageForPeer,decryptMessageEnvelope} from '../src/crypto/paksapCrypto';
import {canRelayEnvelope} from '../src/services/liveDelivery';
import {deflateSync,crc32} from 'node:zlib';

// Generate a real, bounded RGBA PNG whose encoded size exceeds the old 5 KB
// message-control limit (pseudo-random pixels avoid overly compressible tests).
const pngChunk=(name:string,data:Buffer)=>{
  const type=Buffer.from(name),out=Buffer.alloc(data.length+12);
  out.writeUInt32BE(data.length);type.copy(out,4);data.copy(out,8);
  out.writeUInt32BE(crc32(Buffer.concat([type,data])),8+data.length);
  return out;
};
function fixturePng(edge=90,animated=false) {
  const header=Buffer.alloc(13);header.writeUInt32BE(edge,0);header.writeUInt32BE(edge,4);header[8]=8;header[9]=6;
  const pixels=Buffer.alloc(edge*(edge*4+1));
  let state=123;
  for(let y=0;y<edge;y++)for(let x=1;x<=edge*4;x++){
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    pixels[y*(edge*4+1)+x]=state>>>24;
  }
  const chunks=[pngChunk('IHDR',header),...(animated?[pngChunk('acTL',Buffer.alloc(8))]:[]),pngChunk('IDAT',deflateSync(pixels)),pngChunk('IEND',Buffer.alloc(0))];
  return CUSTOM_REACTION_PREFIX+Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),...chunks]).toString('base64');
}
test('image reactions accept bounded static PNG only, never URLs, animation or malformed data',()=>{
  const png=fixturePng();
  assert(png.length>5000&&png.length<=MAX_REACTION_DATA_LENGTH);
  assert(isCustomReaction(png));
  assert(validMessageReaction(png));
  const parse=(emoji:unknown,revision=1)=>parseMessageControl(MESSAGE_CONTROL_PREFIX+JSON.stringify({...target,action:'react',emoji,revision}));
  assert.deepEqual(parse(png),{...target,action:'react',emoji:png,revision:1});
  const tooWide=Buffer.from(png.slice(CUSTOM_REACTION_PREFIX.length),'base64');tooWide.writeUInt32BE(193,16);
  for(const invalid of ['https://example.com/emoji.png','data:image/svg+xml;base64,AAAA','data:image/jpeg;base64,/9j/AA==',
    CUSTOM_REACTION_PREFIX+'A'.repeat(MAX_REACTION_DATA_LENGTH),CUSTOM_REACTION_PREFIX+'AAAA',fixturePng(1,true),
    CUSTOM_REACTION_PREFIX+tooWide.toString('base64'),CUSTOM_REACTION_PREFIX+Buffer.concat([Buffer.from(png.slice(CUSTOM_REACTION_PREFIX.length),'base64'),Buffer.from('extra')]).toString('base64')]){
    assert(!isCustomReaction(invalid));assert.equal(parse(invalid),null);
  }
  assert.equal(parse(png,0),null);
  assert.equal(parseMessageControl(MESSAGE_CONTROL_PREFIX+JSON.stringify({...target,action:'edit',id:'abc',text:'ok',revision:1,extra:'x'.repeat(6000)})),null);
});
test('image reaction is bound to the original verified message, replaces emoji and can be removed',()=>{
  const png=fixturePng(),action={...target,action:'react' as const,emoji:png,revision:2};
  const original={...message,reaction:'👍',reactionRevision:1};
  const updated=applyMessageReaction(original,action,'sender','recipient');
  assert.equal(updated?.reaction,png);
  assert.equal(applyMessageReaction(updated!,action,'sender','recipient'),undefined);
  assert.equal(applyMessageReaction(original,action,'recipient','sender'),undefined);
  assert.equal(applyMessageReaction({...original,verifiedSignature:false},action,'sender','recipient'),undefined);
  assert.equal(applyMessageReaction({...original,burned:true},action,'sender','recipient'),undefined);
  assert.equal(applyMessageReaction({...original,envelope:{...original.envelope,retention:'seen'}},action,'sender','recipient'),undefined);
  assert.equal(applyMessageReaction(updated!,{...action,emoji:'',revision:3},'sender','recipient')?.reaction,'');
});
test('a large custom reaction round-trips through signed encryption and fits the existing relay limit',async()=>{
  const png=fixturePng(),action={...target,action:'react' as const,emoji:png,revision:1};
  const a=await generateIdentityBundle(),b=await generateIdentityBundle();
  const plaintext=MESSAGE_CONTROL_PREFIX+JSON.stringify(action);
  const encrypted=await encryptMessageForPeer({senderUid:'sender',recipientUid:'recipient',plaintext,ratchetCounter:1,senderIdentity:a,recipientEcdhPub:b.ecdhPub});
  assert(canRelayEnvelope({msgType:'message_control',ciphertext:encrypted.ciphertext}));
  assert(!encrypted.ciphertext.includes(CUSTOM_REACTION_PREFIX));
  const result=await decryptMessageEnvelope({...encrypted,senderUid:'sender',recipientUid:'recipient',myIdentity:b,senderIdentitySignPub:a.identitySignPub});
  assert(result.verifiedSignature);
  assert.deepEqual(parseMessageControl(result.plaintext),action);
});
