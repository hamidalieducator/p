import {STARTER_SHORTS,REELS_PAGE_SIZE,youtubeIds} from '../services/youtubeReels.ts';
type ReelPage={ids:string[];source:'starter'|'search';next:number|null;retryAfterMs?:number};
const starterPages=Array.from({length:Math.ceil(STARTER_SHORTS.length/REELS_PAGE_SIZE)},(_,i)=>STARTER_SHORTS.slice(i*REELS_PAGE_SIZE,(i+1)*REELS_PAGE_SIZE));
// Shared, sequential cache: viewers do not each consume a YouTube search quota.
export function createYouTubeReelsFeed(key=process.env.YOUTUBE_DATA_API_KEY?.trim(),request:typeof fetch=fetch,now=Date.now){
  const dynamic=new Map<number,ReelPage>();
  const seen=new Set(STARTER_SHORTS);
  let first=starterPages.length, cursor=first, pageToken='', topic=0, retryAt=0;
  const topics=['#shorts','#shorts sports','#shorts nature','#shorts comedy','#shorts science','#shorts travel','#shorts food','#shorts art'];
  let pending:Promise<ReelPage>|undefined;
  let calls:number[]=[];
  const wait=(page:number,ms:number):ReelPage=>({ids:[],source:'search',next:page,retryAfterMs:Math.max(1000,ms)});
  return async(page=0):Promise<ReelPage>=>{
    if(!Number.isSafeInteger(page)||page<0||page>cursor)page=0;
    if(page<starterPages.length)return {ids:starterPages[page],source:'starter',next:page+1<starterPages.length||key?page+1:null};
    if(!key)return {ids:[],source:'starter',next:null};
    if(page<first)return {ids:[],source:'search',next:first};
    const cached=dynamic.get(page);if(cached)return cached;
    if(pending)return pending;
    const time=now();calls=calls.filter(t=>time-t<86400_000);
    if(calls.length>=80)return wait(page,calls[0]+86400_000-time);
    if(time<retryAt)return wait(page,retryAt-time);
    calls.push(time);
    pending=(async()=>{
      try{
        const params=new URLSearchParams({part:'snippet',type:'video',q:topics[topic%topics.length],videoDuration:'short',videoEmbeddable:'true',videoSyndicated:'true',safeSearch:'strict',maxResults:'50',order:'relevance',key,...(pageToken?{pageToken}:{})});
        const res=await request('https://www.googleapis.com/youtube/v3/search?'+params,{signal:AbortSignal.timeout(8000)});
        if(!res.ok)throw Error('YouTube search unavailable');
        const data=await res.json() as {nextPageToken?:string;items?:Array<{id?:{videoId?:string};snippet?:{channelId?:string}}>};
        const groups=new Map<string,string[]>();
        for(const item of data.items||[]){const id=item.id?.videoId;if(!id||seen.has(id))continue;const channel=item.snippet?.channelId||id;const list=groups.get(channel)||[];list.push(id);groups.set(channel,list);}
        const mixed:string[]=[];while([...groups.values()].some(g=>g.length))for(const list of groups.values()){const id=list.shift();if(id)mixed.push(id);}
        const ids=youtubeIds(mixed);
        pageToken=data.nextPageToken||'';if(!pageToken)topic++;
        retryAt=now()+1000;
        if(!ids.length){retryAt=now()+15000;return wait(page,15000);}
        for(const id of ids)seen.add(id);
        const result:ReelPage={ids,source:'search',next:++cursor};
        dynamic.set(page,result);
        // Keep the shared catalog bounded while letting active sessions continue.
        if(dynamic.size>250){const expired=dynamic.get(first);for(const id of expired?.ids||[])seen.delete(id);dynamic.delete(first++);}
        return result;
      }catch{retryAt=now()+300000;return wait(page,300000);}
    })().finally(()=>{pending=undefined;});
    return pending;
  };
}
