import test from 'node:test';
import assert from 'node:assert/strict';
import {STARTER_SHORTS,youtubeIds,youtubeEmbedUrl,youtubeReelsAllowed} from '../src/services/youtubeReels.ts';
import {createYouTubeReelsFeed} from '../src/server/youtubeReels.ts';

test('only valid video IDs can reach the YouTube embed',()=>{
  const id=STARTER_SHORTS[0];
  assert.deepEqual(youtubeIds([id,id,'https://malicious.example',null]),[id]);
  assert.throws(()=>youtubeEmbedUrl('bad','https://paksap.example'));
  const url=new URL(youtubeEmbedUrl(id,'https://paksap.example'));
  assert.equal(url.origin,'https://www.youtube-nocookie.com');
  assert.equal(url.pathname,'/embed/'+id);
  assert.equal(url.searchParams.get('enablejsapi'),'1');
});
test('public YouTube source cannot bypass restricted status viewing privacy',()=>{
  assert.equal(youtubeReelsAllowed(true,'everyone',false,false),true);
  for(const mode of ['contacts','except','selected','nobody'])assert.equal(youtubeReelsAllowed(true,mode,false,false),false);
  assert.equal(youtubeReelsAllowed(true,'everyone',true,false),false);
  assert.equal(youtubeReelsAllowed(true,'everyone',false,true),false);
  assert.equal(youtubeReelsAllowed(false,'everyone',false,false),false);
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
