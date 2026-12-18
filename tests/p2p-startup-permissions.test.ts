import test from 'node:test';
import assert from 'node:assert/strict';
import {readStartupPermissions,needsStartupPermissions,requestMediaPermission,requestStoragePersistence,storagePermissionStatus} from '../src/services/devicePermissions';

test('launch checks permissions without activating media or requesting persistence',async()=>{
  const win=Object.getOwnPropertyDescriptor(globalThis,'window');
  const nav=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  const setHost=(windowValue:object,navigatorValue:object)=>{
    Object.defineProperty(globalThis,'window',{value:windowValue,configurable:true});
    Object.defineProperty(globalThis,'navigator',{value:navigatorValue,configurable:true});
  };
  const requests:MediaStreamConstraints[]=[];
  let stopped=0,storageRequests=0,persistent=false;
  const statuses:Record<string,string>={camera:'prompt',microphone:'denied'};
  const browser={
    permissions:{query:async({name}:{name:string})=>({state:statuses[name]})},
    mediaDevices:{getUserMedia:async(constraints:MediaStreamConstraints)=>{
      requests.push(constraints);
      if(constraints.audio)statuses.microphone='granted';
      if(constraints.video)statuses.camera='granted';
      return {getTracks:()=>[{stop:()=>{stopped++;}}]};
    }},
    storage:{persisted:async()=>persistent,persist:async()=>{storageRequests++;persistent=true;return true;}},
  };
  try{
    setHost({},browser);
    const initial=await readStartupPermissions();
    assert.deepEqual(initial,{camera:'Ask when needed',microphone:'Not granted',storage:'Ask when needed',notifications:'Unavailable'});
    assert.equal(needsStartupPermissions(initial),true);
    assert.equal(requests.length,0);assert.equal(storageRequests,0);

    assert.equal((await requestMediaPermission('camera')).ok,true);
    assert.deepEqual(requests,[{audio:false,video:true}]);assert.equal(stopped,1);
    assert.equal((await readStartupPermissions()).camera,'Granted');
    assert.equal((await requestMediaPermission('microphone')).ok,true);
    assert.deepEqual(requests[1],{audio:true,video:false});assert.equal(stopped,2);
    await requestStoragePersistence();
    assert.equal(storageRequests,1);
    const granted=await readStartupPermissions();
    assert.deepEqual(granted,{camera:'Granted',microphone:'Granted',storage:'Granted',notifications:'Unavailable'});
    assert.equal(needsStartupPermissions(granted),false);

    // Android private storage is managed by its sandbox; no all-files
    // permission or browser persistence prompt is needed.
    setHost({PaksapPermissions:{status:()=> 'granted',openSettings:()=>{}}},browser);
    assert.equal(await storagePermissionStatus(),'Managed by device');
    assert.equal(needsStartupPermissions(await readStartupPermissions()),false);
    assert.equal(storageRequests,1);

    setHost({},{}); // no camera, mic or persisted-storage APIs
    assert.deepEqual(await readStartupPermissions(),{camera:'Unavailable',microphone:'Unavailable',storage:'Managed by device',notifications:'Unavailable'});
    assert.equal(needsStartupPermissions(await readStartupPermissions()),false);
  }finally{
    if(win)Object.defineProperty(globalThis,'window',win);else Reflect.deleteProperty(globalThis,'window');
    if(nav)Object.defineProperty(globalThis,'navigator',nav);else Reflect.deleteProperty(globalThis,'navigator');
  }
});
