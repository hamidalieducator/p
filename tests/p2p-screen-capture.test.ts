import test from 'node:test';
import assert from 'node:assert/strict';
import {requestScreenCapture,screenCaptureKind,screenCaptureHelp,stopScreenCapture} from '../src/services/screenCapture';

function captureFixture(withAudio=false,live=true){
  const video={readyState:live?'live':'ended',onended:null,stop(){this.readyState='ended'}};
  const audio={readyState:'live',onended:null,stop(){this.readyState='ended'}};
  const tracks=withAudio?[video,audio]:[video];
  const stream={getTracks:()=>tracks.slice(),getVideoTracks:()=>[video],getAudioTracks:()=>tracks.includes(audio)?[audio]:[],removeTrack:(track:typeof audio)=>tracks.splice(tracks.indexOf(track),1)} as unknown as MediaStream;
  return {video,audio,stream};
}
test('standard and legacy screen pickers are detected, including without mediaDevices',async()=>{
  for(const legacy of [false,true]){
    const {stream,video,audio}=captureFixture(true);
    let asked:unknown;
    const picker=async(options:unknown)=>{asked=options;return stream};
    const navigator=(legacy?{getDisplayMedia:picker}:{mediaDevices:{getDisplayMedia:picker}}) as unknown as Navigator;
    assert.equal(screenCaptureKind({navigator}),'browser');
    assert.equal(await requestScreenCapture(undefined,{navigator}),stream);
    assert.deepEqual(asked,{video:true,audio:false});
    assert.equal(audio.readyState,'ended');
    assert.equal(video.readyState,'live');
    stopScreenCapture(stream);
    assert.equal(video.readyState,'ended');
  }
});
test('native Android capture is preferred only when the bridge and canvas both exist',()=>{
  const bridge={start:()=>true,status:()=>'active',frame:()=>'',stop:()=>{}};
  assert.equal(screenCaptureKind({bridge,canvasCapture:true}),'android');
  assert.equal(screenCaptureKind({bridge,canvasCapture:false}),'unavailable');
  assert.match(screenCaptureHelp('Android'),/Install or update/);
  assert.match(screenCaptureHelp('iPhone'),/receive shared screens/);
  assert.match(screenCaptureHelp('Firefox'),/updated desktop browser/);
});
test('screen permission denial is respected with no secondary capture attempt',async()=>{
  const denied=new DOMException('User denied screen capture','NotAllowedError');
  let retries=0;
  const navigator={mediaDevices:{getDisplayMedia:async()=>{throw denied}},getDisplayMedia:async()=>{retries++;return captureFixture().stream}} as unknown as Navigator;
  await assert.rejects(requestScreenCapture(undefined,{navigator}),{name:'NotAllowedError'});
  assert.equal(retries,0);
});
test('a capture granted after a call ends is immediately stopped',async()=>{
  const {stream,video}=captureFixture();
  const abort=new AbortController();
  const navigator={mediaDevices:{getDisplayMedia:async()=>{abort.abort();return stream}}} as unknown as Navigator;
  await assert.rejects(requestScreenCapture(abort.signal,{navigator}),{name:'AbortError'});
  assert.equal(video.readyState,'ended');
});
test('capture rejects a surface with no live video',async()=>{
  const {stream}=captureFixture(false,false);
  const navigator={mediaDevices:{getDisplayMedia:async()=>stream}} as unknown as Navigator;
  await assert.rejects(requestScreenCapture(undefined,{navigator}),/selected screen is not available/);
});
