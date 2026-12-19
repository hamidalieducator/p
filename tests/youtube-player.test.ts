import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const tick=()=>new Promise(r=>setImmediate(r));
function setup(){
 const html=fs.readFileSync(new URL('../public/youtube-player.html',import.meta.url),'utf8');
 const script=html.match(/<script>([\s\S]+?)<\/script>/)![1];
 const ids=Array.from({length:35},(_,i)=>String(i).padStart(11,'a'));
 let frames=0,loaded:string[]=[],calls:string[]=[],events:any,player:any;
 const node=()=>({setAttribute(){},textContent:'',disabled:false,hidden:false,value:''});
 const elements:Record<string,any>=Object.fromEntries(['message','prev','next','count','mute','auto','replay','query','search-form','refresh'].map(id=>[id,node()]));
 elements.player={replaceChildren(element:any){if(element?.tag==='iframe')frames++;}};
 const handlers:Record<string,Function>={},swipe:Record<string,Function>={};
 const context:any={
 location:{hash:'#'+ids.slice(0,24).join(','),search:'',origin:'https://example.com'},
 document:{body:{classList:{add(){}}},getElementById:(id:string)=>elements[id],createElement:(tag:string)=>({tag}),querySelectorAll:()=>[{addEventListener:(name:string,fn:Function)=>{swipe[name]=fn;}}],addEventListener:(n:string,f:Function)=>{handlers[n]=f;},head:{append(){}},hidden:false},
 window:{},Date,URLSearchParams,AbortController,setTimeout,clearTimeout,
 IntersectionObserver:class{cb:any;constructor(cb:any){this.cb=cb;}observe(){this.cb([{intersectionRatio:1}]);}},
 fetch:async(url:string)=>{calls.push(url);const p=new URL(url,'https://example.com').searchParams;
 if(p.get('q'))return Response.json({ids:[ids[34]],source:'search',next:null});
 return Response.json(Number(p.get('page'))===0?{ids:ids.slice(0,24),source:'starter',next:1}:{ids:ids.slice(24),source:'search',next:null});},
 YT:{Player:function(_frame:any,config:any){events=config.events;let muted=true;player={mute(){muted=true;},unMute(){muted=false;},isMuted(){return muted;},playVideo(){},pauseVideo(){},destroy(){},loadVideoById(id:string){loaded.push(id);},getVideoData(){return {video_id:loaded.at(-1)||ids[0]};},getPlayerState(){return 1;}};return player;}}};
 vm.runInNewContext(script,context);
 return {ids,loaded,calls,elements,context,frameCount:()=>frames,ready:()=>{context.window.onYouTubeIframeAPIReady();events.onReady({target:player});},ended:()=>{events.onStateChange({data:1,target:player});events.onStateChange({data:0,target:player});},duplicateEnd:()=>events.onStateChange({data:0,target:player}),swipe:(from:number,to:number)=>{swipe.touchstart({touches:[{clientY:from,clientX:30}]});swipe.touchend({changedTouches:[{clientY:to,clientX:30}],preventDefault(){}});}};
}
test('player loads future pages without recreating the iframe; manual and auto navigation',async()=>{
 const f=setup();await tick();f.ready();assert.equal(f.frameCount(),1);
 for(let i=0;i<24;i++){f.elements.next.onclick();await tick();}
 assert.deepEqual(f.calls,['/api/reels/youtube?page=0','/api/reels/youtube?page=1']);
 assert.equal(f.loaded.at(-1),f.ids[24]);assert.equal(f.frameCount(),1);
 f.ended();await tick();assert.equal(f.loaded.at(-1),f.ids[25]);
 f.duplicateEnd();await tick();assert.equal(f.loaded.at(-1),f.ids[25]);
 f.elements.prev.onclick();assert.equal(f.loaded.at(-1),f.ids[24]);
 for(let i=24;i<34;i++){f.elements.next.onclick();await tick();}
 assert.equal(f.loaded.at(-1),f.ids[34]);assert.equal(f.elements.next.disabled,true);assert.equal(f.elements.replay.hidden,false);
 f.elements.next.onclick();await tick();assert.equal(f.loaded.at(-1),f.ids[34],'no silent loop to the beginning');
 f.elements.replay.onclick();assert.equal(f.loaded.at(-1),f.ids[0]);
});
test('submitted topic search clears the old queue and sends an encoded query',async()=>{
 const f=setup();await tick();f.ready();f.elements.query.value='Travel & Food';
 f.elements['search-form'].onsubmit({preventDefault(){}});await tick();
 assert.ok(f.calls.includes('/api/reels/youtube?page=0&q=travel%20%26%20food'));
 assert.equal(f.elements.count.textContent,'YouTube · 1 of 1 loaded');
 assert.equal(f.elements.next.disabled,true);
});

test('manual swipe skips immediately and reverses without waiting for the video',async()=>{
 const f=setup();await tick();f.ready();f.swipe(350,120);await tick();assert.equal(f.loaded.at(-1),f.ids[1]);
 f.swipe(120,350);await tick();assert.equal(f.loaded.at(-1),f.ids[0]);
});
