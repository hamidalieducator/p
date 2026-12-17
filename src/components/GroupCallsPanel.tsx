import {useEffect,useRef,useState} from 'react';
import {Copy,Mic,MicOff,PhoneOff,Plus,Pencil,Share2,Users,Video,VideoOff,X} from 'lucide-react';
import {GROUP_CALL_MAX_PARTICIPANTS,parseGroupInvite,validGroupSignal,type GroupPeer,type GroupSignal} from '../services/groupCallProtocol';
import {readLocalMessages,saveLocalMessage,deleteLocalMessage} from '../services/localEncryptedHistory';
type Group={id:string;name:string};
type ConnectedPeer={uid:string;name:string;stream:MediaStream|null;status:string};
type PeerConnection={pc:RTCPeerConnection;video:RTCRtpSender|null;remote:MediaStream;queued:RTCIceCandidateInit[]};
interface Props{
  owner:string;initialInvite?:string;onClose:()=>void;
  send:(message:Record<string,unknown>)=>boolean;
  subscribe:(callback:(message:Record<string,unknown>)=>void)=>()=>void;
  iceServers:()=>RTCIceServer[];
}
function MediaTile({stream,name,status,local=false}:{stream:MediaStream|null;name:string;status:string;local?:boolean}){
  const ref=useRef<HTMLVideoElement>(null);
  useEffect(()=>{const el=ref.current;if(el){el.srcObject=stream;void el.play().catch(()=>{});}},[stream]);
  return <div className="min-w-0 relative aspect-video rounded-xl bg-[#132529] border border-[#38525B] overflow-hidden">
    <div className="absolute inset-0 flex items-center justify-center text-[#759C9A] font-bold text-3xl">{name.slice(0,1).toUpperCase()}</div>
    <video ref={ref} autoPlay playsInline muted={local} className="absolute inset-0 w-full h-full object-contain"/>
    <div className="absolute bottom-0 inset-x-0 bg-black/60 py-2 px-3 flex items-center justify-between gap-1 text-xs"><span className="truncate">{name}</span><span className="shrink-0 text-[#C2D6D2]">{status}</span></div>
  </div>;
}
export function GroupCallsPanel({owner,initialInvite,onClose,send,subscribe,iceServers}:Props){
  const [groups,setGroups]=useState<Group[]>([]);
  const [name,setName]=useState('');
  const [invite,setInvite]=useState(initialInvite||'');
  const [error,setError]=useState('');
  const [status,setStatus]=useState<'idle'|'joining'|'joined'>('idle');
  const [room,setRoom]=useState<Group|null>(null);
  const [peers,setPeers]=useState<ConnectedPeer[]>([]);
  const [local,setLocal]=useState<MediaStream|null>(null);
  const [mic,setMic]=useState(true);
  const [camera,setCamera]=useState(false);
  const [copied,setCopied]=useState(false);
  const [busy,setBusy]=useState(false);
  const localRef=useRef<MediaStream|null>(null),roomRef=useRef<Group|null>(null);
  const pcs=useRef(new Map<string,PeerConnection>());
  const pending=useRef(new Map<string,RTCIceCandidateInit[]>());
  const dead=useRef(false),generation=useRef(0),timeout=useRef<number|undefined>(undefined);
  const groupConversation='local-groups:'+owner;
  useEffect(()=>{
    let live=true;
    void readLocalMessages<Group>(groupConversation,owner).then(rows=>{if(live)setGroups(rows.map(r=>r.payload).filter(g=>parseGroupInvite(g.id)&&typeof g.name==='string'));}).catch(()=>{if(live)setError('Saved groups could not be loaded.');});
    return()=>{live=false;};
  },[groupConversation,owner]);
  const remember=async(group:Group)=>{
    await saveLocalMessage({id:groupConversation+':'+group.id,conversationId:groupConversation,ownerId:owner,createdAt:Date.now(),payload:group});
    if(!dead.current)setGroups(prev=>[group,...prev.filter(g=>g.id!==group.id)]);
  };
  const reset=(notify=true)=>{
    generation.current++;
    if(timeout.current!==undefined)window.clearTimeout(timeout.current);
    if(notify&&roomRef.current)send({type:'group:leave',roomId:roomRef.current.id});
    roomRef.current=null;
    for(const {pc} of pcs.current.values()){pc.ontrack=null;pc.onconnectionstatechange=null;pc.close();}
    pcs.current.clear();pending.current.clear();
    localRef.current?.getTracks().forEach(t=>t.stop());localRef.current=null;
    if(!dead.current){setLocal(null);setPeers([]);setRoom(null);setStatus('idle');setCamera(false);setMic(true);setBusy(false);}
  };
  useEffect(()=>{
    dead.current=false;
    return()=>{dead.current=true;reset();};
  },[]);
  const updatePeer=(uid:string,patch:Partial<ConnectedPeer>)=>setPeers(prev=>prev.map(p=>p.uid===uid?{...p,...patch}:p));
  const signal=(uid:string,packet:GroupSignal)=>{const group=roomRef.current;if(group&&!send({type:'group:signal',roomId:group.id,targetUid:uid,signal:packet}))throw new Error('Connection to Paksap was lost.');};
  const addPeer=async(peer:GroupPeer,offer:boolean)=>{
    if(!roomRef.current||!localRef.current||peer.uid===owner)return;
    if(pcs.current.has(peer.uid))return;
    const pc=new RTCPeerConnection({iceServers:iceServers()});
    const remote=new MediaStream();
    // Establish both media slots once. A camera can be enabled without offer glare.
    for(const track of localRef.current.getAudioTracks())pc.addTrack(track,localRef.current);
    // The offerer creates the video slot. The answerer adopts the negotiated
    // transceiver after applying the offer, avoiding an unassociated sender.
    const video=offer?pc.addTransceiver('video',{direction:'sendrecv'}).sender:null;
    const cameraTrack=localRef.current.getVideoTracks()[0];
    if(cameraTrack&&video)await video.replaceTrack(cameraTrack);
    if(!roomRef.current||dead.current){pc.close();return;}
    const state={pc,video,remote,queued:pending.current.get(peer.uid)||[]};
    pending.current.delete(peer.uid);pcs.current.set(peer.uid,state);
    setPeers(prev=>prev.some(p=>p.uid===peer.uid)?prev:[...prev,{...peer,stream:null,status:'Connecting'}]);
    pc.ontrack=event=>{
      if(!remote.getTracks().some(t=>t.id===event.track.id))remote.addTrack(event.track);
      updatePeer(peer.uid,{stream:new MediaStream(remote.getTracks())});
    };
    pc.onconnectionstatechange=()=>{
      const connection=pc.connectionState;
      updatePeer(peer.uid,{status:connection==='connected'?'Connected':connection==='failed'?'Connection failed':connection==='disconnected'?'Reconnecting':'Connecting'});
      if(connection==='failed')setError('A direct media connection could not be established. A TURN relay may be required on this network.');
    };
    pc.onicecandidate=event=>{if(event.candidate&&pcs.current.get(peer.uid)?.pc===pc){try{signal(peer.uid,{kind:'ice',candidate:event.candidate.toJSON()});}catch{setError('Connection to Paksap was lost.');}}};
    if(offer){const sdp=await pc.createOffer();await pc.setLocalDescription(sdp);signal(peer.uid,{kind:'offer',sdp:{type:'offer',sdp:pc.localDescription?.sdp||sdp.sdp}});}
  };
  useEffect(()=>{
    let chain=Promise.resolve();
    return subscribe(message=>{
      chain=chain.then(async()=>{
        if(dead.current)return;
        if(message.type==='group:disconnected'){if(roomRef.current){reset(false);setError('Connection lost. Rejoin the group to continue.');}return;}
        if(message.type==='group:error'){if(roomRef.current){reset();setError(String(message.reason||'Group call could not connect.'));}return;}
        if(message.roomId!==roomRef.current?.id)return;
        if(message.type==='group:joined'){
          if(timeout.current!==undefined)window.clearTimeout(timeout.current);
          setStatus('joined');
          if(Array.isArray(message.peers))for(const peer of message.peers as GroupPeer[])await addPeer(peer,true);
        }else if(message.type==='group:peer'){
          const peer=message.peer as GroupPeer;
          if(peer?.uid)await addPeer(peer,false);
        }else if(message.type==='group:left'){
          const uid=String(message.uid);pcs.current.get(uid)?.pc.close();pcs.current.delete(uid);pending.current.delete(uid);
          setPeers(prev=>prev.filter(p=>p.uid!==uid));
        }else if(message.type==='group:signal'&&validGroupSignal(message.signal)){
          const uid=String(message.fromUid),packet=message.signal,state=pcs.current.get(uid);
          if(!state){
            if(packet.kind==='ice'&&pending.current.size<GROUP_CALL_MAX_PARTICIPANTS){
              const queue=pending.current.get(uid)||[];if(queue.length<64)queue.push(packet.candidate);pending.current.set(uid,queue);
            }
            return;
          }
          if(packet.kind==='ice'){
            if(state.pc.remoteDescription)await state.pc.addIceCandidate(packet.candidate).catch(()=>{});
            else if(state.queued.length<64)state.queued.push(packet.candidate);
          }else{
            await state.pc.setRemoteDescription(packet.sdp);
            for(const candidate of state.queued.splice(0))await state.pc.addIceCandidate(candidate).catch(()=>{});
            if(packet.kind==='offer'){
              const transceiver=state.pc.getTransceivers().find(t=>t.receiver.track.kind==='video');
              if(transceiver){transceiver.direction='sendrecv';state.video=transceiver.sender;const cameraTrack=localRef.current?.getVideoTracks()[0];if(cameraTrack)await state.video.replaceTrack(cameraTrack);}
              const answer=await state.pc.createAnswer();await state.pc.setLocalDescription(answer);
              signal(uid,{kind:'answer',sdp:{type:'answer',sdp:state.pc.localDescription?.sdp||answer.sdp}});
            }
          }
        }
      }).catch(()=>{if(!dead.current)setError('A participant could not connect. They can leave and rejoin.');});
    });
  },[subscribe,owner]);
  const join=async(group:Group)=>{
    if(roomRef.current||busy)return;
    const current=++generation.current;
    setBusy(true);setError('');setCopied(false);
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
      if(dead.current||generation.current!==current){stream.getTracks().forEach(t=>t.stop());return;}
      localRef.current=stream;setLocal(stream);roomRef.current=group;setRoom(group);setStatus('joining');
      if(!send({type:'group:join',roomId:group.id}))throw new Error('Paksap is still connecting. Try again in a moment.');
      timeout.current=window.setTimeout(()=>{if(roomRef.current?.id===group.id){reset();setError('Group join timed out. Rejoin to try again.');}},12000);
      void remember(group).catch(()=>setError('Group joined, but it could not be saved on this device.'));
    }catch(e){if(generation.current===current){reset();setError(e instanceof Error?e.message:'Allow microphone access to join the group.');}}
    finally{if(generation.current===current)setBusy(false);}
  };
  const create=()=>{if(!name.trim())return;void join({id:'grp_'+crypto.randomUUID().replaceAll('-',''),name:name.trim().slice(0,64)});};
  const joinInvite=()=>{const id=parseGroupInvite(invite);if(!id){setError('Enter a valid PAKSAP group invite link or code.');return;}void join(groups.find(g=>g.id===id)||{id,name:'Joined group'});};
  const copy=async(group:Group)=>{
    try{const url=new URL(window.location.href);url.hash='group='+group.id;await navigator.clipboard.writeText(url.toString());setCopied(true);}
    catch{setError('Clipboard unavailable. Share this group code: '+group.id);}
  };
  const rename=async(group:Group)=>{
    const value=window.prompt('Rename this saved group on your device',group.name)?.trim();
    if(!value)return;
    try{const updated={...group,name:value.slice(0,64)};await remember(updated);if(roomRef.current?.id===group.id){roomRef.current=updated;setRoom(updated);}}
    catch{setError('Could not rename group.');}
  };
  const share=async(group:Group)=>{
    const url=new URL(location.href);url.hash='group='+group.id;
    if(navigator.share){try{await navigator.share({title:'Join PAKSAP group call',url:url.toString()});return;}catch(error){if(error instanceof DOMException&&error.name==='AbortError')return;}}
    await copy(group);
  };
  const toggleCamera=async()=>{
    if(!localRef.current||!roomRef.current||busy)return;
    const current=generation.current;setBusy(true);setError('');
    try{
      if(camera){for(const p of pcs.current.values())await p.video?.replaceTrack(null);for(const t of localRef.current.getVideoTracks()){localRef.current.removeTrack(t);t.stop();}setCamera(false);}
      else{
        const stream=await navigator.mediaDevices.getUserMedia({video:{width:{ideal:640},height:{ideal:360},frameRate:{ideal:20,max:24}},audio:false});
        if(current!==generation.current||!localRef.current){stream.getTracks().forEach(t=>t.stop());return;}
        const track=stream.getVideoTracks()[0];localRef.current.addTrack(track);
        for(const p of pcs.current.values()){if(!p.video)continue;await p.video.replaceTrack(track);const params=p.video.getParameters();if(params.encodings?.length){params.encodings[0].maxBitrate=350000;await p.video.setParameters(params).catch(()=>{});}}
        setCamera(true);
      }
      if(localRef.current)setLocal(new MediaStream(localRef.current.getTracks()));
    }catch(e){setError(e instanceof Error?e.message:'Camera could not be enabled.');}
    finally{if(current===generation.current)setBusy(false);}
  };
  return <div role="dialog" aria-modal="true" aria-label="Group calls" className="fixed inset-0 z-[80] bg-black/70 flex items-stretch sm:items-center justify-center sm:p-5">
    <div className="bg-[#101F25] border border-[#36515A] w-full max-w-3xl sm:rounded-2xl flex flex-col min-h-0 max-h-full text-[#E9EDEF] shadow-2xl">
      <header className="px-4 py-4 border-b border-[#36515A] flex items-center gap-3">
        <Users className="text-[#38D8A5] shrink-0"/><div className="flex-1 min-w-0"><h2 className="font-semibold truncate">{room?.name||'Group calls'}</h2><p className="text-xs text-[#AEBAC1]">{status==='joined'?`${peers.length+1} / ${GROUP_CALL_MAX_PARTICIPANTS} participants`: 'Reusable invite links · voice and video'}</p></div>
        <button type="button" aria-label="Close group calls" onClick={onClose} className="p-2 rounded-lg hover:bg-[#253C43]"><X/></button>
      </header>
      <div className="flex-1 min-h-0 overflow-auto p-4 space-y-4">
        {error&&<p role="alert" className="rounded-lg border border-red-400/40 bg-[#3A2024] px-3 py-2 text-sm text-red-200">{error}</p>}
        {room?<><div className="flex items-center gap-2 flex-wrap"><button className="rounded-lg bg-[#253C43] px-3 py-2 text-sm inline-flex gap-2 items-center" onClick={()=>void copy(room)}><Copy size={16}/>{copied?'Invite copied':'Copy invite link'}</button><button className="rounded-lg bg-[#253C43] px-3 py-2 text-sm inline-flex gap-2 items-center" onClick={()=>void share(room)}><Share2 size={16}/> Share</button><button className="rounded-lg bg-[#253C43] px-3 py-2 text-sm inline-flex gap-2 items-center" onClick={()=>void rename(room)}><Pencil size={16}/> Rename</button><code className="text-[11px] break-all text-[#AEBAC1]">{room.id}</code></div>
        {status==='joining'?<p className="text-sm text-[#AEBAC1]">Joining group…</p>:<div className="grid grid-cols-1 min-[440px]:grid-cols-2 md:grid-cols-3 gap-3"><MediaTile stream={local} name="You" status={mic?'Mic on':'Muted'} local/>{peers.map(p=><MediaTile key={p.uid} stream={p.stream} name={p.name} status={p.status}/>)}</div>}
        {status==='joined'&&!peers.length&&<p className="text-sm text-[#AEBAC1]">Share the invite link. Friends can join when their app is open and they are signed in.</p>}</>:<>
          <div className="rounded-xl bg-[#1D3038] p-4 space-y-3"><label className="text-sm font-medium block" htmlFor="new-group-name">Create a group</label><input id="new-group-name" value={name} maxLength={64} onChange={e=>setName(e.target.value)} placeholder="Group name" className="w-full bg-[#101F25] rounded-lg border border-[#38525B] p-3 text-base outline-none focus:border-[#38D8A5]"/><button disabled={!name.trim()||busy} onClick={create} className="w-full flex items-center justify-center gap-2 bg-[#38D8A5] text-[#0A1B19] rounded-lg py-3 font-semibold disabled:opacity-40"><Plus size={19}/> Create and call</button></div>
          <div className="rounded-xl bg-[#1D3038] p-4 space-y-3"><label className="text-sm font-medium block" htmlFor="group-invite">Join a group call</label><input id="group-invite" value={invite} onChange={e=>setInvite(e.target.value)} placeholder="Paste invite link or group code" className="w-full bg-[#101F25] rounded-lg border border-[#38525B] p-3 text-base outline-none focus:border-[#38D8A5]"/><button disabled={!invite.trim()||busy} onClick={joinInvite} className="w-full bg-[#253C43] border border-[#38525B] rounded-lg py-3 font-semibold disabled:opacity-40">Join call</button></div>
          {groups.length>0&&<section><h3 className="text-sm font-medium mb-2">Saved groups</h3>{groups.map(g=><div key={g.id} className="flex flex-wrap items-center gap-2 border-b border-[#38525B] py-2"><span className="flex-1 min-w-0 truncate text-sm">{g.name}</span><button aria-label={'Copy invite for '+g.name} onClick={()=>void copy(g)} className="p-2"><Copy size={18}/></button><button aria-label={'Rename '+g.name} onClick={()=>void rename(g)} className="p-2"><Pencil size={16}/></button><button disabled={busy} onClick={()=>void join(g)} className="rounded-lg bg-[#253C43] px-3 py-2 text-sm">Call</button><button aria-label={'Remove '+g.name} className="p-2" onClick={()=>void deleteLocalMessage(groupConversation+':'+g.id).then(()=>setGroups(prev=>prev.filter(x=>x.id!==g.id))).catch(()=>setError('Could not remove group.'))}><X size={17}/></button></div>)}</section>}
          <p className="text-xs leading-relaxed text-[#AEBAC1]">Direct group calls support up to {GROUP_CALL_MAX_PARTICIPANTS} simultaneous participants. Calls use device-to-device encrypted media, with a relay when configured. You can reuse the same group invite for future calls. Share invitations only with people you trust.</p>
        </>}
      </div>
      {room&&<footer className="flex items-center justify-center gap-3 border-t border-[#36515A] p-4"><button type="button" onClick={()=>{const next=!mic;localRef.current?.getAudioTracks().forEach(t=>t.enabled=next);setMic(next);}} aria-label={mic?'Mute microphone':'Unmute microphone'} className="rounded-full p-3 bg-[#253C43]">{mic?<Mic/>:<MicOff/>}</button><button type="button" disabled={busy||status!=='joined'} onClick={()=>void toggleCamera()} aria-label={camera?'Turn camera off':'Turn camera on'} className="rounded-full p-3 bg-[#253C43] disabled:opacity-50">{camera?<Video/>:<VideoOff/>}</button><button type="button" onClick={()=>reset()} className="rounded-full px-5 py-3 bg-red-600 font-semibold flex gap-2 items-center"><PhoneOff size={20}/> Leave</button></footer>}
    </div>
  </div>;
}
