import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {DeviceOnlyAccountStore} from '../src/server/deviceOnlyAccountStore.ts';
import {createPaksapApp} from '../server.ts';
import {directoryProof,ownedSocketProof} from '../src/server/ownedProfileStore.ts';
import WebSocket from 'ws';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';

import {sealDeviceCredentials,openDeviceCredentials} from '../src/services/deviceCredentials';
const secret='test-secret-only-not-for-deployment-123456789';
function device(){
 const s=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),e=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const encode=(k:typeof s.publicKey)=>k.export({type:'spki',format:'der'}).toString('base64url');
 return {sign:encode(s.publicKey),exchange:encode(e.publicKey),proof:(v:unknown)=>sign('sha256',Buffer.from(typeof v==='string'?v:JSON.stringify(v)),{key:s.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};
}
function allocate(store:DeviceOnlyAccountStore,d:ReturnType<typeof device>){
 const {nonce}=store.challenge();return store.allocate({nonce,sign:d.sign,exchange:d.exchange,proof:d.proof(['paksap-id-allocate-v1',nonce,d.sign,d.exchange])});
}
function connect(store:DeviceOnlyAccountStore,d:ReturnType<typeof device>,a:ReturnType<typeof allocate>){
 const {nonce}=store.challenge();return store.connect({nonce,certificate:a.certificate,proof:d.proof(['paksap-id-connect-v1',nonce,a.certificate]),directoryProof:d.proof(directoryProof(a.uid,d.sign,d.exchange)),profile:{displayName:'Private on-device Test Name'}});
}
test('only counter persists, strictly increasing IDs and certificate ownership survive restart',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'paksap-counter-test-')),file=join(dir,'counter.db');
 let store=new DeviceOnlyAccountStore(file,secret);
 try{
  const d=device(),other=device(),first=allocate(store,d),second=allocate(store,other);
  assert.equal(first.number,'1');assert.equal(second.number,'2');assert.notEqual(first.uid,second.uid);
  const a=connect(store,d,first);
  assert.equal(a.profile.accountNumber,'1');assert.equal(a.profile.paksapCode,'PK-000001');
  assert.equal(store.profiles.own(first.uid)?.displayName,'Private on-device Test Name');
  assert.throws(()=>connect(store,other,first),/proof/i);
  assert.throws(()=>store.certificate(first.certificate.replace(/.$/,'!')),/certificate/i);
  const nonce=store.challenge().nonce;
  const payload={nonce,sign:d.sign,exchange:d.exchange,proof:d.proof(['paksap-id-allocate-v1',nonce,d.sign,d.exchange])};
  assert.equal(store.allocate(payload).number,'3');assert.throws(()=>store.allocate(payload),/expired/);
  await assert.rejects(store.register(),/device-only/);await assert.rejects(store.login(),/own device/);
  store.close();
  const disk=new DatabaseSync(file,{readOnly:true});
  assert.deepEqual(disk.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name),['id_counter']);
  assert.equal(disk.prepare('SELECT last FROM id_counter').get()?.last,'3');assert.equal(disk.prepare('SELECT first FROM id_counter').get()?.first,'1');disk.close();
  assert.deepEqual(readdirSync(dir),['counter.db']);assert.ok(!readFileSync(file).includes(Buffer.from('Private on-device Test Name')));
  store=new DeviceOnlyAccountStore(file,secret);
  assert.equal(store.verify(a.token),null);assert.equal(store.profiles.own(first.uid),null);
  assert.equal(connect(store,d,first).account.uid,first.uid);assert.equal(allocate(store,device()).number,'4');
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
test('20 restored devices can authenticate the same assigned ID without allocating new numbers',()=>{
 const dir=mkdtempSync(join(tmpdir(),'paksap-counter-devices-')),file=join(dir,'counter.db'),store=new DeviceOnlyAccountStore(file,secret);
 try{const d=device(),a=allocate(store,d),sessions=Array.from({length:20},()=>connect(store,d,a));assert.equal(new Set(sessions.map(s=>s.token)).size,20);for(const session of sessions)assert.equal(store.verify(session.token)?.account.uid,a.uid);assert.equal(allocate(store,device()).number,'2');}
 finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
test('counter refuses an existing legacy account file',()=>{
 const dir=mkdtempSync(join(tmpdir(),'paksap-counter-test-')),file=join(dir,'legacy.db');
 try{const db=new DatabaseSync(file);db.exec('CREATE TABLE accounts(uid TEXT)');db.close();assert.throws(()=>new DeviceOnlyAccountStore(file,secret),/other tables/);}finally{rmSync(dir,{recursive:true,force:true});}
});
test('HTTP endpoints reject credentials, two ID owners can authenticate realtime sockets',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'paksap-counter-http-')),store=new DeviceOnlyAccountStore(join(dir,'counter.db'),secret);
 const app=await createPaksapApp({sessionSecret:secret},store);const {server,wss}=app;
 const clients:WebSocket[]=[];
 try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address() as AddressInfo,base='http://127.0.0.1:'+address.port;
  const post=(url:string,body:unknown)=>fetch(base+'/api/account'+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post('/register',{username:'secret',password:'never sent by app'})).status,410);
  assert.equal((await post('/allocate',{username:'secret'})).status,400);
  async function allocateHttp(d:ReturnType<typeof device>){
   const challenge=await post('/challenge',{});assert.equal(challenge.status,200);
   const {nonce}=await challenge.json();
   const body={nonce,sign:d.sign,exchange:d.exchange,proof:d.proof(['paksap-id-allocate-v1',nonce,d.sign,d.exchange])};
   const response=await post('/allocate',body);assert.equal(response.status,200);
   const assigned=await response.json() as ReturnType<typeof allocate>;
   assert.equal((await post('/allocate',body)).status,403);
   return assigned;
  }
  async function connectHttp(d:ReturnType<typeof device>,a:ReturnType<typeof allocate>){
   const {nonce}=await (await post('/challenge',{})).json();
   const body={nonce,certificate:a.certificate,proof:d.proof(['paksap-id-connect-v1',nonce,a.certificate]),directoryProof:d.proof(directoryProof(a.uid,d.sign,d.exchange)),profile:{displayName:'HTTP Fixture'}};
   const response=await post('/connect',body);assert.equal(response.status,200);
   assert.equal(response.headers.get('set-cookie'),null);
   assert.equal((await post('/connect',body)).status,403);
   return await response.json() as ReturnType<DeviceOnlyAccountStore['connect']>;
  }
  const d1=device(),d2=device(),a=await allocateHttp(d1),b=await allocateHttp(d2),one=await connectHttp(d1,a),two=await connectHttp(d2,b);
  assert.equal(a.number,'1');assert.equal(b.number,'2');
  async function open(d:ReturnType<typeof device>,s:typeof one){
   const ws=new WebSocket(base.replace('http','ws')+'/ws');clients.push(ws);
   await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('socket authentication timeout')),5000);
    ws.on('error',reject);
    ws.on('message',raw=>{const m=JSON.parse(raw.toString());if(m.type==='auth:challenge'){
      const deviceId='device'+s.account.uid,profile=s.profile;
      ws.send(JSON.stringify({type:'auth:register',uid:s.account.uid,idToken:s.token,deviceId,deviceProof:d.proof(ownedSocketProof(s.account.uid,deviceId,m.nonce)),identityKeyPub:d.sign,ecdhKeyPub:d.exchange,keyFingerprint:profile.keyFingerprint,paksapCode:profile.paksapCode,displayName:profile.displayName,contacts:[],blocked:[]}));
    }else if(m.type==='auth:ready'){clearTimeout(timer);resolve();}else if(m.type==='auth:error'){clearTimeout(timer);reject(Error(m.reason));}});
   });
   return ws;
  }
  const firstWs=await open(d1,one);
  const offline=await fetch(base+'/api/account/directory/code/PK-000002',{headers:{Authorization:'Bearer '+one.token}});assert.equal(offline.status,404);
  const secondWs=await open(d2,two);
  const delivered=new Promise<Record<string,unknown>>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Timed out waiting for RTC offer')),5000);
    secondWs.on('message',raw=>{const m=JSON.parse(raw.toString());if(m.type==='rtc:offer'){clearTimeout(timer);resolve(m);}});
  });
  firstWs.send(JSON.stringify({type:'rtc:offer',targetUid:b.uid,sessionId:'sequential_id_offer',sdp:'test SDP'}));
  assert.equal((await delivered).fromUid,a.uid);
  const response=await fetch(base+'/api/account/directory/code/PK-000002',{headers:{Authorization:'Bearer '+one.token}});
  assert.equal(response.status,200);assert.equal((await response.json()).profile.uid,b.uid);
  store.promotions.update(two.account.uid,{business:{kind:'business',name:'Live Fixture',category:'Technology & IT',description:'Public fixture',offer:'',country:'PK',city:'Islamabad',audience:'worldwide'}});
  store.promotions.update(one.account.uid,{view:{scope:'worldwide',country:'',city:''}});
  assert.equal(store.promotions.search(one.account.uid,{}).listings[0]?.name,'Live Fixture');
  store.setOnline(two.account.uid,false);
  assert.equal(store.promotions.search(one.account.uid,{}).listings.length,0);
  const health=await (await fetch(base+'/api/health')).json();assert.equal(health.capabilities.counterOnly,true);assert.equal(health.capabilities.durablePairing,false);
 }finally{for(const client of clients)client.terminate();await new Promise<void>(r=>wss.close(()=>r()));await new Promise<void>(r=>server.close(()=>r()));store.close();rmSync(dir,{recursive:true,force:true});}
});

test('credentials are encrypted locally and cannot be opened with wrong passphrase or changed UID',async()=>{
 const a={uid:'pk_00000000000000000000000000000001',username:'local_user',displayName:'Private Name',certificate:'paksap-id-v1.test-certificate'};
 const pass='local password test passphrase';
 const sealed=await sealDeviceCredentials(a,pass);
 assert.equal(JSON.stringify(sealed).includes(pass),false);
 assert.equal(JSON.stringify(sealed).includes(a.displayName),false);
 assert.equal(JSON.stringify(sealed).includes(a.certificate),false);
 assert.deepEqual(await openDeviceCredentials(sealed,pass),a);
 await assert.rejects(openDeviceCredentials(sealed,'wrong password'),/Incorrect passphrase/);
 await assert.rejects(openDeviceCredentials({...sealed,uid:'pk_00000000000000000000000000000002'},pass),/Incorrect passphrase/);
});

test('read-only legacy migration preserves UID, number, contact code, keys and high-water; original proof required',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'paksap-migrate-')),legacy=join(dir,'legacy.sqlite'),file=join(dir,'counter.sqlite');
 const {OwnedAccountStore}=await import('../src/server/ownedAccountStore.ts');
 const d=device(),pre=device(),other=device(),old=new OwnedAccountStore(legacy);
 const password='Original migration passphrase 2026',username='old_member';
 let store:DeviceOnlyAccountStore|undefined;
 try{
  const session=await old.register({username,password,displayName:'Original Member'});
  const profile=old.profiles.publish(session.account.uid,'Original Member',{identityKeyPub:d.sign,ecdhKeyPub:d.exchange,proof:d.proof(directoryProof(session.account.uid,d.sign,d.exchange))});
  const another=await old.register({username:'pre_counter',password,displayName:'Pre-counter Member'});
  old.profiles.publish(another.account.uid,'Pre-counter Member',{identityKeyPub:pre.sign,ecdhKeyPub:pre.exchange,proof:pre.proof(directoryProof(another.account.uid,pre.sign,pre.exchange))});
  old.close();
  // Simulate a profile from before accountNumber was introduced.
  const db=new DatabaseSync(legacy);db.prepare("UPDATE account_profiles SET profile=json_remove(profile,'$.accountNumber') WHERE uid=?").run(another.account.uid);db.close();
  const original=readFileSync(legacy);
  store=new DeviceOnlyAccountStore(file,secret,Date.now,legacy);
  assert.equal(store.migrationAvailable,true);
  assert.equal(allocate(store,other).number,'4'); // old high water 2, reserved ID 3
  await assert.rejects(store.beginLegacyMigration({username,password:'Wrong passphrase migration test'}),/Incorrect legacy/);
  const grant=await store.beginLegacyMigration({username,password});
  const payload=['paksap-legacy-migrate-v1',grant.nonce,grant.uid,grant.number,d.sign,d.exchange];
  assert.throws(()=>store!.finishLegacyMigration({nonce:grant.nonce,proof:other.proof(payload)}),/proof/i);
  assert.throws(()=>store!.finishLegacyMigration({nonce:grant.nonce,proof:d.proof(payload)}),/expired/i);
  const good=await store.beginLegacyMigration({username,password});
  const assigned=store.finishLegacyMigration({nonce:good.nonce,proof:d.proof(['paksap-legacy-migrate-v1',good.nonce,good.uid,good.number,d.sign,d.exchange])});
  assert.equal(assigned.uid,session.account.uid);assert.equal(assigned.number,profile.accountNumber);
  const connected=connect(store,d,assigned);
  assert.equal(connected.profile.paksapCode,profile.paksapCode);assert.equal(connected.profile.accountNumber,profile.accountNumber);
  assert.equal(store.profiles.byCode(profile.paksapCode,other.sign)?.uid,session.account.uid);
  assert.equal(store.profiles.byCode('PK-000001',other.sign)?.uid,session.account.uid);
  const older=await store.beginLegacyMigration({username:'pre_counter',password});assert.equal(older.number,'3');
  store.close();store=undefined;
  assert.deepEqual(readFileSync(legacy),original); // no legacy writes
  store=new DeviceOnlyAccountStore(file,secret); // bridge can be removed
  assert.equal(connect(store,d,assigned).profile.paksapCode,profile.paksapCode);
  assert.equal(allocate(store,device()).number,'5');
  await assert.rejects(store.beginLegacyMigration({username,password}),/disabled/i);
  const disk=new DatabaseSync(file,{readOnly:true});assert.deepEqual(disk.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name),['id_counter']);assert.equal(disk.prepare('SELECT last FROM id_counter').get()?.last,'5');disk.close();
 }finally{store?.close();rmSync(dir,{recursive:true,force:true});}
});
