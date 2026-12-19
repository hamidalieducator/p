import test from 'node:test';
import assert from 'node:assert/strict';
import {STARTER_SHORTS,REELS_PAGE_SIZE,youtubeIds,youtubeVideoId,youtubeReelsAllowed} from '../src/services/youtubeReels.ts';
import {createYouTubeReelsFeed} from '../src/server/youtubeReels.ts';

test('only valid video IDs can reach the YouTube embed',()=>{
  const id=STARTER_SHORTS[0];
  assert.deepEqual(youtubeIds([id,id,'https://malicious.example',null]),[id]);
  assert.equal(youtubeVideoId('https://www.youtube.com/shorts/'+id),id);
  assert.equal(youtubeVideoId('https://malicious.example/shorts/'+id),undefined);
});
test('public YouTube source cannot bypass restricted Reel viewing privacy',()=>{
  assert.equal(youtubeReelsAllowed(true,true,'everyone'),true);
  for(const mode of ['contacts','nobody'])assert.equal(youtubeReelsAllowed(true,true,mode),false);
  assert.equal(youtubeReelsAllowed(false,true,'everyone'),false);
  assert.equal(youtubeReelsAllowed(true,false,'everyone'),false);
});
test('starter catalog paginates beyond 19 without network or duplicates',async()=>{
 const feed=createYouTubeReelsFeed('',async()=>{throw Error('unexpected network call');});
 let next:number|null=0;const all:string[]=[];
 while(next!==null){const result=await feed(next);assert.equal(result.source,'starter');assert.ok(result.ids.length<=REELS_PAGE_SIZE);all.push(...result.ids);next=result.next;}
 assert.ok(all.length>=100);assert.deepEqual(all,STARTER_SHORTS);assert.equal(new Set(all).size,all.length);
});
test('search pages are sequential, deduplicated, interleaved and shared across concurrent viewers',async()=>{
 let count=0,time=1;const first=Math.ceil(STARTER_SHORTS.length/REELS_PAGE_SIZE);
 const feed=createYouTubeReelsFeed('test-key',async input=>{
   count++;const url=new URL(String(input));
   assert.equal(url.searchParams.get('videoEmbeddable'),'true');
   assert.equal(url.searchParams.get('safeSearch'),'strict');
   if(count===1)return Response.json({nextPageToken:'second',items:[
    {id:{videoId:'aaaaaaaaaaa'},snippet:{channelId:'one'}},{id:{videoId:'bbbbbbbbbbb'},snippet:{channelId:'one'}},
    {id:{videoId:'ccccccccccc'},snippet:{channelId:'two'}},{id:{videoId:STARTER_SHORTS[0]}}]});
   assert.equal(url.searchParams.get('pageToken'),'second');
   return Response.json({items:[{id:{videoId:'ccccccccccc'}},{id:{videoId:'ddddddddddd'}}]});
 },()=>time);
 const result={ids:['aaaaaaaaaaa','ccccccccccc','bbbbbbbbbbb'],source:'search',next:first+1};
 await feed(first+9);assert.equal(count,0);
 assert.deepEqual(await Promise.all([feed(first),feed(first)]),[result,result]);assert.equal(count,1);
 assert.deepEqual(await feed(first),result);
 time+=1001;assert.deepEqual(await feed(first+1),{ids:['ddddddddddd'],source:'search',next:first+2});assert.equal(count,2);
});
test('API failure returns retry delay without consuming extra quota',async()=>{
 let count=0;const first=Math.ceil(STARTER_SHORTS.length/REELS_PAGE_SIZE);
 const feed=createYouTubeReelsFeed('test-key',async()=>{count++;return new Response('',{status:403});},()=>1);
 const result=await feed(first);assert.equal(result.next,first);assert.ok(result.retryAfterMs!>0);
 assert.deepEqual(await feed(first),result);assert.equal(count,1);
});

test('live topic search is bounded, paginated and cached by normalized query',async()=>{
 let count=0,time=1;
 const feed=createYouTubeReelsFeed('key',async input=>{
   const u=new URL(String(input));count++;
   assert.equal(u.searchParams.get('q'),'travel #shorts');
   return u.searchParams.has('pageToken')?Response.json({items:[{id:{videoId:'bbbbbbbbbbb'}}]}):Response.json({items:[{id:{videoId:'aaaaaaaaaaa'}}],nextPageToken:'second'});
 },()=>time,2);
 assert.deepEqual((await feed(1,'travel')).ids,[]);assert.equal(count,0);
 const first=await feed(0,' Travel ');assert.deepEqual(first.ids,['aaaaaaaaaaa']);assert.equal(first.next,1);
 assert.deepEqual(await feed(0,'travel'),first);assert.equal(count,1);
 time+=1001;const last=await feed(1,'travel');assert.deepEqual(last.ids,['bbbbbbbbbbb']);assert.equal(last.next,null);
 assert.match((await feed(0,'sports')).notice!,/search limit/);assert.equal(count,2);
 assert.deepEqual(await feed(0,'travel'),first);
});
test('unconfigured query is honest and does not consume network quota',async()=>{
 const feed=createYouTubeReelsFeed('',async()=>{throw Error('unexpected request');});
 const page=await feed(0,'travel');assert.deepEqual(page.ids,[]);assert.equal(page.next,null);assert.match(page.notice!,/API key/);
});

import {configuredReelsSponsor,parseReelsSponsor,sponsorBreakDue} from '../src/services/reelsSponsor.ts';
test('sponsor campaign requires valid HTTPS link and approved configuration',()=>{
 const sample={name:'Partner',headline:'Campaign',description:'Approved copy',cta:'Learn more',url:'https://example.org/campaign'};
 assert.deepEqual(configuredReelsSponsor(JSON.stringify(sample)),sample);
 assert.equal(configuredReelsSponsor(undefined),null);
 assert.equal(configuredReelsSponsor('{'),null);
 assert.equal(parseReelsSponsor({...sample,url:'javascript:alert(1)'}),null);
 assert.equal(parseReelsSponsor({...sample,url:'https://name:pass@example.org'}),null);
 assert.equal(parseReelsSponsor({...sample,name:''}),null);
});
test('one native sponsor break after five organic reel advances only when allowed',()=>{
 assert.equal(sponsorBreakDue(true,true,false,5,true),true);
 for(const args of [[false,true,false,5,true],[true,false,false,5,true],[true,true,true,5,true],[true,true,false,4,true],[true,true,false,5,false]] as const)assert.equal(sponsorBreakDue(args[0],args[1],args[2],args[3],args[4]),false);
});

import {readFileSync} from 'node:fs';
test('native discovery uses isolated browser and the public viewer never includes sponsor data',()=>{
 const read=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const android=read('android/app/src/main/java/com/paksap/app/MainActivity.java');
 const windows=read('windows/Paksap.Desktop/MainWindow.xaml.cs');
 const viewer=read('src/components/YouTubeReels.tsx');
 assert.match(android,/public boolean discover\(String theme\)/);
 assert.match(android,/player\.loadUrl\(APP_URL\+"youtube-player\.html\?theme="/);
 assert.doesNotMatch(android,/player\.addJavascriptInterface/);
 assert.match(windows,/paksap:reels-discover/);
 assert.match(windows,/core\.Settings\.IsWebMessageEnabled = false/);
 assert.match(viewer,/\(live\|\|bridge\)\?/);
 assert.doesNotMatch(read('public/youtube-player.html'),/\/api\/reels\/sponsor/);
});
