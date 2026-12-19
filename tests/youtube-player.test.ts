import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
test('player loads future pages without recreating its iframe, preserves manual and auto navigation',async()=>{
 const html=fs.readFileSync(new URL('../public/youtube-player.html',import.meta.url),'utf8');
 const script=html.match(/<script>([\s\S]+?)<\/script>/)![1];
 const ids=Array.from({length:35},(_,i)=>String(i).padStart(11,'a'));
 let frames=0,loaded:string[]=[],calls:number[]=[],events:any,player:any;
 const elements:Record<string,any>={player:{replaceChildren(){frames++;}},message:{},prev:{},next:{}};
 const handlers:Record<string,Function>={};
 const context:any={location:{hash:'#'+ids.slice(0,24).join(','),origin:'https://example.com'},document:{getElementById:(id:string)=>elements[id],createElement:()=>({}),querySelectorAll:()=>[],addEventListener:(n:string,f:Function)=>{handlers[n]=f;},head:{append(){}},hidden:false},window:{},Date,AbortSignal,setTimeout,fetch:async(url:string)=>{const page=Number(url.split('=')[1]);calls.push(page);return Response.json(page===0?{ids:ids.slice(0,24),next:1}:{ids:ids.slice(24),next:null});},YT:{Player:function(_frame:any,config:any){events=config.events;player={mute(){},unMute(){},isMuted(){return true;},playVideo(){},pauseVideo(){},loadVideoById(id:string){loaded.push(id);},getVideoData(){return {video_id:loaded.at(-1)||ids[0]};}};return player;}}};
 vm.runInNewContext(script,context);
 await new Promise(r=>setImmediate(r));
 context.window.onYouTubeIframeAPIReady();events.onReady({target:player});
 assert.equal(frames,1);
 for(let i=0;i<24;i++){elements.next.onclick();await new Promise(r=>setImmediate(r));}
 assert.deepEqual(calls,[0,1]);assert.equal(loaded.at(-1),ids[24]);assert.equal(frames,1);
 events.onStateChange({data:0,target:player});await new Promise(r=>setImmediate(r));assert.equal(loaded.at(-1),ids[25]);
 elements.prev.onclick();assert.equal(loaded.at(-1),ids[24]);
});
