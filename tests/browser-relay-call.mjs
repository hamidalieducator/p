// Test-only: exercise PAKSAP's actual authenticated ICE endpoint and WebSocket
// call routing. The test runner provisions an isolated coturn instance.
import {authenticateOwned,loadOwnedIdentity,publishOwnedProfile,signOwnedSocketChallenge,logoutOwned} from '../src/services/ownedAccountClient.ts';
import {generateEphemeralCallKey,signCallPayload,verifyCallPayload,deriveCallSessionSecrets} from '../src/crypto/paksapCallCrypto.ts';
import {encryptMessageForPeer,decryptMessageEnvelope} from '../src/crypto/paksapCrypto.ts';
import {retentionBinding,retentionMetadata} from '../src/services/messageRetention.ts';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const check=(condition,message)=>{if(!condition)throw new Error(message);};
async function until(fn,label,timeout=18000){
  const end=Date.now()+timeout;
  while(Date.now()<end){const result=await fn();if(result)return result;await delay(150);}
  throw new Error(label);
}
async function connect(label){
  // Independent device-owned accounts: keys, credentials and identity are
  // allocated through the production client instead of the retired login API.
  const user=await authenticateOwned({username:'relay_fixture_'+label,displayName:'Relay fixture '+label,password:'Isolated relay fixture passphrase 2026'},true);
  const identity=await loadOwnedIdentity(user.uid);
  check(identity,'Missing locally generated relay identity');
  const profile=await publishOwnedProfile(user,identity);
  const token=await user.getIdToken();
  const ws=new WebSocket(location.origin.replace(/^http/,'ws')+'/ws');
  const client={user,identity,profile,ws,token,closed:null,receive:()=>{}};
  ws.onclose=e=>{client.closed=e.code;};
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Relay registration timed out')),10000);
      ws.onmessage=async ev=>{
        try{
          const m=JSON.parse(ev.data);
          if(m.type==='auth:challenge'){
            const deviceId='relay_fixture_'+label;
            ws.send(JSON.stringify({type:'auth:register',uid:user.uid,idToken:token,deviceId,deviceProof:await signOwnedSocketChallenge(user,identity,deviceId,m.nonce),...profile}));
          }else if(m.type==='auth:ready'){check(m.uid===user.uid,'Unexpected authenticated relay identity');clearTimeout(timer);resolve();}
          else if(m.type==='auth:error')throw new Error('Relay socket authentication rejected');
        }catch(e){clearTimeout(timer);reject(e);}
      };
      ws.onerror=()=>{clearTimeout(timer);reject(new Error('Relay fixture WebSocket error'));};
    });
    ws.onmessage=ev=>client.receive(JSON.parse(ev.data));
    const response=await fetch('/api/ice-servers',{headers:{Authorization:'Bearer '+token},cache:'no-store'});
    const ice=await response.json();
    check(response.ok&&ice.relayAvailable,'Authenticated ICE endpoint returned no relay');
    client.ice=ice.iceServers;
    return client;
  }catch(e){ws.close();throw e;}
}
let pair;
export async function setupRelayFixture(){
  const guest=await fetch('/api/ice-servers',{cache:'no-store'}).then(r=>r.json());
  check(!guest.relayAvailable,'Anonymous request received protected relay credentials');
  const a=await connect('a');
  try{pair=[a,await connect('b')];}catch(e){a.ws.close();throw e;}
  check(pair[0].user.uid!==pair[1].user.uid,'Fixture accounts are not independent');
  // Default call privacy is contacts-only. Wait for both authenticated
  // contact subscriptions before dialing rather than bypassing privacy.
  for(const [client,other] of [[pair[0],pair[1]],[pair[1],pair[0]]])await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Contact subscription timed out; socket state '+client.ws.readyState+', close code '+client.closed)),8000);
    client.receive=m=>{
      if(m.type==='account:revoked'){clearTimeout(timer);reject(new Error('Independent fixture session was revoked'));}
      if(m.type==='presence:update'&&m.uid===other.user.uid){clearTimeout(timer);client.receive=()=>{};resolve();}
    };
    client.ws.send(JSON.stringify({type:'contacts:sync',contacts:[other.user.uid]}));
  });
  return 'Relay credentials require an authenticated account: PASS';
}
export async function closeRelayFixture(){
  const clients=pair||[];pair=undefined;
  for(const client of clients){client.ws.close();await logoutOwned(client.user);}
}
function relayServers(client,transport){
  return client.ice.flatMap(s=>{
    const urls=(Array.isArray(s.urls)?s.urls:[s.urls]).filter(u=>u.startsWith('turn:')&&u.endsWith('?transport='+transport));
    return urls.length?[{...s,urls}]:[];
  });
}
async function receiveStats(pc,video){
  const report=await pc.getStats(),stats=[...report.values()];
  const transport=stats.find(s=>s.type==='transport'&&s.selectedCandidatePairId);
  const selected=transport&&report.get(transport.selectedCandidatePairId);
  if(!selected||selected.state!=='succeeded')return false;
  const local=report.get(selected.localCandidateId),remote=report.get(selected.remoteCandidateId);
  if(local?.candidateType!=='relay'||remote?.candidateType!=='relay')return false;
  const audio=stats.find(s=>s.type==='inbound-rtp'&&(s.kind||s.mediaType)==='audio');
  const frames=stats.find(s=>s.type==='inbound-rtp'&&(s.kind||s.mediaType)==='video');
  return (audio?.packetsReceived||0)>10&&(audio?.totalSamplesReceived||0)>0&&(!video||(frames?.framesDecoded||0)>2);
}
export async function relayCallTest(transport,mediaType,reverse=false){
  const [caller,callee]=reverse?[pair[1],pair[0]]:pair;
  const video=mediaType==='video';
  const callId='call_'+crypto.randomUUID();
  const sides=[caller,callee].map(c=>{
    const iceServers=relayServers(c,transport);check(iceServers.length,'Missing '+transport+' relay URLs');
    return {c,pc:new RTCPeerConnection({iceServers,iceTransportPolicy:'relay'}),stream:null,pending:[],outbound:[],descriptionSent:false,chain:Promise.resolve(),received:new MediaStream(),media:document.createElement(video?'video':'audio')};
  });
  const [a,b]=sides;let problem=null,ended=false;
  const send=(side,packet)=>side.c.ws.send(JSON.stringify({...packet,callId,targetUid:side===a?b.c.user.uid:a.c.user.uid}));
  const sendDescription=(side,type,extra={})=>{
    send(side,{type,sdp:side.pc.localDescription,...extra});
    side.descriptionSent=true;
    for(const candidate of side.outbound.splice(0))send(side,{type:'call:ice',candidate});
  };
  const setRemote=async(side,sdp)=>{
    await side.pc.setRemoteDescription(sdp);
    for(const candidate of side.pending.splice(0))await side.pc.addIceCandidate(candidate);
  };
  let callerEph,calleeEph,callerSas,calleeSas;
  const chatReceived=new Set(),chatReceipts=new Set();
  const chatText='Encrypted message while '+mediaType+' call is active';
  try{
    for(const side of sides){
      side.stream=await navigator.mediaDevices.getUserMedia({audio:true,video:video?{width:320,height:240}:false});
      for(const track of side.stream.getTracks())side.pc.addTrack(track,side.stream);
      side.media.muted=true;side.media.autoplay=true;side.media.playsInline=true;
      side.media.srcObject=side.received;document.body.append(side.media);
      side.pc.ontrack=e=>{side.received.addTrack(e.track);side.media.srcObject=new MediaStream(side.received.getTracks());void side.media.play().catch(()=>{});};
      side.pc.onicecandidate=e=>{
        if(!e.candidate)return;const candidate=e.candidate.toJSON();
        if(side.descriptionSent)send(side,{type:'call:ice',candidate});else side.outbound.push(candidate);
      };
      side.c.receive=m=>{side.chain=side.chain.then(async()=>{
        if(m.type==='chat:live-envelope'){
          const other=side===a?b:a,e=m.envelope;
          check(m.fromUid===other.c.user.uid&&e.senderUid===other.c.user.uid&&e.recipientUid===side.c.user.uid,'Wrong encrypted chat participant');
          const opened=await decryptMessageEnvelope({...e,retentionBinding:retentionBinding(e),myIdentity:side.c.identity,senderIdentitySignPub:other.c.identity.identitySignPub});
          check(opened.verifiedSignature&&opened.plaintext===chatText,'Concurrent call chat encryption or signature failed');
          chatReceived.add(e.id);
          side.c.ws.send(JSON.stringify({type:'chat:live-receipt',targetUid:other.c.user.uid,messageId:e.id,status:'delivered'}));
          return;
        }
        if(m.type==='chat:live-receipt'){
          check(m.fromUid===(side===a?b.c.user.uid:a.c.user.uid)&&m.status==='delivered','Invalid concurrent message receipt');
          chatReceipts.add(m.messageId);return;
        }
        if(m.callId!==callId)return;
        if(m.type==='call:unavailable')throw new Error('Authenticated call target unavailable');
        if(m.type==='call:incoming'&&side===b){
          check(m.fromUid===a.c.user.uid&&m.mediaType===mediaType,'Wrong caller or media type');
          check(await verifyCallPayload(callId+':'+m.ephemeralCallPub,m.signature,a.c.identity.identitySignPub),'Caller signature rejected');
          calleeEph=await generateEphemeralCallKey();
          calleeSas=(await deriveCallSessionSecrets(calleeEph.privateKey,m.ephemeralCallPub,callId)).sasCode;
          await setRemote(b,m.sdp);
          await b.pc.setLocalDescription(await b.pc.createAnswer());
          sendDescription(b,'call:answer',{ephemeralCallPub:calleeEph.publicKeyB64});
        }else if(m.type==='call:answer'&&side===a){
          check(m.fromUid===b.c.user.uid,'Wrong call-answer identity');
          callerSas=(await deriveCallSessionSecrets(callerEph.privateKey,m.ephemeralCallPub,callId)).sasCode;
          await setRemote(a,m.sdp);
        }else if(m.type==='call:ice'){
          check(m.fromUid===(side===a?b.c.user.uid:a.c.user.uid),'Wrong ICE sender');
          if(side.pc.remoteDescription)await side.pc.addIceCandidate(m.candidate);else side.pending.push(m.candidate);
        }else if(m.type==='call:hangup'&&side===b){ended=true;}
      }).catch(e=>{problem=e;});};
    }
    callerEph=await generateEphemeralCallKey();
    await a.pc.setLocalDescription(await a.pc.createOffer());
    sendDescription(a,'call:offer',{mediaType,ephemeralCallPub:callerEph.publicKeyB64,signature:await signCallPayload(callId+':'+callerEph.publicKeyB64,a.c.identity)});
    await until(async()=>{
      if(problem)throw problem;
      return callerSas&&callerSas===calleeSas&&sides.every(s=>s.pc.connectionState==='connected')&&
        (await Promise.all(sides.map(s=>receiveStats(s.pc,video)))).every(Boolean)&&
        (!video||sides.every(s=>s.media.videoWidth>0&&s.media.readyState>=2&&s.media.currentTime>0));
    },'No verified bidirectional '+mediaType+' media through forced '+transport+' relay; '+sides.map(s=>s.pc.connectionState).join('/'));
    const chatIds=await Promise.all(sides.map(async(side,i)=>{
      const other=side===a?b:a;
      const metadata=retentionMetadata(0,'msg_'+crypto.randomUUID(),'text',Date.now());
      const envelope={...metadata,senderUid:side.c.user.uid,recipientUid:other.c.user.uid,status:'sent',...await encryptMessageForPeer({senderUid:side.c.user.uid,recipientUid:other.c.user.uid,plaintext:chatText,retentionBinding:retentionBinding(metadata),ratchetCounter:i+1,senderIdentity:side.c.identity,recipientEcdhPub:other.c.identity.ecdhPub})};
      side.c.ws.send(JSON.stringify({type:'chat:live-envelope',targetUid:other.c.user.uid,envelope}));
      return envelope.id;
    }));
    await until(async()=>{
      if(problem)throw problem;
      return chatIds.every(id=>chatReceived.has(id)&&chatReceipts.has(id))&&sides.every(s=>s.pc.connectionState==='connected')&&(await Promise.all(sides.map(s=>receiveStats(s.pc,video)))).every(Boolean);
    },'Encrypted messages and verified receipts must arrive in both directions without interrupting the call',8000);
    send(a,{type:'call:hangup'});
    await until(async()=>ended,'Hangup did not reach other participant',4000);
    return 'Authenticated '+mediaType+' call through '+transport.toUpperCase()+' TURN only, both ends receive media and encrypted messages, verified receipts, matching SAS and hangup: PASS';
  }finally{
    for(const side of sides){side.c.receive=()=>{};side.pc.onicecandidate=null;side.pc.close();side.stream?.getTracks().forEach(t=>t.stop());side.received.getTracks().forEach(t=>t.stop());side.media.remove();}
  }
}
