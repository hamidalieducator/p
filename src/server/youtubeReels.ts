import {STARTER_SHORTS,youtubeIds} from '../services/youtubeReels.ts';

// One shared result per process, not one quota-expensive search per viewer.
// The Data API's short-duration search is not the personalized Shorts feed.
export function createYouTubeReelsFeed(key=process.env.YOUTUBE_DATA_API_KEY?.trim(),request:typeof fetch=fetch,now=Date.now){
  let cached={ids:STARTER_SHORTS,source:'starter'};
  let expires=0;
  let pageToken='';
  let pending:Promise<typeof cached>|undefined;
  return ()=>{
    if(!key||now()<expires)return Promise.resolve(cached);
    if(pending)return pending;
    pending=(async()=>{
      try{
        const params=new URLSearchParams({part:'snippet',type:'video',q:'#shorts',videoDuration:'short',videoEmbeddable:'true',videoSyndicated:'true',safeSearch:'strict',maxResults:'50',order:'relevance',key,...(pageToken?{pageToken}:{})});
        const res=await request('https://www.googleapis.com/youtube/v3/search?'+params,{signal:AbortSignal.timeout(8000)});
        if(!res.ok)throw Error('YouTube search unavailable');
        const data=await res.json() as {nextPageToken?:string;items?:Array<{id?:{videoId?:string};snippet?:{channelId?:string}}> };
        const groups=new Map<string,string[]>();
        for(const item of data.items||[]){const id=item.id?.videoId;if(!id)continue;const channel=item.snippet?.channelId||id;const list=groups.get(channel)||[];list.push(id);groups.set(channel,list);}
        const mixed:string[]=[];while([...groups.values()].some(g=>g.length))for(const list of groups.values()){const id=list.shift();if(id)mixed.push(id);}
        const ids=youtubeIds(mixed);
        if(!ids.length)throw Error('No videos returned');
        cached={ids,source:'search'};
        pageToken=data.nextPageToken||'';
        expires=now()+30*60_000;
      }catch{
        expires=now()+5*60_000;
      }
      return cached;
    })().finally(()=>{pending=undefined;});
    return pending;
  };
}
