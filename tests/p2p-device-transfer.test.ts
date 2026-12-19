import test from 'node:test';
import assert from 'node:assert/strict';
import {DeviceTransferRooms} from '../src/server/deviceTransferRooms';
import {youtubeVideoId,youtubeSeconds} from '../src/services/youtubeReels';
import type {WebSocket} from 'ws';
test('device transfer rendezvous admits one pair, forwards only bounded signaling, and forgets rooms',()=>{
  const seen=new Map<WebSocket,any[]>(),receiver={} as WebSocket,sender={} as WebSocket,outsider={} as WebSocket;
  let now=0;const r=new DeviceTransferRooms((ws,payload)=>{const l=seen.get(ws)||[];l.push(payload);seen.set(ws,l);},()=>now);
  const code='a'.repeat(32),join=(role:string)=>({type:'transfer:join',code,role});
  r.handle(sender,join('sender'));assert.equal(seen.get(sender)?.at(-1).type,'transfer:error');
  r.handle(receiver,join('receiver'));r.handle(sender,join('sender'));assert.equal(seen.get(receiver)?.at(-1).type,'transfer:ready');
  r.handle(outsider,join('sender'));assert.equal(seen.get(outsider)?.at(-1).type,'transfer:error');
  r.handle(sender,{type:'transfer:sdp',sdp:{type:'offer',sdp:'offer',backup:'secret'}});assert.deepEqual(seen.get(receiver)?.at(-1),{type:'transfer:sdp',sdp:{type:'offer',sdp:'offer'}});
  const len=seen.get(receiver)?.length;r.handle(sender,{type:'transfer:file',data:'private bytes'});r.handle(outsider,{type:'transfer:sdp',sdp:{type:'offer',sdp:'bad'}});assert.equal(seen.get(receiver)?.length,len);
  r.leave(sender);assert.equal(seen.get(receiver)?.at(-1).type,'transfer:closed');r.handle(sender,join('sender'));assert.equal(seen.get(sender)?.at(-1).type,'transfer:error');
  r.handle(receiver,join('receiver'));now=600001;r.handle(sender,join('sender'));assert.equal(seen.get(sender)?.at(-1).type,'transfer:error');
});
test('YouTube only accepts valid official video addresses and parses duration',()=>{
  assert.equal(youtubeVideoId('https://www.youtube.com/shorts/AbCdEfGhI12'),'AbCdEfGhI12');
  assert.equal(youtubeVideoId('https://youtu.be/AbCdEfGhI12?si=x'),'AbCdEfGhI12');
  assert.equal(youtubeVideoId('https://www.youtube.com.evil.test/shorts/AbCdEfGhI12'),undefined);
  assert.equal(youtubeVideoId('javascript:alert(1)'),undefined);
  assert.equal(youtubeSeconds('PT1M'),60);assert.equal(youtubeSeconds('PT1M1S'),61);assert.equal(youtubeSeconds('P1D'),Infinity);
});
