// CPU and application-layer wire byte microbenchmark, NOT a network speed test.
import {randomBytes} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {PspEncoder,PspDecoder,encodePspPayload} from '../src/services/psp/codec.ts';
const session='01'.repeat(16),repeat=25;
const legacyFragment=18*1024;
const enc=new TextEncoder(),dec=new TextDecoder();
function oldRoundTrip(packet){
  const bytes=enc.encode(JSON.stringify(packet));
  if(bytes.length<=legacyFragment)return {wire:bytes.length,packets:1,result:JSON.parse(dec.decode(bytes))};
  let wire=0;
  const count=Math.ceil(bytes.length/legacyFragment),parts=[];
  for(let i=0;i<count;i++){
    const part=bytes.slice(i*legacyFragment,(i+1)*legacyFragment);
    let binary='';for(const b of part)binary+=String.fromCharCode(b);
    const data=btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    const raw=JSON.stringify({kind:'__paksap_fragment:v1',id:'00'.repeat(18),index:i,count,data});
    wire+=enc.encode(raw).length;
    const q=JSON.parse(raw);
    const decoded=atob(q.data.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-q.data.length%4)%4));
    parts.push(Uint8Array.from(decoded,c=>c.charCodeAt(0)));
  }
  const out=new Uint8Array(bytes.length);let n=0;for(const p of parts){out.set(p,n);n+=p.length;}
  return {wire,packets:count,result:JSON.parse(dec.decode(out))};
}
function newRoundTrip(packet){
  const tx=new PspEncoder(session),rx=new PspDecoder(session);let wire=0,packets=0,result;
  for(const frame of tx.frames(encodePspPayload(packet))){wire+=frame.byteLength;packets++;result=rx.accept(frame)??result;}
  return {wire,packets,result};
}
function measure(fn,packet){
  for(let i=0;i<3;i++)fn(packet);
  const samples=[];let result;
  for(let i=0;i<repeat;i++){const start=performance.now();result=fn(packet);samples.push(performance.now()-start);}
  if(JSON.stringify(result.result)!==JSON.stringify(packet))throw Error('Round trip changed data.');
  samples.sort((a,b)=>a-b);
  return {applicationBytes:result.wire,frames:result.packets,medianCpuMs:+samples[Math.floor(samples.length/2)].toFixed(3)};
}
const results=[];
for(const size of [128*1024+16,512*1024+16]){
  const packet={kind:'paksap:file-chunk:v1',conversationId:'alice_bob',senderUid:'alice',recipientUid:'bob',fileId:'fixture',index:0,chunkCount:1,data:randomBytes(size).toString('base64url')};
  const legacy=measure(oldRoundTrip,packet),psp=measure(newRoundTrip,packet);
  results.push({ciphertextBytes:size,legacy,psp,reductionPercent:+(100*(1-psp.applicationBytes/legacy.applicationBytes)).toFixed(2)});
}
console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,roundTripsPerSize:repeat,results},null,2));
