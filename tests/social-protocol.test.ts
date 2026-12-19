import test from 'node:test';
import assert from 'node:assert/strict';
import {SOCIAL_PREFIX,parseSocialPacket,parseCurrentLocation,currentLocationText,freshFix,distanceMeters,newerStatus,mapsUrl,googleMapsEmbedUrl,getCurrentFix,socialBinding,LIVE_LOCATION_TTL,type GeoFix} from '../src/services/socialProtocol';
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
  assert.equal(parseSocialPacket(packet({kind:'location_query',at:now}),now)?.kind,'location_query');
  assert.equal(parseSocialPacket(packet({kind:'location_query',at:now-120001}),now),null);
});
test('current location is intentionally persistent in a chat and map URL is strict',()=>{
  assert.deepEqual(parseCurrentLocation(currentLocationText(fix)),fix);
  assert.equal(parseCurrentLocation(currentLocationText({...fix,latitude:99})),null);
  assert.equal(new URL(mapsUrl(fix)).origin,'https://www.google.com');
  assert.equal(new URL(mapsUrl(fix)).searchParams.get('query'),'33.565100,73.016900');
  const embedded=new URL(googleMapsEmbedUrl(fix));assert.equal(embedded.origin,'https://www.google.com');assert.equal(embedded.searchParams.get('output'),'embed');assert.equal(embedded.searchParams.get('q'),'33.565100,73.016900');
  const keyed=new URL(googleMapsEmbedUrl(fix,'public-test-key'));assert.equal(keyed.pathname,'/maps/embed/v1/place');assert.equal(keyed.searchParams.get('key'),'public-test-key');
  assert.throws(()=>googleMapsEmbedUrl({...fix,latitude:91}));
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

test('10 GiB movie status uses a compact manifest, authenticates chunks and isolates local copies by owner',async()=>{
  const {createEncryptedFileManifest,encryptFileChunk,verifyEncryptedFileChunk,encodeEncryptedChunk,LARGE_FILE_CHUNK_BYTES}=await import('../src/services/paksapFileTransfer');
  const {isStatusSourceManifest,statusLocalManifest,statusSourceConversation,statusRecipientConversation}=await import('../src/services/statusFiles');
  const author='alice',size=10*1024**3;
  let reads=0;const source={size,name:'movie.mkv',type:'video/x-matroska',slice(a:number,b:number){reads++;assert.equal(a,size-LARGE_FILE_CHUNK_BYTES);assert.equal(b,size);return new Blob([new Uint8Array(LARGE_FILE_CHUNK_BYTES).fill(13)]);}} as File;
  const manifest=await createEncryptedFileManifest({file:source,conversationId:statusSourceConversation(author),senderUid:author,recipientUid:'status',compact:true});
  assert.equal(reads,0);assert.equal(manifest.size,size);assert.ok(JSON.stringify(manifest).length<1024);assert.ok(isStatusSourceManifest(manifest,author));assert.equal(isStatusSourceManifest(manifest,'mallory'),false);
  const status={revision:now,createdAt:now,text:'Movie',photo:'',attachment:manifest};
  const opened=parseSocialPacket(packet({kind:'status',status}),now);
  assert.equal(opened?.kind,'status');if(opened?.kind==='status')assert.equal(opened.status.attachment?.name,'movie.mkv');
  const local=statusLocalManifest(manifest,'bob',author),other=statusLocalManifest(manifest,'carol',author);
  assert.notEqual(local.storagePath,other.storagePath);assert.ok(local.storagePath.startsWith('conversations/'+statusRecipientConversation('bob',author)+'/'));assert.equal(isStatusSourceManifest(local),false);
  const index=manifest.chunkCount-1,chunk=await encryptFileChunk(source,manifest,index);assert.equal(reads,1);
  await verifyEncryptedFileChunk(local,index,encodeEncryptedChunk(chunk));
  await assert.rejects(()=>verifyEncryptedFileChunk(local,index-1,encodeEncryptedChunk(chunk)));
  const pull={kind:'status_file_request',fileId:manifest.fileId,revision:now,next:index,at:now};
  assert.deepEqual(parseSocialPacket(packet(pull),now),pull);assert.equal(parseSocialPacket(packet({...pull,next:-1}),now),null);
  assert.equal(parseSocialPacket(packet({kind:'status',status:{...status,attachment:local}}),now),null);
});


test('concurrent foreground location actions share one device acquisition',async()=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'navigator');let calls=0,resolvePosition:PositionCallback|undefined;
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{geolocation:{getCurrentPosition(success:PositionCallback){calls++;resolvePosition=success;}}}});
  try{const first=getCurrentFix(),second=getCurrentFix();assert.equal(first,second);assert.equal(calls,1);resolvePosition!({coords:fix,timestamp:fix.at} as unknown as GeolocationPosition);assert.deepEqual(await first,fix);await second;
    const third=getCurrentFix();assert.equal(calls,2);resolvePosition!({coords:fix,timestamp:fix.at} as unknown as GeolocationPosition);await third;
  }finally{if(previous)Object.defineProperty(globalThis,'navigator',previous);else Reflect.deleteProperty(globalThis,'navigator');}
});

test('status audience permits exactly the chosen viewers independently of live location access',async()=>{
  const {statusAllowed,validStatusPolicy,DEFAULT_STATUS_POLICY,isStatusPacket}=await import('../src/services/socialProtocol');
  const a='pk_'+'a'.repeat(32),b='pk_'+'b'.repeat(32);
  assert.deepEqual(DEFAULT_STATUS_POLICY,{audience:'contacts'});
  assert.equal(statusAllowed({audience:'everyone'},a,false,false),true);
  assert.equal(statusAllowed({audience:'everyone'},a,true,true),false);
  assert.equal(statusAllowed({audience:'contacts'},a,true,false),true);
  assert.equal(statusAllowed({audience:'contacts'},a,false,false),false);
  assert.equal(statusAllowed({audience:'selected',selectedUid:a},a,true,false),true);
  assert.equal(statusAllowed({audience:'selected',selectedUid:a},b,true,false),false);
  assert.equal(statusAllowed({audience:'selected',selectedUid:a},a,false,false),false);
  assert.equal(statusAllowed({audience:'nobody'},a,true,false),false);
  assert.equal(validStatusPolicy({audience:'selected'}),false);
  assert.equal(validStatusPolicy({audience:'selected',selectedUid:a}),true);
  assert.equal(isStatusPacket({kind:'location_query',at:Date.now()}),false);
  assert.equal(isStatusPacket({kind:'status_sync',at:Date.now()}),true);
});

test('geographic update metadata survives signed packet parsing; invalid reel metadata fails closed',async()=>{
  const area={country:'PK',region:'Punjab',city:'Rawalpindi'};
  const status={revision:now,createdAt:now,text:'Local update',photo:'',area,kind:'update' as const};
  assert.deepEqual(parseSocialPacket(packet({kind:'status',status}),now),{kind:'status',status});
  assert.equal(parseSocialPacket(packet({kind:'status',status:{...status,area:{...area,country:'XX'}}}),now),null);
  assert.equal(parseSocialPacket(packet({kind:'status',status:{...status,kind:'reel',category:'Education'}}),now),null);
  const {createEncryptedFileManifest}=await import('../src/services/paksapFileTransfer');
  const {statusSourceConversation}=await import('../src/services/statusFiles');
  const author='pk_'+'a'.repeat(32);
  const attachment=await createEncryptedFileManifest({file:new File([new Uint8Array(1024)],'clip.mp4',{type:'video/mp4'}),conversationId:statusSourceConversation(author),senderUid:author,recipientUid:'status',compact:true});
  const reel={...status,kind:'reel' as const,category:'Education',attachment};
  assert.deepEqual(parseSocialPacket(packet({kind:'status',status:reel}),now),{kind:'status',status:reel});
  assert.equal(parseSocialPacket(packet({kind:'status',status:{...reel,category:'Unknown'}}),now),null);
});
