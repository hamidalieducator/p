import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { OwnedAccountStore } from '../src/server/ownedAccountStore.ts';
import { directoryProof, ownedSocketProof } from '../src/server/ownedProfileStore.ts';
import { createPaksapApp } from '../server.ts';

const credentials={username:'hamid_test',password:'a unique passphrase, for tests!',displayName:'Test User'};
function generateKeys(uid:string){
  const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const ecdh=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const identityKeyPub=key.publicKey.export({type:'spki',format:'der'}).toString('base64url');
  const ecdhKeyPub=ecdh.publicKey.export({type:'spki',format:'der'}).toString('base64url');
  const payload=directoryProof(uid,identityKeyPub,ecdhKeyPub);
  const proof=sign('sha256',Buffer.from(payload),{key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
  return {key,publicFields:{identityKeyPub,ecdhKeyPub,proof}};
}
test('durable sessions store only hashes; username uniqueness, expiration, logout and bad password', async()=>{
  const dir=mkdtempSync(join(tmpdir(),'paksap-owned-')), file=join(dir,'account.sqlite');
  let now=Date.now(),store=new OwnedAccountStore(file,()=>now);
  try {
    const account=await store.register(credentials);
    assert.match(account.account.uid,/^pk_[a-f0-9]{32}$/);
    assert.equal(store.verify(account.token)?.account.uid,account.account.uid);
    await assert.rejects(store.register({...credentials,username:'HAMID_TEST'}),/unavailable/);
    await assert.rejects(store.login({...credentials,password:'incorrect'}),/Invalid username/);
    await assert.rejects(store.login({...credentials,username:'unknown'}),/Invalid username/);
    // Validate the database schema and that neither plaintext credential is present.
    const db=new DatabaseSync(file,{readOnly:true});
    const user=db.prepare('SELECT * FROM accounts WHERE uid=?').get(account.account.uid)!;
    assert.equal(Buffer.from(user.password_hash as Uint8Array).length,64);
    assert.equal(Buffer.from(user.salt as Uint8Array).length,24);
    assert.ok(!JSON.stringify(user).includes(credentials.password));
    const session=db.prepare('SELECT * FROM account_sessions WHERE owner=?').get(account.account.uid)!;
    assert.ok(!JSON.stringify(session).includes(account.token));
    db.close();
    store.close();store=new OwnedAccountStore(file,()=>now);
    assert.equal(store.verify(account.token)?.account.uid,account.account.uid);
    const second=await store.login(credentials);
    assert.notEqual(second.token,account.token);
    store.revoke(account.token);assert.equal(store.verify(account.token),null);
    assert.ok(store.verify(second.token));
    now=second.expiresAt+1;assert.equal(store.verify(second.token),null);
    assert.equal(store.verify('paksap_account.invalid'),null);
    assert.equal(store.rateLimit('test','ip',1,60000),true);assert.equal(store.rateLimit('test','ip',1,60000),false);
  } finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test('valid sessions renew while expired and revoked credentials never return',async()=>{
  let now=Date.now();const store=new OwnedAccountStore(':memory:',()=>now);
  try {
    const first=await store.register(credentials),other=await store.login(credentials);
    now=first.expiresAt-24*60*60_000;
    const renewed=store.refresh(first.token)!;
    assert(renewed.expiresAt>first.expiresAt);
    assert.equal(renewed.token,first.token);
    store.revoke(other.token);
    assert.equal(store.refresh(other.token),null);
    now=first.expiresAt+1;assert.ok(store.verify(first.token));
    now=renewed.expiresAt+1;assert.equal(store.refresh(first.token),null);
  }finally{store.close();}
});

test('failed password attempts remain throttled without a successful-login quota',async()=>{
  let now=Date.now();const store=new OwnedAccountStore(':memory:',()=>now);
  try{
    const first=await store.register(credentials);
    for(let i=0;i<8;i++)await assert.rejects(store.login({...credentials,password:'incorrect'}),/Invalid username/);
    await assert.rejects(store.login(credentials),/Too many unsuccessful/);
    now+=16*60_000;
    assert.equal((await store.login(credentials)).account.uid,first.account.uid);
  }finally{store.close();}
});

test('public directory requires key possession, preserves identity, masks privacy and denies injected data',async()=>{
  const store=new OwnedAccountStore(':memory:');
  try{
    const {account}=await store.register(credentials);
    const keys=generateKeys(account.uid);
    assert.throws(()=>store.profiles.publish(account.uid,account.displayName,{...keys.publicFields,proof:'wrong'}),/possession/);
    const profile=store.profiles.publish(account.uid,account.displayName,keys.publicFields);
    assert.match(profile.paksapCode,/^PK-[A-F0-9]{24}$/);
    assert.throws(()=>store.profiles.publish(account.uid,account.displayName,keys.publicFields),/already/);
    assert.throws(()=>store.profiles.update(account.uid,{uid:'other'}),/Unsupported/);
    assert.throws(()=>store.profiles.update(account.uid,{messages:'private message'}),/Unsupported/);
    assert.throws(()=>store.profiles.update(account.uid,{identityKeyPub:'evil'}),/Unsupported/);
    store.profiles.update(account.uid,{about:'Private profile',privacyAbout:'contacts'});
    assert.equal(store.profiles.byCode(profile.paksapCode,'other')?.about,'');
    assert.equal(store.profiles.own(account.uid)?.about,'Private profile');
    store.profiles.update(account.uid,{privacyAbout:'everyone'});
    assert.equal(store.profiles.byCode(profile.paksapCode,'other')?.about,'Private profile');
    const replacement=generateKeys(account.uid);
    assert.throws(()=>store.profiles.rotate(account.uid,replacement.publicFields),/possession/);
    const previousProof=sign('sha256',Buffer.from(directoryProof(account.uid,replacement.publicFields.identityKeyPub,replacement.publicFields.ecdhKeyPub)),{key:keys.key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
    const rotated=store.profiles.rotate(account.uid,{...replacement.publicFields,previousProof});
    assert.equal(rotated.paksapCode,profile.paksapCode);
    assert.notEqual(rotated.keyFingerprint,profile.keyFingerprint);
    assert.throws(()=>store.profiles.rotate(account.uid,{...keys.publicFields,previousProof}),/possession/);
  }finally{store.close();}
});

test('Firebase-free HTTP and WebSocket path: sessions, directory, authenticated signaling and injection denial',async()=>{
  const store=new OwnedAccountStore(':memory:');
  const old=process.env.PAKSAP_OWNED_ONLY;process.env.PAKSAP_OWNED_ONLY='1';
  const {server,wss,pairingEngine}=await createPaksapApp({verifyFirebaseIdToken:async()=>{throw Error('Legacy verifier not permitted');}},store);
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const request=(route:string,token?:string,method='GET',body?:unknown,headers?:Record<string,string>)=>fetch(origin+route,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
  const wsOpen=async()=>{
    const ws=new WebSocket(origin.replace('http:','ws:')+'/ws');
    const received=waitMessage(ws,'auth:challenge');
    await new Promise<void>((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
    const challenge=await received;
    return {ws,nonce:String(challenge.nonce)};
  };
  const waitMessage=(ws:WebSocket,type:string,matches:(msg:Record<string,unknown>)=>boolean=()=>true)=>new Promise<Record<string,unknown>>((resolve,reject)=>{
    const listener=(raw:Buffer)=>{const msg=JSON.parse(raw.toString());if(msg.type===type&&matches(msg)){clearTimeout(timer);ws.off('message',listener);resolve(msg);}};
    const timer=setTimeout(()=>{ws.off('message',listener);reject(new Error('Expected '+type));},2500);
    ws.on('message',listener);
  });
  try{
    const capability=await (await request('/api/account/capability')).json();assert.equal(capability.enabled,true);assert.equal(capability.legacyGoogle,false);
    assert.equal((await request('/api/account/profile')).status,401);
    assert.equal((await request('/api/account/register',undefined,'POST',credentials,{Origin:'https://evil.invalid'})).status,403);
    const signup=await request('/api/account/register',undefined,'POST',{...credentials,uid:'victim'});
    assert.equal(signup.status,200);
    assert.match(signup.headers.get('set-cookie')||'',/HttpOnly/i);
    const alice=await signup.json();assert.notEqual(alice.account.uid,'victim');
    assert.equal((await request('/api/account/session',alice.token)).status,200);
    const cookie=(signup.headers.get('set-cookie')||'').split(';')[0];
    assert.equal((await request('/api/account/session',undefined,'GET',undefined,{Cookie:cookie})).status,200);
    const bob=await (await request('/api/account/register',undefined,'POST',{...credentials,username:'bob_test'})).json();
    assert.ok(bob.account.uid);
    assert.equal(await pairingEngine.authenticateBearer('Bearer legacy'),null);
    assert.equal((await pairingEngine.authenticateBearer('Bearer '+alice.token))?.authType,'owned');
    const aliceKeys=generateKeys(alice.account.uid),bobKeys=generateKeys(bob.account.uid);
    const ap=await (await request('/api/account/profile',alice.token,'POST',aliceKeys.publicFields)).json();
    const bp=await (await request('/api/account/profile',bob.token,'POST',bobKeys.publicFields)).json();
    assert.ok(ap.profile&&bp.profile);
    const lookup=await(await request('/api/account/directory/code/'+bp.profile.paksapCode,alice.token)).json();
    assert.equal(lookup.profile.uid,bob.account.uid);
    assert.equal((await request('/api/account/profile',alice.token,'PATCH',{identityKeyPub:bp.profile.identityKeyPub})).status,400);
    assert.equal((await request('/api/account/device-availability')).status,401);
    assert.equal((await (await request('/api/account/device-availability',alice.token)).json()).online,false);
    const a=await wsOpen(),b=await wsOpen(),wsA=a.ws,wsB=b.ws;
    const register=(session:typeof alice,profile:typeof ap.profile,other:string,nonce:string,keys:ReturnType<typeof generateKeys>)=>({type:'auth:register',uid:session.account.uid,idToken:session.token,contacts:[other],deviceId:'phone',...profile,
      deviceProof:sign('sha256',Buffer.from(ownedSocketProof(session.account.uid,'phone',nonce)),{key:keys.key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')});
    const registerA=register(alice,ap.profile,bob.account.uid,a.nonce,aliceKeys);
    let ready=waitMessage(wsA,'auth:ready');wsA.send(JSON.stringify(registerA));await ready;
    assert.equal((await (await request('/api/account/device-availability',alice.token)).json()).online,true);
    const aSeesB=waitMessage(wsA,'presence:update',m=>m.uid===bob.account.uid&&m.online===true);
    const bSeesA=waitMessage(wsB,'presence:update',m=>m.uid===alice.account.uid&&m.online===true);
    ready=waitMessage(wsB,'auth:ready');wsB.send(JSON.stringify(register(bob,bp.profile,alice.account.uid,b.nonce,bobKeys)));await ready;
    assert.equal((await aSeesB).hidden,false);assert.equal((await bSeesA).hidden,false);
    // Online reel discovery uses the authenticated socket's uninterrupted age,
    // not a time asserted by an author. Simulate 3 minutes without waiting.
    const discoverReels=async(query='',category='')=>{const result=waitMessage(wsB,'reel:discovery');wsB.send(JSON.stringify({type:'reel:discover',offset:0,query,category}));return (await result).authors as any[];};
    const stamp=Date.now(),realNow=Date.now;
    const announce=(audience:string)=>wsA.send(JSON.stringify({type:'reel:announce',items:[{revision:stamp,category:'Art & creativity',caption:'Watercolor',duration:40},{revision:stamp+1,category:'Sports',caption:'Football',duration:20}],audience}));
    const flushAuthor=async()=>{const pong=waitMessage(wsA,'presence:pong');wsA.send(JSON.stringify({type:'presence:ping'}));await pong;};
    announce('everyone');await flushAuthor();assert.equal((await discoverReels()).length,0);
    try{
      Date.now=()=>realNow()+180500;
      announce('everyone');await flushAuthor();
      const live=await discoverReels();assert.equal(live.length,2);assert.equal((await discoverReels('watercolor','Art & creativity')).length,1);assert.equal((await discoverReels('watercolor','Sports')).length,0);assert.equal(live[0].uid,alice.account.uid);assert.equal('attachment' in live[0],false);
      const checked=waitMessage(wsB,'reel:checked');wsB.send(JSON.stringify({type:'reel:check',ids:[alice.account.uid+':'+stamp]}));assert.equal(((await checked).available as any[]).length,1);
      const invalidated=waitMessage(wsB,'reel:invalidate');announce('nobody');assert.equal((await invalidated).uid,alice.account.uid);assert.equal((await discoverReels()).length,0);
    }finally{Date.now=realNow;}

    // A different authenticated browser on the same account can revoke this
    // account session even without access to its encryption keys.
    const sameAccount=await (await request('/api/account/login',undefined,'POST',credentials,{'User-Agent':'Android Chrome'})).json();
    const listed=await (await request('/api/account/sessions',sameAccount.token)).json();
    assert.equal(listed.sessions.length,2);
    assert.equal(listed.sessions[0].current,true);
    assert.equal(listed.sessions[0].label,'Android · Chrome');
    assert.ok(!JSON.stringify(listed).includes(alice.token));
    const otherId=listed.sessions.find((s:any)=>!s.current).id;
    assert.equal((await request('/api/account/sessions/revoke',bob.token,'POST',{sessionId:otherId})).status,404);
    assert.equal((await request('/api/account/sessions/revoke',sameAccount.token,'POST',{sessionId:listed.sessions[0].id})).status,404);
    assert.equal((await request('/api/account/sessions/revoke',sameAccount.token,'POST',{sessionId:otherId},{Origin:'https://evil.invalid'})).status,403);
    // Keep the established socket for the legacy transport tests below.
    const temporary=await (await request('/api/account/login',undefined,'POST',credentials)).json();
    const thirdList=await(await request('/api/account/sessions',alice.token)).json();
    const temporaryId=thirdList.sessions.find((s:any)=>!s.current&&s.id!==listed.sessions[0].id).id;
    const extra=await wsOpen(),extraReady=waitMessage(extra.ws,'auth:ready');
    extra.ws.send(JSON.stringify(register(temporary,ap.profile,bob.account.uid,extra.nonce,aliceKeys)));await extraReady;
    const deleted=waitMessage(extra.ws,'account:revoked');
    assert.equal((await request('/api/account/sessions/revoke',alice.token,'POST',{sessionId:temporaryId})).status,200);
    await deleted;
    assert.equal((await request('/api/account/session',temporary.token)).status,401);
    const all=await (await request('/api/account/sessions/revoke',alice.token,'POST',{allOther:true})).json();
    assert.equal(all.revoked,1);assert.equal(all.sessions.length,1);assert.equal(all.sessions[0].current,true);
    assert.equal((await request('/api/account/session',sameAccount.token)).status,401);
    assert.equal((await request('/api/account/session',alice.token)).status,200);
    assert.equal((await request('/api/account/session',bob.token)).status,200);
    const pong=waitMessage(wsA,'presence:pong');wsA.send(JSON.stringify({type:'presence:ping'}));await pong;
    // Text works over an ephemeral encrypted relay even before RTC opens.
    const envelope={id:'message-test',senderUid:alice.account.uid,recipientUid:bob.account.uid,msgType:'text',status:'sent',ciphertext:'encrypted-ciphertext',iv:'iv',ephemeralPub:'ephemeral',signature:'signed',ratchetCounter:1,createdAtMs:Date.now(),expiresAtMs:0,plaintext:'must-not-forward'};
    const message=waitMessage(wsB,'chat:live-envelope'),forwarded=waitMessage(wsA,'chat:live-forwarded');
    wsA.send(JSON.stringify({type:'chat:live-envelope',targetUid:bob.account.uid,envelope}));
    const packet=await message;assert.equal(packet.fromUid,alice.account.uid);assert.equal((packet.envelope as Record<string,unknown>).ciphertext,envelope.ciphertext);assert.equal('plaintext' in (packet.envelope as object),false);await forwarded;
    const receipt=waitMessage(wsA,'chat:live-receipt');wsB.send(JSON.stringify({type:'chat:live-receipt',targetUid:alice.account.uid,messageId:envelope.id,status:'delivered'}));assert.equal((await receipt).fromUid,bob.account.uid);

    // Force the path that is needed across restrictive networks: no RTC
    // connection exists, and the encrypted voice frame exceeds the old limit.
    const voice={...envelope,id:'voice-test',msgType:'voice_note',ciphertext:'V'.repeat(450_000)};
    const incomingVoice=waitMessage(wsB,'chat:live-envelope',m=>(m.envelope as any).id==='voice-test');
    wsA.send(JSON.stringify({type:'chat:live-envelope',targetUid:bob.account.uid,envelope:voice}));
    assert.equal((await incomingVoice).envelope && ((await incomingVoice).envelope as any).ciphertext.length,450_000);
    const attachment={...envelope,id:'file-test',msgType:'file',ciphertext:'F'.repeat(18_000)};
    const file=waitMessage(wsB,'chat:live-envelope',m=>(m.envelope as any).id==='file-test');
    wsA.send(JSON.stringify({type:'chat:live-envelope',targetUid:bob.account.uid,envelope:attachment}));await file;
    const fileId='f'.repeat(24);
    const chunk={kind:'paksap:file-chunk:v1',fileId,index:0,chunkCount:2,senderUid:alice.account.uid,recipientUid:bob.account.uid,conversationId:[alice.account.uid,bob.account.uid].sort().join('_'),data:'E'.repeat(174_784)};
    const incomingChunk=waitMessage(wsB,'chat:live-file');wsA.send(JSON.stringify({type:'chat:live-file',targetUid:bob.account.uid,packet:chunk}));
    assert.deepEqual((await incomingChunk).packet,chunk);
    const incomingAck=waitMessage(wsA,'chat:live-file');
    wsB.send(JSON.stringify({type:'chat:live-file',targetUid:alice.account.uid,packet:{kind:'paksap:file-ack:v1',fileId,index:0}}));
    assert.equal(((await incomingAck).packet as any).fileId,fileId);
    const recall={kind:'paksap:voice-recall:v1',senderUid:alice.account.uid,recipientUid:bob.account.uid,messageId:voice.id,originalSignature:'signed',signature:'recall-signature'};
    const recallIncoming=waitMessage(wsB,'chat:voice-recall');wsA.send(JSON.stringify({type:'chat:voice-recall',targetUid:bob.account.uid,packet:recall}));
    assert.deepEqual((await recallIncoming).packet,recall);

    // Group signaling is available only after account/device authentication.
    const groupId='grp_'+'d'.repeat(32);
    const joinA=waitMessage(wsA,'group:joined');wsA.send(JSON.stringify({type:'group:join',roomId:groupId}));assert.deepEqual((await joinA).peers,[]);
    const joinB=waitMessage(wsB,'group:joined'),joinedPeer=waitMessage(wsA,'group:peer');
    wsB.send(JSON.stringify({type:'group:join',roomId:groupId}));
    assert.equal(((await joinB).peers as any[])[0].uid,alice.account.uid);
    assert.equal(((await joinedPeer).peer as any).uid,bob.account.uid);
    const groupOffer=waitMessage(wsB,'group:signal');
    wsA.send(JSON.stringify({type:'group:signal',roomId:groupId,targetUid:bob.account.uid,signal:{kind:'offer',sdp:{type:'offer',sdp:'test-group-sdp'}}}));
    assert.equal((await groupOffer).fromUid,alice.account.uid);
    const groupLeave=waitMessage(wsA,'group:left');wsB.send(JSON.stringify({type:'group:leave',roomId:groupId}));assert.equal((await groupLeave).uid,bob.account.uid);
    wsA.send(JSON.stringify({type:'group:leave',roomId:groupId}));

    const routed=waitMessage(wsB,'rtc:offer');
    wsA.send(JSON.stringify({type:'rtc:offer',targetUid:bob.account.uid,sessionId:'test-session-12345',sdp:'local-test-sdp'}));
    assert.equal((await routed).fromUid,alice.account.uid);
    const forged=await wsOpen(),denied=waitMessage(forged.ws,'auth:error');
    forged.ws.send(JSON.stringify({...register(alice,ap.profile,bob.account.uid,forged.nonce,aliceKeys),identityKeyPub:bp.profile.identityKeyPub}));await denied;
    const spoof=await wsOpen(),uidDenied=waitMessage(spoof.ws,'auth:error');
    spoof.ws.send(JSON.stringify({...register(alice,ap.profile,bob.account.uid,spoof.nonce,aliceKeys),uid:bob.account.uid}));await uidDenied;
    // A stolen password/session or captured registration is not enough to
    // register a new primary socket without possession of the identity key.
    const replay=await wsOpen(),replayDenied=waitMessage(replay.ws,'auth:error');
    assert.notEqual(replay.nonce,a.nonce);replay.ws.send(JSON.stringify(registerA));await replayDenied;
    const thief=await wsOpen(),thiefDenied=waitMessage(thief.ws,'auth:error');
    thief.ws.send(JSON.stringify(register(alice,ap.profile,bob.account.uid,thief.nonce,bobKeys)));await thiefDenied;
    assert.equal((await request('/api/devices',alice.token)).status,200);
    assert.equal((await request('/api/account/logout',alice.token,'POST',{})).status,200);
    assert.equal((await request('/api/account/session',alice.token)).status,401);
    assert.equal((await request('/api/devices',alice.token)).status,401);
    assert.ok(store.verify(bob.token));
    // When a recipient socket closes, presence changes without sending a message.
    // Use a fresh valid session for Alice before checking the disconnect.
    const aliceAgain=await store.login(credentials);
    const aliceSocket=await wsOpen(),againReady=waitMessage(aliceSocket.ws,'auth:ready');
    aliceSocket.ws.send(JSON.stringify(register(aliceAgain,ap.profile,bob.account.uid,aliceSocket.nonce,aliceKeys)));await againReady;
    // Register listener before closing the last Bob socket.
    const wentOffline=waitMessage(aliceSocket.ws,'presence:update',m=>m.uid===bob.account.uid&&m.online===false);
    wsB.close();assert.equal((await wentOffline).hidden,false);

  }finally{
    for(const ws of wss.clients)ws.terminate();
    await new Promise<void>(resolve=>wss.close(()=>resolve()));
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
    if(old===undefined)delete process.env.PAKSAP_OWNED_ONLY;else process.env.PAKSAP_OWNED_ONLY=old;
  }
});


test('manual-only server rejects every provider token without invoking an external verifier',async()=>{
  const store=new OwnedAccountStore(':memory:');
  let calls=0;
  const {server,wss}=await createPaksapApp({verifyFirebaseIdToken:async()=>{calls++;throw Error('External verifier must not run');}},store);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/account';
  try{
    const post=(path:string,body:unknown)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await(await fetch(base+'/capability')).json()).legacyGoogle,false);
    for(const idToken of ['forged','verified-google','verified-other'])assert.equal((await post('/google',{idToken})).status,410);
    assert.equal(calls,0);
    const created=await post('/register',credentials);assert.equal(created.status,200);
    const first=await created.json();
    for(let i=0;i<3;i++){
      const response=await post('/login',credentials);assert.equal(response.status,200);
      const next=await response.json();assert.equal(next.account.uid,first.account.uid);
      assert.equal((await fetch(base+'/session',{headers:{Authorization:'Bearer '+next.token}})).status,200);
      assert.equal((await fetch(base+'/logout',{method:'POST',headers:{Authorization:'Bearer '+next.token,'Content-Type':'application/json'},body:'{}'})).status,200);
      assert.equal((await fetch(base+'/session',{headers:{Authorization:'Bearer '+next.token}})).status,401);
    }
  }finally{for(const ws of wss.clients)ws.terminate();await new Promise<void>(r=>wss.close(()=>r()));await new Promise<void>(r=>server.close(()=>r()));store.close();}
});

test('preexisting account database gains public session identifiers without losing active credentials',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'paksap-session-migrate-')),file=join(dir,'accounts.sqlite');
  let store=new OwnedAccountStore(file);
  try{
    const first=store.loginGoogle('migration-fixture','Migration');
    store.close();
    const db=new DatabaseSync(file);
    db.exec('DROP INDEX account_sessions_public_id; ALTER TABLE account_sessions DROP COLUMN session_id; ALTER TABLE account_sessions DROP COLUMN device_label;');
    db.close();
    store=new OwnedAccountStore(file);
    const list=store.listSessions(first.token);
    assert.equal(list.length,1);assert.equal(list[0].current,true);assert.match(list[0].id,/^[a-f0-9]{32}$/);
    const second=store.loginGoogle('migration-fixture','Migration','iPhone Safari');
    assert.equal(store.listSessions(second.token).length,2);
    assert.equal(store.revokeOtherSessions(second.token,list[0].id),1);
    assert.equal(store.verify(first.token),null);assert.ok(store.verify(second.token));
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test('explicit primary recovery requires fresh credentials, preserves account code and invalidates old logins',async()=>{
  const store=new OwnedAccountStore(':memory:');
  const {server,wss}=await createPaksapApp({},store);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/account';
  const request=(path:string,token:string,body:any)=>fetch(url+path,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
  try{
    const first=await store.register(credentials),current=await store.login(credentials);
    const uid=first.account.uid,keys=generateKeys(uid),profile=store.profiles.publish(uid,'Test recovery',keys.publicFields);
    const nowBefore=Date.now()-100;
    const replace=generateKeys(uid);
    const body={confirm:'replace-primary',expectedFingerprint:profile.keyFingerprint,...replace.publicFields};
    assert.equal((await request('/profile/recover',current.token,{...body,confirm:false,password:credentials.password})).status,400);
    assert.equal((await request('/profile/recover',current.token,{...body,googleIdToken:'legacy-token'})).status,403);
    assert.equal((await request('/profile/recover',current.token,{...body,password:'incorrect'})).status,403);
    assert.equal((await request('/profile/recover',current.token,{...body,password:credentials.password,proof:'wrong'})).status,403);
    assert.equal(store.profiles.own(uid)?.keyFingerprint,profile.keyFingerprint);assert.ok(store.verify(first.token));
    const recovered=await request('/profile/recover',current.token,{...body,password:credentials.password});
    assert.equal(recovered.status,200);
    const {profile:newProfile}=await recovered.json();
    assert.equal(newProfile.paksapCode,profile.paksapCode);assert.equal(newProfile.uid,uid);assert.notEqual(newProfile.keyFingerprint,profile.keyFingerprint);
    assert.ok(store.verify(current.token));assert.equal(store.verify(first.token),null);
    assert.equal(store.linkedSessionAllowed(uid,nowBefore),false);assert.equal(store.linkedSessionAllowed(uid,Date.now()+1),true);
    assert.equal((await request('/profile/recover',current.token,{...body,password:credentials.password})).status,409);
    const passwordAccount=await store.register({...credentials,username:'recovery_password'});
    const pUid=passwordAccount.account.uid,pKeys=generateKeys(pUid),pProfile=store.profiles.publish(pUid,'Password',pKeys.publicFields);
    const pNew=generateKeys(pUid);
    assert.equal((await request('/profile/recover',passwordAccount.token,{confirm:'replace-primary',expectedFingerprint:pProfile.keyFingerprint,...pNew.publicFields,password:'incorrect'})).status,403);
    assert.equal((await request('/profile/recover',passwordAccount.token,{confirm:'replace-primary',expectedFingerprint:pProfile.keyFingerprint,...pNew.publicFields,password:credentials.password})).status,200);
  }finally{for(const ws of wss.clients)ws.terminate();await new Promise<void>(r=>wss.close(()=>r()));await new Promise<void>(r=>server.close(()=>r()));store.close();}
});

test('private account numbers increase across restart and deletion without changing invitation codes',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'paksap-number-')),file=join(dir,'accounts.sqlite');
  let store=new OwnedAccountStore(file);
  try{
    const a=await store.register({...credentials,username:'sequence_1'}),ak=generateKeys(a.account.uid);
    const p=store.profiles.publish(a.account.uid,a.account.displayName,ak.publicFields);
    assert.equal(p.accountNumber,'1');assert.equal(store.profiles.byCode(p.paksapCode,'other')?.accountNumber,undefined);
    store.close();const db=new DatabaseSync(file);db.exec('PRAGMA foreign_keys=ON');db.prepare('DELETE FROM accounts WHERE uid=?').run(a.account.uid);db.close();
    store=new OwnedAccountStore(file);
    const b=await store.register({...credentials,username:'sequence_2'}),bk=generateKeys(b.account.uid);
    const q=store.profiles.publish(b.account.uid,b.account.displayName,bk.publicFields);
    assert.equal(q.accountNumber,'2');assert.notEqual(p.paksapCode,q.paksapCode);
    assert.equal(store.profiles.update(b.account.uid,{displayName:'Renamed'}).accountNumber,'2');
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test('promotion directory requires opt-in business profiles and enforces both geographic policies',async()=>{
  const store=new OwnedAccountStore(':memory:');
  const app=await createPaksapApp({},store);
  await new Promise<void>(r=>app.server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+(app.server.address() as AddressInfo).port+'/api/account';
  const request=(route:string,token?:string,method='GET',body?:unknown,headers?:Record<string,string>)=>fetch(origin+route,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
  const make=async(name:string)=>{
    const session=await store.register({...credentials,username:'promo_'+name,displayName:'Private account '+name});
    const profile=store.profiles.publish(session.account.uid,session.account.displayName,generateKeys(session.account.uid).publicFields);
    return {...session,profile};
  };
  const business=(name:string,city:string,audience:string,country='PK')=>({kind:'business',name,category:'Education & tutoring',description:'Language lessons and writing support',offer:'Introductory lesson',country,city,audience});
  const settings='/promotion/settings',search='/promotion/search';
  const set=async(token:string,body:unknown)=>{const response=await request(settings,token,'PATCH',body);assert.equal(response.status,200,await response.clone().text());return response.json();};
  const find=async(token:string,body:unknown):Promise<import('../src/services/promotionDirectory').PromotionResults>=>{const response=await request(search,token,'POST',body);assert.equal(response.status,200,await response.clone().text());return response.json();};
  try{
    const [viewer,world,country,city,hidden,foreign]=await Promise.all(['viewer','world','country','city','hidden','foreign'].map(make));
    assert.equal((await request(settings)).status,401);
    assert.equal((await request(search,undefined,'POST',{})).status,401);
    assert.equal((await request(settings,viewer.token,'PATCH',{view:{scope:'worldwide'}},{Origin:'https://evil.invalid'})).status,403);
    assert.equal((await request(settings,viewer.token,'PATCH',{uid:world.account.uid})).status,400);
    assert.equal((await (await request(settings,viewer.token)).json()).business.kind,'personal');
    assert.equal((await (await request(settings,viewer.token)).json()).view.scope,'nobody');
    await set(world.token,{business:business('Global Learning','Rawalpindi','worldwide')});
    await set(country.token,{business:business('Country Learning','Lahore','country')});
    await set(city.token,{business:business('City Learning','Karachi','city')});
    await set(hidden.token,{business:business('Hidden Business','Private City','nobody')});
    await set(foreign.token,{business:business('Foreign Learning','London','worldwide','GB')});
    assert.deepEqual((await find(viewer.token,{})).listings,[]);
    await set(viewer.token,{view:{scope:'worldwide',country:'',city:''}});
    const global=await find(viewer.token,{});
    assert.deepEqual(global.listings.map(x=>x.name).sort(),['Foreign Learning','Global Learning']);
    const pakistan=await find(viewer.token,{country:'PK'});
    assert.deepEqual(pakistan.listings.map(x=>x.name).sort(),['Country Learning','Global Learning']);
    assert(pakistan.cities.includes('Karachi'));assert(!pakistan.cities.includes('Private City'));
    const karachi=await find(viewer.token,{country:'PK',city:'karachi',category:'Education & tutoring',query:'LEARNING'});
    assert.deepEqual(karachi.listings.map(x=>x.name),['City Learning']);
    assert.equal(karachi.listings[0].code,city.profile.paksapCode);
    assert.deepEqual(Object.keys(karachi.listings[0]).sort(),['uid','code','name','category','description','offer','country','city'].sort());
    assert(!JSON.stringify(karachi).includes(city.account.username));
    assert.equal((await find(viewer.token,{country:'PK',city:'karachi',category:'Food & restaurants'})).listings.length,0);
    await set(viewer.token,{view:{scope:'country',country:'PK',city:''}});
    assert((await find(viewer.token,{country:'GB'})).listings.every(x=>x.country==='PK'));
    await set(viewer.token,{view:{scope:'city',country:'PK',city:'Karachi'}});
    assert.deepEqual((await find(viewer.token,{country:'GB',city:'London'})).listings.map(x=>x.name),['City Learning']);
    await set(city.token,{business:{...business('City Learning','Karachi','nobody')}});
    assert.deepEqual((await find(viewer.token,{})).listings,[]);
    await set(world.token,{business:{kind:'personal'}});
    assert.equal(store.promotions.own(world.account.uid).business.kind,'personal');
    await set(viewer.token,{view:{scope:'worldwide',country:'',city:''}});
    assert(!JSON.stringify(await find(viewer.token,{})).includes('Global Learning'));
    await set(viewer.token,{view:{scope:'nobody',country:'',city:''}});
    assert.deepEqual(await find(viewer.token,{country:'PK'}),{listings:[],cities:[],nextPage:null});
    assert.equal((await request(settings,city.token,'PATCH',{business:business('Bad','Karachi','worldwide','XX')})).status,400);
    assert.equal((await request(settings,city.token,'PATCH',{business:{...business('Bad','Karachi','worldwide'),contactList:['someone']}})).status,400);
    assert.equal((await request(search,viewer.token,'POST',{country:'PK',page:-1})).status,400);
    assert.equal((await request(settings,viewer.token,'PATCH',{view:{scope:'city',country:'PK',city:''}})).status,400);
  }finally{
    for(const client of app.wss.clients)client.terminate();
    await new Promise<void>(resolve=>app.wss.close(()=>resolve()));
    app.server.closeAllConnections();await new Promise<void>(resolve=>app.server.close(()=>resolve()));
    store.close();
  }
});
