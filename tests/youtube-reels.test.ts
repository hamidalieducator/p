import test from 'node:test';
import assert from 'node:assert/strict';
import {STARTER_SHORTS,youtubeIds,youtubeVideoId,youtubeReelsAllowed} from '../src/services/youtubeReels.ts';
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
test('no-key deployments return a starter selection, without external search',async()=>{
  const feed=createYouTubeReelsFeed('',async()=>{throw Error('unexpected network call');});
  assert.deepEqual(await feed(),{ids:STARTER_SHORTS,source:'starter'});
});
test('search results are validated, cached and shared across concurrent viewers',async()=>{
  let count=0,time=1;
  const id=STARTER_SHORTS[1];
  const feed=createYouTubeReelsFeed('test-key',async input=>{
    count++;
    const url=new URL(String(input));
    assert.equal(url.searchParams.get('videoEmbeddable'),'true');
    assert.equal(url.searchParams.get('safeSearch'),'strict');
    return Response.json({items:[{id:{videoId:id}},{id:{videoId:'invalid'}},{id:{videoId:id}}]});
  },()=>time);
  const result={ids:[id],source:'search'};
  assert.deepEqual(await Promise.all([feed(),feed()]),[result,result]);
  assert.deepEqual(await feed(),result);
  assert.equal(count,1);
  time+=31*60_000;await feed();assert.equal(count,2);
});
test('API failure falls back and backs off',async()=>{
  let count=0;
  const feed=createYouTubeReelsFeed('test-key',async()=>{count++;return new Response('',{status:403});},()=>1);
  assert.deepEqual(await feed(),{ids:STARTER_SHORTS,source:'starter'});await feed();assert.equal(count,1);
});

test('API feed interleaves different channels rather than playing one channel in a row',async()=>{
  const [a,b,c,d]=STARTER_SHORTS;
  const feed=createYouTubeReelsFeed('test-key',async()=>Response.json({items:[
    {id:{videoId:a},snippet:{channelId:'first'}},{id:{videoId:b},snippet:{channelId:'first'}},
    {id:{videoId:c},snippet:{channelId:'second'}},{id:{videoId:d},snippet:{channelId:'third'}}
  ]}));
  assert.deepEqual((await feed()).ids,[a,c,d,b]);
});
