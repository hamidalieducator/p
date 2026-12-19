import test from 'node:test';
import assert from 'node:assert/strict';
import {SOCIAL_PREFIX,parseSocialPacket,parseCurrentLocation,currentLocationText,freshFix,distanceMeters,newerStatus,mapsUrl,socialBinding,LIVE_LOCATION_TTL,type GeoFix} from '../src/services/socialProtocol';
import {canRelayEnvelope} from '../src/services/liveDelivery';
import {generateIdentityBundle,encryptMessageForPeer,decryptMessageEnvelope} from '../src/crypto/paksapCrypto';
const now=Date.now(),fix:GeoFix={latitude:33.5651,longitude:73.0169,accuracy:12,at:now};
const packet=(value:unknown)=>SOCIAL_PREFIX+JSON.stringify(value);
test('live location needs a bounded, fresh fix; invalid or stale coordinates fail closed',()=>{
  assert.deepEqual(parseSocialPacket(packet({kind:'location',scope:'profile',fix}),now),{kind:'location',scope:'profile',fix});
  for(const value of [{...fix,latitude:91},{...fix,longitude:-181},{...fix,accuracy:-1},{...fix,at:now-LIVE_LOCATION_TTL-1},{...fix,at:now+31000},{...fix,latitude:'12'}])assert.equal(parseSocialPacket(packet({kind:'location',scope:'profile',fix:value}),now),null);
  assert.equal(freshFix(fix,now+LIVE_LOCATION_TTL+1),undefined);
  assert.equal(parseSocialPacket(packet({kind:'location',scope:'everyone',fix}),now),null);
  assert.equal(parseSocialPacket(packet({kind:'location_stop',scope:'chat',at:now}),now)?.kind,'location_stop');
});
test('current location is intentionally persistent in a chat and map URL is strict',()=>{
  assert.deepEqual(parseCurrentLocation(currentLocationText(fix)),fix);
  assert.equal(parseCurrentLocation(currentLocationText({...fix,latitude:99})),null);
  assert.equal(new URL(mapsUrl(fix)).origin,'https://www.openstreetmap.org');
  assert.equal(distanceMeters(fix,fix),0);
  assert.ok(distanceMeters(fix,{...fix,latitude:fix.latitude+.01})>1000);
});
test('requests are bounded, signed status messages support cached text and image; remote URLs and dangerous types rejected',()=>{
  const id='11223344-1234-1234-1234-123456789012';
  for(const kind of ['location_request','location_accept','location_decline'])assert.equal(parseSocialPacket(packet({kind,id,at:now}),now)?.kind,kind);
  assert.equal(parseSocialPacket(packet({kind:'location_request',id,at:now-180001}),now),null);
  const status={revision:now,createdAt:now,text:'A hello',photo:'data:image/jpeg;base64,/9j/AA=='};
  assert.equal(parseSocialPacket(packet({kind:'status',status}),now)?.kind,'status');
  assert.equal(parseSocialPacket(packet({kind:'status',status:{...status,photo:'https://example.com/private.png'}}),now),null);
  assert.equal(parseSocialPacket(packet({kind:'status',status:{...status,text:'a'.repeat(1001)}}),now),null);
  assert.equal(parseSocialPacket(packet({kind:'status',status:{...status,revision:now+400000}}),now),null);
  assert.equal(newerStatus(status,{...status,revision:now-1}),false);
  assert.equal(newerStatus(status,{...status,revision:now+1,text:'',photo:''}),true);
});
test('social payload is end-to-end authenticated, type-bound, and bounded in relay',async()=>{
  const alice=await generateIdentityBundle(),bob=await generateIdentityBundle();
  const plaintext=packet({kind:'location',scope:'chat',fix}),binding=socialBinding('example',now,now+120000);
  const enc=await encryptMessageForPeer({senderUid:'alice',recipientUid:'bob',plaintext,ratchetCounter:42,senderIdentity:alice,recipientEcdhPub:bob.ecdhPub,retentionBinding:binding});
  assert.equal(enc.ciphertext.includes('latitude'),false);
  const params={senderUid:'alice',recipientUid:'bob',...enc,myIdentity:bob,senderIdentitySignPub:alice.identitySignPub,retentionBinding:binding};
  const decoded=await decryptMessageEnvelope(params);
  assert.equal(decoded.verifiedSignature,true);assert.equal(decoded.plaintext,plaintext);
  const tampered=await decryptMessageEnvelope({...params,retentionBinding:undefined});
  assert.equal(tampered.verifiedSignature,false);assert.notEqual(tampered.plaintext,plaintext);
  assert.equal(canRelayEnvelope({msgType:'social_update',ciphertext:enc.ciphertext}),true);
  assert.equal(canRelayEnvelope({msgType:'social_update',ciphertext:'x'.repeat(85001)}),false);
});
