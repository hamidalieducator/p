import test from 'node:test';
import assert from 'node:assert/strict';
import {cameraFacingOf,changeCamera,type CameraFacing} from '../src/services/cameraSwitch.ts';

class Track {
  readyState:'live'|'ended'='live';enabled=true;stops=0;
  constructor(readonly id:string,readonly kind:'video'|'audio'='video',readonly facing?:CameraFacing,readonly label=''){}
  getSettings(){return {deviceId:this.id,facingMode:this.facing};}
  stop(){this.readyState='ended';this.stops++;}
}
class Stream{
  constructor(public tracks:Track[]){}
  getTracks(){return this.tracks.slice();}
  getVideoTracks(){return this.tracks.filter(t=>t.kind==='video');}
  getAudioTracks(){return this.tracks.filter(t=>t.kind==='audio');}
  addTrack(t:Track){this.tracks.push(t);}
  removeTrack(t:Track){this.tracks=this.tracks.filter(x=>x!==t);}
}
function fixture(capture:(constraints:MediaStreamConstraints)=>Promise<Stream>,extra?:{constraints?:boolean;devices?:MediaDeviceInfo[]}){
  const front=new Track('front','video','user','Front Camera'),audio=new Track('mic','audio');
  const stream=new Stream([front,audio]),calls:MediaStreamConstraints[]=[];
  const sender={track:front as Track|null,async replaceTrack(t:Track|null){this.track=t;}};
  const sender2={track:front as Track|null,async replaceTrack(t:Track|null){this.track=t;}};
  let live=true;
  const devices={
    getUserMedia:async(c:MediaStreamConstraints)=>{calls.push(c);return capture(c);},
    getSupportedConstraints:()=>({facingMode:extra?.constraints??true}),
    enumerateDevices:async()=>extra?.devices||[],
  };
  const run=(target:CameraFacing='environment',current:CameraFacing='user')=>changeCamera({
    stream:stream as unknown as MediaStream,
    senders:()=>[sender,sender2] as unknown as RTCRtpSender[],
    currentFacing:current,targetFacing:target,quality:{width:{ideal:1280}},
    isCurrent:()=>live,devices:devices as unknown as MediaDevices,
  });
  return {front,audio,stream,sender,sender2,calls,run,end:()=>{live=false;}};
}
const error=(name:string)=>new DOMException('fixture camera error',name);
test('switch to rear then front changes both negotiated video senders without touching audio',async()=>{
  const rear=new Track('back','video','environment','Rear camera'),newFront=new Track('front-new','video','user','Front camera');
  const f=fixture(async c=>new Stream([(c.video as MediaTrackConstraints).facingMode&&JSON.stringify((c.video as MediaTrackConstraints).facingMode).includes('environment')?rear:newFront]));
  const r=await f.run();
  assert.equal(r.facing,'environment');assert(r.changed);assert.equal(f.sender.track,rear);assert.equal(f.sender2.track,rear);
  assert.equal(f.front.readyState,'ended');assert.equal(f.audio.readyState,'live');assert.deepEqual(f.stream.getAudioTracks(),[f.audio]);
  assert.equal(f.calls[0].audio,false);assert.deepEqual((f.calls[0].video as MediaTrackConstraints).facingMode,{exact:'environment'});
  const back=await f.run('user','environment');assert.equal(back.facing,'user');assert.equal(f.sender.track,newFront);assert.equal(rear.readyState,'ended');
});
test('single-camera hardware releases old camera only on a hardware-busy error then retries',async()=>{
  const rear=new Track('back','video','environment');
  let attempts=0;
  const f=fixture(async()=>{if(++attempts===1)throw error('NotReadableError');return new Stream([rear]);});
  const r=await f.run();assert(r.changed);assert.equal(attempts,2);assert.equal(f.front.readyState,'ended');assert.equal(f.sender.track,rear);assert.equal(f.audio.readyState,'live');
});
test('a device with no rear camera keeps original video and gives an honest message',async()=>{
  const f=fixture(async()=>{throw error('OverconstrainedError');});
  const r=await f.run();assert(!r.changed);assert.match(r.notice||'',/No back camera/);assert.equal(f.front.readyState,'live');assert.equal(f.sender.track,f.front);assert.equal(f.audio.readyState,'live');
});
test('a camera that ignores facing constraints does not falsely report successful rear capture',async()=>{
  const wrong=new Track('front','video','user');
  const f=fixture(async()=>new Stream([wrong]));
  const r=await f.run();assert(!r.changed);assert.equal(wrong.readyState,'ended');assert.equal(f.sender.track,f.front);
});
test('on rear-camera acquisition failure after freeing the old camera, restore the original front camera',async()=>{
  const replacement=new Track('front','video','user');
  let attempts=0;
  const f=fixture(async()=>{if(++attempts===1)throw error('NotReadableError');if(attempts===2)throw error('NotAllowedError');return new Stream([replacement]);});
  const r=await f.run();assert(!r.changed);assert.equal(r.facing,'user');assert.equal(f.sender.track,replacement);assert.equal(f.sender2.track,replacement);assert.equal(f.audio.readyState,'live');assert.match(r.notice||'',/denied/);
});
test('when original camera cannot be restored, stop outgoing video but keep the microphone',async()=>{
  let attempts=0;
  const f=fixture(async()=>{if(++attempts===1)throw error('NotReadableError');throw error('NotAllowedError');});
  const r=await f.run();assert.equal(r.track,null);assert.equal(f.sender.track,null);assert.equal(f.stream.getVideoTracks().length,0);assert.equal(f.audio.readyState,'live');assert.match(r.notice||'',/Audio remains connected/);
});
test('a call ending while a camera opens releases the newly acquired camera',async()=>{
  let release:(s:Stream)=>void=()=>{};
  const f=fixture(()=>new Promise(resolve=>{release=resolve;}));
  const promise=f.run();f.end();const rear=new Track('back','video','environment');release(new Stream([rear]));const r=await promise;
  assert.equal(r.cancelled,true);assert.equal(rear.readyState,'ended');assert.equal(f.sender.track,f.front);
});
test('camera facing can be resolved from labelled devices on browsers without facingMode',async()=>{
  const rear=new Track('rear-id','video',undefined,'Rear camera');
  const f=fixture(async c=>{if((c.video as MediaTrackConstraints).deviceId)return new Stream([rear]);throw error('OverconstrainedError');},{constraints:false,devices:[{deviceId:'rear-id',kind:'videoinput',label:'Rear camera'} as MediaDeviceInfo]});
  const r=await f.run();assert(r.changed);assert.equal(cameraFacingOf(rear as unknown as MediaStreamTrack),'environment');assert.equal(f.sender.track,rear);
});
test('partial sender replacement failure rolls back all peers and stops the candidate camera',async()=>{
  const rear=new Track('back','video','environment');
  const f=fixture(async()=>new Stream([rear]));
  const replace=f.sender2.replaceTrack;
  f.sender2.replaceTrack=async function(track){if(track===rear)throw new Error('replace failed');await replace.call(this,track);};
  const r=await f.run();assert(!r.changed);assert.equal(rear.readyState,'ended');assert.equal(f.sender.track,f.front);assert.equal(f.sender2.track,f.front);
});
