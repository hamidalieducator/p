import {startOngoingCall,stopOngoingCall,backgroundNativeCall} from '../services/ongoingCall';
import {MonogramAvatar} from './MonogramAvatar';
import {useAppBackLayer} from '../hooks/useAppBackLayer';
import {useEffect,useRef,useState} from 'react';
import {Copy,Mic,MicOff,PhoneOff,Plus,Pencil,Share2,Users,Video,VideoOff,SwitchCamera,MonitorUp,X,Trash2,Check} from './PaksapIcons';
import {GROUP_CALL_MAX_PARTICIPANTS,parseGroupInvite,validGroupSignal,type GroupPeer,type GroupSignal} from '../services/groupCallProtocol';
import {deleteLocalMessage} from '../services/localEncryptedHistory';
import {copyChatText} from '../services/chatExport';
import {shareText} from '../services/shareText';
import {changeCamera,cameraFacingOf,oppositeFacing,type CameraFacing} from '../services/cameraSwitch';
import {requestScreenCapture,stopScreenCapture,screenCaptureKind,screenCaptureHelp} from '../services/screenCapture';
import {isManagedGroup,newGroupRoomId,groupRoom,saveSavedGroup,loadSavedGroups,MAX_GROUP_MEMBERS,type SavedGroup as Group,type ManagedGroup,type GroupMember,type GroupUpdate} from '../services/managedGroups';
type ConnectedPeer={uid:string;name:string;stream:MediaStream|null;status:string};
type PeerConnection={pc:RTCPeerConnection;video:RTCRtpSender|null;remote:MediaStream;queued:RTCIceCandidateInit[]};
interface Props{
  owner:string;ownerName:string;contacts:GroupMember[];initialInvite?:string;onClose:()=>void;onCallActiveChange?:(active:boolean)=>void;
  signTicket:(roomId:string,memberUid:string)=>Promise<string>;queueUpdate:(memberUid:string,update:GroupUpdate)=>Promise<{ok:boolean;error?:string}>;
  send:(message:Record<string,unknown>)=>boolean;
  subscribe:(callback:(message:Record<string,unknown>)=>void)=>()=>void;
  iceServers:()=>RTCIceServer[];
  refreshIceServers?:()=>Promise<RTCIceServer[]>;
}
function MediaTile({stream,name,status,local=false}:{stream:MediaStream|null;name:string;status:string;local?:boolean}){
  const ref=useRef<HTMLVideoElement>(null);
  useEffect(()=>{const el=ref.current;if(el){el.srcObject=stream;void el.play().catch(()=>{});}},[stream]);
  return <div className="min-w-0 relative aspect-video rounded-xl bg-[#132529] border border-[#38525B] overflow-hidden">
    <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-16 h-16 flex items-center justify-center text-2xl">{<MonogramAvatar name={name}/>}</div>
    <video ref={ref} autoPlay playsInline muted={local} className="absolute inset-0 w-full h-full object-contain"/>
    <div className="absolute bottom-0 inset-x-0 bg-black/60 py-2 px-3 flex items-center justify-between gap-1 text-xs"><span className="truncate">{name}</span><span className="shrink-0 text-[#C2D6D2]">{status}</span></div>
  </div>;
}
export function GroupCallsPanel({owner,ownerName,contacts,initialInvite,onClose,onCallActiveChange,send,subscribe,iceServers,signTicket,queueUpdate,refreshIceServers}:Props){
  const [groups,setGroups]=useState<Group[]>([]);
  const [groupSelection,setGroupSelection]=useState<string[]>([]);
  const [selectingGroups,setSelectingGroups]=useState(false);
  const [bulkGroupBusy,setBulkGroupBusy]=useState(false);
  const [name,setName]=useState('');
  const [invite,setInvite]=useState(initialInvite||'');
  const [error,setError]=useState('');
  const [status,setStatus]=useState<'idle'|'joining'|'joined'>('idle');
  const [room,setRoom]=useState<Group|null>(null);
  const [minimized,setMinimized]=useState(false);
  const [peers,setPeers]=useState<ConnectedPeer[]>([]);
  const [local,setLocal]=useState<MediaStream|null>(null);
  const [mic,setMic]=useState(true);
  const [camera,setCamera]=useState(false);
  const [facing,setFacing]=useState<CameraFacing>('user');
  const cameraBusyRef=useRef(false);
  const screenRef=useRef<MediaStream|null>(null),screenAbort=useRef<AbortController|null>(null);
  const [sharing,setSharing]=useState(false),[sharePending,setSharePending]=useState(false);
  const [screenNotice,setScreenNotice]=useState('');
  const [copied,setCopied]=useState(false);
  const [shareNotice,setShareNotice]=useState('');
  const [shareFallback,setShareFallback]=useState('');
  const [busy,setBusy]=useState(false);
  const [settingsId,setSettingsId]=useState('');
  const [editName,setEditName]=useState('');
  const [editDescription,setEditDescription]=useState('');
  const [addUid,setAddUid]=useState('');
  const [syncNotice,setSyncNotice]=useState('');
  const activeSettings=groups.find(g=>g.id===settingsId);
  useAppBackLayer(!minimized||status==='idle',80,()=>{
    if(settingsId){setSettingsId('');return true;}
    if(selectingGroups){if(!bulkGroupBusy){setSelectingGroups(false);setGroupSelection([]);}return true;}
    if(status!=='idle'){setMinimized(true);return true;}
    onClose();return true;
  });

  const localRef=useRef<MediaStream|null>(null),roomRef=useRef<Group|null>(null);
  const pcs=useRef(new Map<string,PeerConnection>());
  const pending=useRef(new Map<string,RTCIceCandidateInit[]>());
  const dead=useRef(false),generation=useRef(0),timeout=useRef<number|undefined>(undefined);
  const groupConversation='local-groups:'+owner;
  useEffect(()=>{
    let live=true;
    const refresh=()=>void loadSavedGroups(owner).then(rows=>{if(live)setGroups(rows);}).catch(()=>{if(live)setError('Saved groups could not be loaded.');});
    refresh();window.addEventListener('paksap:groups-updated',refresh);
    return()=>{live=false;window.removeEventListener('paksap:groups-updated',refresh);};
  },[groupConversation,owner]);
  const remember=async(group:Group)=>{
    await saveSavedGroup(owner,group);
    if(!dead.current)setGroups(prev=>[group,...prev.filter(g=>g.id!==group.id)]);
  };
  const openSettings=(g:Group)=>{setSettingsId(g.id);setEditName(g.name);setEditDescription(g.description||'');setAddUid('');setSyncNotice('');};
  const publish=async(group:ManagedGroup,removed:string[]=[]):Promise<boolean>=>{
    setBusy(true);setError('');setSyncNotice('');
    try{
      const pendingRemovals=new Map((group.removedNotices||[]).map(n=>[n.uid,n.revision]));
      if(!group.removed)for(const member of group.members)pendingRemovals.delete(member.uid);
      for(const uid of removed)pendingRemovals.set(uid,group.revision);
      const next={...group,ticket:group.removed?'':await signTicket(group.roomId,owner),removedNotices:[...pendingRemovals].map(([uid,revision])=>({uid,revision}))};
      await remember(next);
      const updates:{uid:string;update:GroupUpdate}[]=next.removed?[]:next.members.filter(m=>m.uid!==owner).map(m=>({uid:m.uid,update:{kind:'snapshot',group:next}}));
      for(const [uid,revision] of pendingRemovals)updates.push({uid,update:{kind:'removed',id:next.id,adminUid:owner,revision}});
      let queued=0;const failed:string[]=[];
      for(const {uid,update} of updates){try{const result=await queueUpdate(uid,update);if(result.ok){queued++;if(update.kind==='removed')pendingRemovals.delete(uid);}else failed.push(uid);}catch{failed.push(uid);}}
      await remember({...next,removedNotices:[...pendingRemovals].map(([uid,revision])=>({uid,revision}))});
      setSyncNotice(failed.length?queued+' updates queued. '+failed.length+' could not be queued; reconnect those contacts and sync again.':updates.length?queued+' updates securely queued for delivery.':'Group saved on this device.');
      return true;
    }catch(e){setError(e instanceof Error?e.message:'Group could not be saved.');return false;}
    finally{setBusy(false);}
  };
  const updateGroup=async(g:ManagedGroup,patch:Partial<ManagedGroup>,removed:string[]=[])=>
    publish({...g,...patch,revision:g.revision+1,...(removed.length?{roomId:newGroupRoomId(owner)}:{})},removed);
  const leaveGroup=async(g:ManagedGroup,confirmed=false)=>{
    if(!confirmed&&!confirm('Leave this group on this device?'))return;
    setBusy(true);try{
      await remember({...g,left:true});
      const result=await queueUpdate(g.adminUid,{kind:'leave',id:g.id,adminUid:g.adminUid,memberUid:owner});
      setSyncNotice(result.ok?'Left group. Your request is queued for the admin.':'Left locally. The admin could not be notified; contact them to remove you.');
      setSettingsId('');
    }catch{setError('Could not leave the group.');}finally{setBusy(false);}
  };
  const deleteManaged=async(g:ManagedGroup,confirmed=false)=>{
    if(!confirmed&&!confirm('Delete this group and queue removal notices for all members?'))return;
    if(await publish({...g,revision:g.revision+1,removed:true,ticket:''},g.members.filter(m=>m.uid!==owner).map(m=>m.uid)))setSettingsId('');
  };
  const removeGroup=async(g:Group,confirmed=false)=>{
    if(isManagedGroup(g)){if(g.adminUid===owner)await deleteManaged(g,confirmed);else await leaveGroup(g,confirmed);return;}
    if(!confirmed&&!confirm('Remove this saved group call link?'))return;
    try{await deleteLocalMessage(groupConversation+':'+g.id);setGroups(prev=>prev.filter(x=>x.id!==g.id));}catch{setError('Could not remove call link.');}
  };
  const bulkRemove=async()=>{
    const chosen=groups.filter(g=>groupSelection.includes(g.id)&&!g.left&&!g.removed);
    if(!chosen.length||!confirm('Remove '+chosen.length+' groups? Admin-owned groups will queue removal notices; other managed groups will be left.'))return;
    setBulkGroupBusy(true);
    try{for(const g of chosen)await removeGroup(g,true);setGroupSelection([]);setSelectingGroups(false);}
    finally{setBulkGroupBusy(false);}
  };
  useEffect(()=>{if(!error)return;const t=window.setTimeout(()=>setError(''),5000);return()=>clearTimeout(t);},[error]);
  const reset=(notify=true)=>{
    setMinimized(false);
    generation.current++;
    const screen=screenRef.current;screenRef.current=null;stopScreenCapture(screen);screenAbort.current?.abort();screenAbort.current=null;
    if(timeout.current!==undefined)window.clearTimeout(timeout.current);
    if(notify&&roomRef.current)send({type:'group:leave',roomId:groupRoom(roomRef.current)});
    roomRef.current=null;
    for(const {pc} of pcs.current.values()){pc.ontrack=null;pc.onconnectionstatechange=null;pc.close();}
    pcs.current.clear();pending.current.clear();
    localRef.current?.getTracks().forEach(t=>t.stop());localRef.current=null;
    if(!dead.current){setLocal(null);setPeers([]);setRoom(null);setStatus('idle');setCamera(false);setSharing(false);setSharePending(false);setScreenNotice('');setFacing('user');cameraBusyRef.current=false;setMic(true);setBusy(false);}
  };
  useEffect(()=>{
    dead.current=false;
    return()=>{dead.current=true;reset();};
  },[]);
  const updatePeer=(uid:string,patch:Partial<ConnectedPeer>)=>setPeers(prev=>prev.map(p=>p.uid===uid?{...p,...patch}:p));
  const signal=(uid:string,packet:GroupSignal)=>{const group=roomRef.current;if(group&&!send({type:'group:signal',roomId:groupRoom(group),targetUid:uid,signal:packet}))throw new Error('Connection to Paksap was lost.');};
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
        if(!roomRef.current||message.roomId!==groupRoom(roomRef.current))return;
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
              if(transceiver){transceiver.direction='sendrecv';state.video=transceiver.sender;const cameraTrack=screenRef.current?.getVideoTracks()[0]||localRef.current?.getVideoTracks()[0];if(cameraTrack)await state.video.replaceTrack(cameraTrack);}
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
      // Refresh short-lived relay credentials at every join, not only at sign-in.
      if(refreshIceServers)await refreshIceServers();
      if(dead.current||generation.current!==current){stream.getTracks().forEach(t=>t.stop());return;}
      localRef.current=stream;setLocal(stream);roomRef.current=group;setRoom(group);setStatus('joining');
      if(!send({type:'group:join',roomId:groupRoom(group),...(isManagedGroup(group)?{ticket:group.ticket}:{})}))throw new Error('Paksap is still connecting. Try again in a moment.');
      timeout.current=window.setTimeout(()=>{if(roomRef.current?.id===group.id){reset();setError('Group join timed out. Rejoin to try again.');}},12000);
      if(!isManagedGroup(group))void remember(group).catch(()=>setError('Group joined, but it could not be saved on this device.'));
    }catch(e){if(generation.current===current){reset();setError(e instanceof Error?e.message:'Allow microphone access to join the group.');}}
    finally{if(generation.current===current)setBusy(false);}
  };
  const create=async()=>{
    if(!name.trim()||busy)return;
    const group:ManagedGroup={id:'grp_'+crypto.randomUUID().replaceAll('-',''),name:name.trim().slice(0,64),description:'',adminUid:owner,members:[{uid:owner,name:ownerName.slice(0,64)}],revision:1,roomId:newGroupRoomId(owner),ticket:''};
    if(await publish(group)){setName('');openSettings(group);}
  };
  const joinInvite=()=>{const id=parseGroupInvite(invite);if(!id){setError('Enter a valid PAKSAP group invite link or code.');return;}const saved=groups.find(g=>g.id===id);if(saved?.removed||saved?.left){setError('You no longer belong to this group. Ask the admin for an invitation.');return;}void join(saved||{id,name:'Joined call link'});};
  const copy=async(group:Group)=>{
    const url=new URL(window.location.href);url.hash='group='+group.id;
    setShareFallback('');setShareNotice('');
    try{await copyChatText(url.toString());setCopied(true);setShareNotice('Invite copied. Paste it into any app.');}
    catch{setShareFallback(url.toString());setShareNotice('Copy the link below manually.');}
  };
  const rename=async(group:Group)=>{
    if(isManagedGroup(group)){openSettings(group);return;}
    const value=window.prompt('Rename this saved call link on your device',group.name)?.trim();
    if(!value)return;
    try{const updated={...group,name:value.slice(0,64)};await remember(updated);if(roomRef.current?.id===group.id){roomRef.current=updated;setRoom(updated);}}
    catch{setError('Could not rename group.');}
  };
  const share=async(group:Group)=>{
    const url=new URL(location.href);url.hash='group='+group.id;
    setShareFallback('');setShareNotice('');
    const result=await shareText({title:'Join PAKSAP group call',url:url.toString()});
    if(result==='copied'){setCopied(true);setShareNotice('Invite copied. Paste it into any app.');}
    else if(result==='shared')setShareNotice('Invite shared.');
    else if(result==='opened')setShareNotice('Choose an app to share the invite.');
    else if(result==='unavailable'){setShareFallback(url.toString());setShareNotice('Copy the link below manually.');}
  };
  const toggleCamera=async()=>{
    if(!localRef.current||!roomRef.current||busy||cameraBusyRef.current||screenRef.current||screenAbort.current)return;
    const current=generation.current;cameraBusyRef.current=true;setBusy(true);setError('');
    try{
      if(camera){for(const p of pcs.current.values())await p.video?.replaceTrack(null);for(const t of localRef.current.getVideoTracks()){localRef.current.removeTrack(t);t.stop();}setCamera(false);}
      else{
        const stream=await navigator.mediaDevices.getUserMedia({video:{width:{ideal:640},height:{ideal:360},frameRate:{ideal:20,max:24},facingMode:{ideal:facing}},audio:false});
        if(current!==generation.current||!localRef.current){stream.getTracks().forEach(t=>t.stop());return;}
        const track=stream.getVideoTracks()[0];localRef.current.addTrack(track);setFacing(cameraFacingOf(track)||facing);
        for(const p of pcs.current.values()){if(!p.video)continue;await p.video.replaceTrack(track);const params=p.video.getParameters();if(params.encodings?.length){params.encodings[0].maxBitrate=350000;await p.video.setParameters(params).catch(()=>{});}}
        setCamera(true);
      }
      if(localRef.current)setLocal(new MediaStream(localRef.current.getTracks()));
    }catch(e){setError(e instanceof Error?e.message:'Camera could not be enabled.');}
    finally{if(current===generation.current){cameraBusyRef.current=false;setBusy(false);}}
  };
  const switchCamera=async()=>{
    const stream=localRef.current,room=roomRef.current,epoch=generation.current;
    if(!stream||!room||!camera||cameraBusyRef.current||busy||screenRef.current||screenAbort.current||status!=='joined')return;
    const previous=cameraFacingOf(stream.getVideoTracks()[0])||facing;
    cameraBusyRef.current=true;setBusy(true);setError('');
    const current=()=>generation.current===epoch&&localRef.current===stream&&roomRef.current?.id===room.id;
    try{
      const result=await changeCamera({stream,senders:()=>[...pcs.current.values()].map(p=>p.video).filter((sender):sender is RTCRtpSender=>!!sender),currentFacing:previous,targetFacing:oppositeFacing(previous),quality:{width:{ideal:640},height:{ideal:360},frameRate:{ideal:20,max:24}},isCurrent:current});
      if(!current()||result.cancelled)return;
      setLocal(new MediaStream(stream.getTracks()));setFacing(result.facing);setCamera(Boolean(result.track));if(result.notice)setError(result.notice);
    }finally{if(current()){cameraBusyRef.current=false;setBusy(false);}}
  };
  const toggleScreenShare=async()=>{
    const room=roomRef.current,localStream=localRef.current,epoch=generation.current;
    if(!room||!localStream||status!=='joined'||cameraBusyRef.current||sharePending||busy)return;
    const current=()=>generation.current===epoch&&roomRef.current?.id===room.id&&localRef.current===localStream;
    const cameraTrack=()=>localStream.getVideoTracks().find(t=>t.readyState==='live')||null;
    const replace=async(track:MediaStreamTrack|null)=>{
      if(!current())throw new Error('The group call ended.');
      const results=await Promise.allSettled([...pcs.current.values()].map(p=>p.video).filter((v):v is RTCRtpSender=>!!v).map(sender=>sender.replaceTrack(track)));
      if(results.some(r=>r.status==='rejected'))throw new Error('Unable to send the screen to every participant.');
    };
    const stop=async()=>{
      if(!screenRef.current||!current())return;
      const stream=screenRef.current;screenRef.current=null;cameraBusyRef.current=true;
      stopScreenCapture(stream);
      try{await replace(cameraTrack());}catch{if(current())setScreenNotice('Sharing stopped. A participant may need to reconnect to restore video.');}
      finally{if(current()){screenAbort.current?.abort();screenAbort.current=null;setSharing(false);setLocal(new MediaStream(localStream.getTracks()));cameraBusyRef.current=false;setSharePending(false);}}
    };
    if(screenRef.current){await stop();return;}
    if(screenCaptureKind()==='unavailable'){setScreenNotice(screenCaptureHelp());return;}
    const abort=new AbortController();screenAbort.current=abort;cameraBusyRef.current=true;setSharePending(true);setScreenNotice('');
    let stream:MediaStream|null=null;
    try{
      stream=await requestScreenCapture(abort.signal);const track=stream.getVideoTracks()[0];
      if(!current()||abort.signal.aborted||!track||track.readyState!=='live'){stopScreenCapture(stream);return;}
      track.contentHint='detail';
      // Publish the active track locally before awaiting peers that may join.
      screenRef.current=stream;
      try{await replace(track);}catch(error){screenRef.current=null;await replace(cameraTrack()).catch(()=>{});throw error;}
      if(!current()){stopScreenCapture(stream);return;}
      setLocal(new MediaStream([track,...localStream.getAudioTracks()]));setSharing(true);
      track.onended=()=>void stop();if(track.readyState!=='live')await stop();
    }catch(error){stopScreenCapture(stream);if(current()&&!abort.signal.aborted&&!(error instanceof DOMException&&error.name==='AbortError'))setScreenNotice(error instanceof Error?error.message:'Screen sharing failed.');}
    finally{if(current()){cameraBusyRef.current=false;setSharePending(false);if(!screenRef.current){abort.abort();screenAbort.current=null;}}}
  };
  useEffect(()=>{onCallActiveChange?.(status!=='idle');return()=>onCallActiveChange?.(false);},[status,onCallActiveChange]);
  const nativeGroupId=status!=='idle'&&room&&local?'group_'+room.id:'';
  useEffect(()=>{if(!nativeGroupId)return;return()=>stopOngoingCall(nativeGroupId);},[nativeGroupId]);
  useEffect(()=>{
    if(!nativeGroupId)return;
    const keep=()=>{if(document.visibilityState==='visible')startOngoingCall(nativeGroupId,false,!!localRef.current?.getVideoTracks().length,!!localRef.current?.getAudioTracks().length);};
    keep();window.addEventListener('focus',keep);document.addEventListener('visibilitychange',keep);
    const end=()=>reset();const chat=()=>setMinimized(true);const back=()=>{setMinimized(true);backgroundNativeCall();};
    window.addEventListener('paksap:call-end',end);window.addEventListener('paksap:call-chat',chat);window.addEventListener('paksap:call-background',back);
    return()=>{window.removeEventListener('focus',keep);document.removeEventListener('visibilitychange',keep);window.removeEventListener('paksap:call-end',end);window.removeEventListener('paksap:call-chat',chat);window.removeEventListener('paksap:call-background',back);};
  },[nativeGroupId,camera]);
  return <div role="dialog" aria-modal={!minimized} aria-label="Group calls" data-group-call-active={status!=='idle'} className={minimized?"fixed right-2 top-24 z-50 w-52 max-w-[calc(100vw-16px)] shadow-xl":status==='joined'?"fixed inset-0 z-[80] bg-[#080e18] flex items-stretch justify-center":"fixed inset-0 z-[80] bg-black/70 flex items-stretch sm:items-center justify-center sm:p-5"}>
    <div className={`bg-[#101F25] border border-[#36515A] w-full flex flex-col min-h-0 max-h-full text-[#E9EDEF] shadow-2xl ${!minimized&&status==='joined'?'h-full':'max-w-3xl sm:rounded-2xl'}`}>
      <header className="px-4 py-4 border-b border-[#36515A] flex items-center gap-3">
        <Users className="text-[#38D8A5] shrink-0"/><div className="flex-1 min-w-0"><h2 className="font-semibold truncate">{room?.name||'Group calls'}</h2><p className="text-xs text-[#AEBAC1]">{status==='joined'?`${peers.length+1} / ${GROUP_CALL_MAX_PARTICIPANTS} participants`: 'Local groups · voice and video'}</p></div>
        <button type="button" aria-label={minimized?'Expand group call':status!=='idle'?'Minimize group call':'Close group calls'} onClick={()=>status==='idle'?onClose():setMinimized(v=>!v)} className="p-2 rounded-lg hover:bg-[#253C43]">{minimized?<Video/>:<X/>}</button>
      </header>
      <div className={minimized?"max-h-28 overflow-auto p-2 space-y-2":"flex-1 min-h-0 overflow-auto p-4 space-y-4"}>
        {shareNotice&&<div role="status" className="rounded-lg bg-[#253C43] p-3 text-sm break-words">{shareNotice}{shareFallback&&<input aria-label="Group invite link" readOnly value={shareFallback} onFocus={e=>e.target.select()} className="mt-2 w-full min-w-0 rounded-md bg-[#202C33] p-2 text-sm"/>}</div>}
        {error&&<div role="alert" className="rounded-lg border border-red-400/40 bg-[#3A2024] px-3 py-2 text-sm text-red-200 flex items-center gap-2"><span className="flex-1">{error}</span><button type="button" aria-label="Dismiss group alert" onClick={()=>setError('')}><X size={18}/></button></div>}
        {room?<><div className="flex items-center gap-2 flex-wrap">{isManagedGroup(room)?<span className="text-sm text-[#AEBAC1]">{room.members.length} group members · {room.adminUid===owner?'You are the admin':'Member'}</span>:<><button className="rounded-lg bg-[#253C43] px-3 py-2 text-sm inline-flex gap-2 items-center" onClick={()=>void copy(room)}><Copy size={16}/>{copied?'Invite copied':'Copy invite link'}</button><button className="rounded-lg bg-[#253C43] px-3 py-2 text-sm inline-flex gap-2 items-center" onClick={()=>void share(room)}><Share2 size={16}/> Share</button><button className="rounded-lg bg-[#253C43] px-3 py-2 text-sm inline-flex gap-2 items-center" onClick={()=>void rename(room)}><Pencil size={16}/> Rename</button></>}</div>
        {status==='joining'?<p className="text-sm text-[#AEBAC1]">Joining group…</p>:<div className="grid grid-cols-1 min-[440px]:grid-cols-2 md:grid-cols-3 gap-3"><MediaTile stream={local} name="You" status={mic?'Mic on':'Muted'} local/>{peers.map(p=><MediaTile key={p.uid} stream={p.stream} name={p.name} status={p.status}/>)}</div>}
        {status==='joined'&&!peers.length&&<p className="text-sm text-[#AEBAC1]">Other members can join when their app is open and they are signed in.</p>}</>:<>
          {syncNotice&&<p role="status" className="rounded-lg bg-[#253C43] p-3 text-sm break-words">{syncNotice}</p>}
          {activeSettings&&isManagedGroup(activeSettings)&&!activeSettings.removed&&!activeSettings.left&&<section aria-label="Group settings" className="rounded-xl bg-[#1D3038] border border-[#38525B] p-3 sm:p-4 space-y-3 min-w-0">
            <div className="flex items-center justify-between gap-2"><h3 className="font-semibold truncate">Group settings</h3><button type="button" aria-label="Close group settings" onClick={()=>setSettingsId('')} className="p-2"><X size={19}/></button></div>
            <p className="text-xs text-[#AEBAC1]">Created by {activeSettings.members.find(m=>m.uid===activeSettings.adminUid)?.name||'Admin'} · {activeSettings.members.length} members</p>
            {activeSettings.adminUid===owner?<><label className="block text-xs">Group name<input aria-label="Group name" maxLength={64} value={editName} onChange={e=>setEditName(e.target.value)} className="w-full mt-1 bg-[#101F25] border border-[#38525B] p-2.5 rounded-lg text-base"/></label><label className="block text-xs">Description<textarea aria-label="Group description" value={editDescription} maxLength={256} rows={2} onChange={e=>setEditDescription(e.target.value)} className="w-full mt-1 bg-[#101F25] border border-[#38525B] p-2.5 rounded-lg text-base resize-y"/></label><button disabled={busy||!editName.trim()} onClick={()=>void updateGroup(activeSettings,{name:editName.trim(),description:editDescription.trim()})} className="px-3 py-2 rounded-lg bg-[#38D8A5] text-[#0A1B19] font-semibold text-sm">Save group settings</button></>:<><p className="font-semibold break-words">{activeSettings.name}</p>{activeSettings.description&&<p className="text-sm break-words">{activeSettings.description}</p>}</>}
            <h4 className="font-medium text-sm">Members</h4><ul className="space-y-1">{activeSettings.members.map(m=><li key={m.uid} className="flex flex-wrap gap-2 items-center border-b border-[#38525B] py-2"><span className="flex-1 min-w-0 text-sm break-words">{m.name}{m.uid===owner?' (you)':''}</span>{m.uid===activeSettings.adminUid?<span className="text-xs text-[#9AF0CF]">Admin</span>:activeSettings.adminUid===owner?<button disabled={busy} type="button" className="text-xs text-red-200 px-2 py-2" onClick={()=>void updateGroup(activeSettings,{members:activeSettings.members.filter(x=>x.uid!==m.uid),leaveRequests:activeSettings.leaveRequests?.filter(x=>x!==m.uid)},[m.uid])}>{activeSettings.leaveRequests?.includes(m.uid)?'Approve leave':'Remove'}</button>:<span className="text-xs text-[#AEBAC1]">Member</span>}</li>)}</ul>
            {activeSettings.adminUid===owner?<><div className="flex flex-wrap items-center gap-2"><select aria-label="Contact to add" value={addUid} onChange={e=>setAddUid(e.target.value)} className="min-w-0 flex-1 bg-[#101F25] p-2.5 rounded-lg border border-[#38525B] text-base"><option value="">Choose a contact</option>{contacts.filter(c=>!activeSettings.members.some(m=>m.uid===c.uid)).map(c=><option key={c.uid} value={c.uid}>{c.name}</option>)}</select><button disabled={busy||!addUid||activeSettings.members.length>=MAX_GROUP_MEMBERS} onClick={()=>{const member=contacts.find(c=>c.uid===addUid);if(member){void updateGroup(activeSettings,{members:[...activeSettings.members,member]});setAddUid('');}}} className="px-3 py-2.5 bg-[#253C43] text-sm rounded-lg">Add member</button></div><div className="flex flex-wrap gap-2"><button disabled={busy} onClick={()=>void publish(activeSettings)} className="px-3 py-2 rounded-lg bg-[#253C43] text-sm">Sync members</button><button disabled={busy} onClick={()=>void deleteManaged(activeSettings)} className="px-3 py-2 rounded-lg text-red-200 text-sm">Delete group</button></div></>:<button disabled={busy} onClick={()=>void leaveGroup(activeSettings)} className="px-3 py-2 rounded-lg bg-[#253C43] text-red-200 text-sm">Leave group</button>}
          </section>}
          <div className="rounded-xl bg-[#1D3038] p-4 space-y-3"><label className="text-sm font-medium block" htmlFor="new-group-name">Create a group</label><input id="new-group-name" value={name} maxLength={64} onChange={e=>setName(e.target.value)} placeholder="Group name" className="w-full bg-[#101F25] rounded-lg border border-[#38525B] p-3 text-base outline-none focus:border-[#38D8A5]"/><button disabled={!name.trim()||busy} onClick={()=>void create()} className="w-full flex items-center justify-center gap-2 bg-[#38D8A5] text-[#0A1B19] rounded-lg py-3 font-semibold disabled:opacity-40"><Plus size={19}/> Create group</button></div>
          <div className="rounded-xl bg-[#1D3038] p-4 space-y-3"><label className="text-sm font-medium block" htmlFor="group-invite">Join a group call</label><input id="group-invite" value={invite} onChange={e=>setInvite(e.target.value)} placeholder="Paste invite link or group code" className="w-full bg-[#101F25] rounded-lg border border-[#38525B] p-3 text-base outline-none focus:border-[#38D8A5]"/><button disabled={!invite.trim()||busy} onClick={joinInvite} className="w-full bg-[#253C43] border border-[#38525B] rounded-lg py-3 font-semibold disabled:opacity-40">Join call</button></div>
          {groups.some(g=>!g.removed&&!g.left)&&<section><div className="flex gap-2 items-center flex-wrap mb-2"><h3 className="text-sm font-medium flex-1">Saved groups</h3>{selectingGroups?<><span className="text-xs">{groupSelection.length} selected</span><button type="button" className="p-2 text-xs" onClick={()=>setGroupSelection(groups.filter(g=>!g.removed&&!g.left).every(g=>groupSelection.includes(g.id))?[]:groups.filter(g=>!g.removed&&!g.left).map(g=>g.id))}>Select all</button><button type="button" disabled={bulkGroupBusy||busy||!groupSelection.length} onClick={()=>void bulkRemove()} className="p-2 text-red-200" aria-label="Delete selected groups"><Trash2 size={18}/></button><button type="button" onClick={()=>{setGroupSelection([]);setSelectingGroups(false);}} className="p-2" aria-label="Cancel group selection"><X size={18}/></button></>:<button type="button" onClick={()=>setSelectingGroups(true)} className="px-3 py-2 rounded-lg bg-[#253C43] text-xs">Select groups</button>}</div>{groups.filter(g=>!g.removed&&!g.left).map(g=><div key={g.id} className="flex flex-wrap items-center gap-2 border-b border-[#38525B] py-2">{selectingGroups&&<button type="button" aria-label={'Select '+g.name} aria-pressed={groupSelection.includes(g.id)} onClick={()=>setGroupSelection(prev=>prev.includes(g.id)?prev.filter(id=>id!==g.id):[...prev,g.id])} className="w-8 h-8 shrink-0 border border-[#38525B] rounded-lg grid place-items-center">{groupSelection.includes(g.id)&&<Check size={18}/>}</button>}<div className="flex-1 min-w-0"><p className="truncate text-sm">{g.name}</p><p className="text-xs text-[#AEBAC1]">{isManagedGroup(g)?(g.adminUid===owner?'Admin':'Member')+' · '+g.members.length+' members':'Call link'}</p></div>{isManagedGroup(g)?<><button aria-label={'Settings for '+g.name} onClick={()=>openSettings(g)} className="px-2 py-2 text-sm">Settings</button><button type="button" disabled={busy||bulkGroupBusy} onClick={()=>void removeGroup(g)} aria-label={'Remove group '+g.name} className="p-2 text-red-200"><Trash2 size={17}/></button></>:<><button aria-label={'Copy invite for '+g.name} onClick={()=>void copy(g)} className="p-2"><Copy size={18}/></button><button aria-label={'Share invite for '+g.name} onClick={()=>void share(g)} className="p-2"><Share2 size={18}/></button><button aria-label={'Rename '+g.name} onClick={()=>void rename(g)} className="p-2"><Pencil size={16}/></button><button aria-label={'Remove '+g.name} className="p-2" onClick={()=>void deleteLocalMessage(groupConversation+':'+g.id).then(()=>setGroups(prev=>prev.filter(x=>x.id!==g.id))).catch(()=>setError('Could not remove call link.'))}><X size={17}/></button></>}<button disabled={busy} onClick={()=>void join(g)} className="rounded-lg bg-[#253C43] px-3 py-2 text-sm">Call</button></div>)}</section>}
          {groups.filter(g=>isManagedGroup(g)&&g.adminUid===owner&&g.removed&&g.removedNotices?.length).map(g=><div key={g.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-[#253C43] p-3"><p className="flex-1 min-w-0 text-sm break-words">{g.name}: {g.removedNotices?.length} pending removal notices</p><button disabled={busy} onClick={()=>{if(isManagedGroup(g))void publish(g);}} className="p-2 text-sm">Retry notices</button></div>)}
          <p className="text-xs leading-relaxed text-[#AEBAC1]">Direct group calls support up to {GROUP_CALL_MAX_PARTICIPANTS} simultaneous participants. Calls use device-to-device encrypted media, with a relay when configured. Managed group data and pending updates are encrypted on member devices. Delivery requires both devices to be connected. Large live calls need conferencing infrastructure.</p>
        </>}
      </div>
      {room&&<>{screenNotice&&<p role="status" className="px-4 py-2 text-sm text-[var(--ps-muted)]">{screenNotice} {screenCaptureKind()==='unavailable'&&<a href="/downloads.html" className="underline text-[var(--ps-accent)]">Installation options</a>}</p>}<footer className={minimized?"flex flex-wrap justify-center gap-1 border-t border-[#36515A] p-2":"flex flex-wrap items-center justify-center gap-2 sm:gap-3 border-t border-[#36515A] p-4"}><button type="button" onClick={()=>{const next=!mic;localRef.current?.getAudioTracks().forEach(t=>t.enabled=next);setMic(next);}} aria-label={mic?'Mute microphone':'Unmute microphone'} className="rounded-full p-3 bg-[#253C43]">{mic?<Mic/>:<MicOff/>}</button><button type="button" disabled={busy||sharing||sharePending||status!=='joined'} onClick={()=>void toggleCamera()} aria-label={camera?'Turn camera off':'Turn camera on'} className="rounded-full p-3 bg-[#253C43] disabled:opacity-50">{camera?<Video/>:<VideoOff/>}</button><button type="button" disabled={busy||sharing||sharePending||!camera||status!=='joined'} onClick={()=>void switchCamera()} aria-label={facing==='user'?'Switch to back camera':'Switch to front camera'} className="rounded-full px-3 py-3 flex items-center gap-1.5 bg-[var(--ps-control)] text-[var(--ps-accent)] disabled:opacity-40"><SwitchCamera size={21}/><span className="text-xs font-semibold">{facing==='user'?'Back':'Front'}</span></button><button type="button" disabled={busy||sharePending||status!=='joined'} onClick={()=>void toggleScreenShare()} aria-label={sharing?'Stop group screen sharing':'Share screen with group'} className="rounded-full px-3 py-3 flex items-center gap-1.5 bg-[var(--ps-control)] text-[var(--ps-accent)] disabled:opacity-40"><MonitorUp size={21}/><span className="text-xs font-semibold">{sharing?'Stop share':sharePending?'Requesting…':'Share screen'}</span></button><button type="button" onClick={()=>reset()} className="rounded-full px-5 py-3 bg-red-600 font-semibold flex gap-2 items-center"><PhoneOff size={20}/> Leave</button></footer></>}
    </div>
  </div>;
}
