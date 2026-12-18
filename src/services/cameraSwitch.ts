/** Local front/back camera selection. No audio is acquired or changed. */
export type CameraFacing='user'|'environment';
export const oppositeFacing=(facing:CameraFacing):CameraFacing=>facing==='user'?'environment':'user';
type MediaDevicesLike=Pick<MediaDevices,'getUserMedia'|'enumerateDevices'|'getSupportedConstraints'>;
type TrackSender=Pick<RTCRtpSender,'track'|'replaceTrack'>;
const stop=(stream:MediaStream)=>stream.getTracks().forEach(t=>t.stop());
const labelFacing=(label:string):CameraFacing|undefined=>/\b(back|rear|environment|world)\b/i.test(label)?'environment':/\b(front|user|facetime|selfie)\b/i.test(label)?'user':undefined;
export function cameraFacingOf(track?:MediaStreamTrack|null):CameraFacing|undefined{
  if(!track)return undefined;
  const facing=track.getSettings().facingMode;
  return facing==='user'||facing==='environment'?facing:labelFacing(track.label);
}
const hardwareBusy=(error:unknown)=>['NotReadableError','AbortError','TrackStartError','SourceUnavailableError'].includes((error as {name?:string})?.name||'');
const denied=(error:unknown)=>['NotAllowedError','PermissionDeniedError','SecurityError'].includes((error as {name?:string})?.name||'');
const nameOf=(facing:CameraFacing)=>facing==='environment'?'back':'front';

async function capture(devices:MediaDevicesLike,target:CameraFacing,quality:MediaTrackConstraints,
  avoidId?:string,deviceId?:string):Promise<MediaStreamTrack>{
  // Ask only for a camera. Exact facing avoids silently choosing the selfie lens.
  const constraints={...quality};delete constraints.deviceId;delete constraints.facingMode;
  let last:unknown;
  const tryCapture=async(selection:MediaTrackConstraints,identified=false)=>{
    const captured=await devices.getUserMedia({audio:false,video:{...constraints,...selection}});
    const track=captured.getVideoTracks()[0];
    const actual=cameraFacingOf(track),id=track?.getSettings().deviceId;
    if(!track||track.readyState!=='live'||(actual&&actual!==target)||(!identified&&!actual&&!devices.getSupportedConstraints().facingMode)||(avoidId&&id===avoidId&&actual!==target)){
      stop(captured);throw new Error('The requested camera did not open.');
    }
    captured.getTracks().filter(t=>t!==track).forEach(t=>t.stop());
    return track;
  };
  if(deviceId){
    try{return await tryCapture({deviceId:{exact:deviceId}},true);}catch(e){if(hardwareBusy(e)||denied(e))throw e;last=e;}
  }
  try{return await tryCapture({facingMode:{exact:target}});}catch(e){if(hardwareBusy(e)||denied(e))throw e;last=e;}
  // Some WebViews expose a labelled camera device but lack facingMode support.
  const cameras=await devices.enumerateDevices().catch(()=>[]);
  const match=cameras.find(d=>d.kind==='videoinput'&&d.deviceId!==avoidId&&labelFacing(d.label)===target);
  if(match)return tryCapture({deviceId:{exact:match.deviceId}},true);
  throw new Error('No '+nameOf(target)+' camera is available on this device or browser.',{cause:last});
}

export type CameraSwitchResult={track:MediaStreamTrack|null;facing:CameraFacing;changed:boolean;notice?:string;cancelled?:boolean};
/** Replace only the existing video senders, including every peer in a group.
 * Mobile platforms may require releasing the current camera before acquiring
 * another. Retry in that case, and recover the original camera on failure.
 */
export async function changeCamera(options:{
  stream:MediaStream;senders:()=>TrackSender[];currentFacing:CameraFacing;targetFacing:CameraFacing;
  isCurrent:()=>boolean;quality:MediaTrackConstraints;devices?:MediaDevicesLike;
}):Promise<CameraSwitchResult>{
  const {stream,senders,currentFacing,targetFacing,isCurrent,quality}=options;
  const devices=options.devices??navigator.mediaDevices;
  const old=stream.getVideoTracks().find(t=>t.readyState==='live')||null;
  const oldId=old?.getSettings().deviceId;
  let next:MediaStreamTrack|null=null;
  const cancelled=()=>({track:null,facing:currentFacing,changed:false,cancelled:true} as const);
  const replace=async(track:MediaStreamTrack|null)=>{
    // One snapshot plus a second pass covers group peers attached while
    // replaceTrack is pending without renegotiating existing encrypted calls.
    const seen=new Set<TrackSender>();
    for(let round=0;round<2;round++)for(const sender of senders()){
      if(seen.has(sender))continue;
      if(!isCurrent())throw new Error('Call ended.');
      seen.add(sender);
      if(sender.track!==track)await sender.replaceTrack(track);
    }
  };
  const install=async(track:MediaStreamTrack)=>{
    track.enabled=old?.enabled??true;
    await replace(track);
    if(!isCurrent())throw new Error('Call ended.');
    for(const previous of stream.getVideoTracks())if(previous!==track){stream.removeTrack(previous);previous.stop();}
    if(!stream.getVideoTracks().includes(track))stream.addTrack(track);
  };
  if(!isCurrent())return cancelled();
  try{
    try{
      next=await capture(devices,targetFacing,quality,targetFacing!==currentFacing?oldId:undefined);
    }catch(error){
      if(!old||!hardwareBusy(error)||!isCurrent())throw error;
      // A physical phone often cannot open the two camera devices at once.
      old.stop();
      next=await capture(devices,targetFacing,quality,oldId);
    }
    if(!isCurrent()){next.stop();return cancelled();}
    await install(next);
    return {track:next,facing:targetFacing,changed:true};
  }catch(error){
    (next as MediaStreamTrack|null)?.stop();
    if(!isCurrent())return cancelled();
    const reason=denied(error)?'Camera access was denied. Allow camera permission and try again.':error instanceof Error?error.message:'Could not switch cameras.';
    let recovered:MediaStreamTrack|null=old?.readyState==='live'?old:null;
    try{
      if(!recovered&&old){recovered=await capture(devices,currentFacing,quality,undefined,oldId);}
      if(!isCurrent()){if(recovered!==old)recovered?.stop();return cancelled();}
      if(recovered){await install(recovered);return {track:recovered,facing:currentFacing,changed:false,notice:reason};}
    }catch{
      if(recovered!==old)recovered?.stop();
      if(!isCurrent())return cancelled();
    }
    // Audio continues even if the previous camera cannot be recovered.
    try{await replace(null);}catch{/* A disconnected peer cannot be updated. */}
    if(!isCurrent())return cancelled();
    for(const track of stream.getVideoTracks()){stream.removeTrack(track);track.stop();}
    return {track:null,facing:currentFacing,changed:false,notice:reason+' Your camera is off. Audio remains connected.'};
  }
}
