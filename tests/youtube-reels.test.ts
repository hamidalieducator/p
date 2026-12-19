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
