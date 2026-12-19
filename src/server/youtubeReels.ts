import {STARTER_SHORTS,REELS_PAGE_SIZE,youtubeIds,validYouTubeId,normalizeReelsQuery,youtubeSeconds} from '../services/youtubeReels.ts';
export type ReelPage={ids:string[];source:'starter'|'search';next:number|null;retryAfterMs?:number;notice?:string};
const starterPages=Array.from({length:Math.ceil(STARTER_SHORTS.length/REELS_PAGE_SIZE)},(_,i)=>STARTER_SHORTS.slice(i*REELS_PAGE_SIZE,(i+1)*REELS_PAGE_SIZE));
const topics=['#shorts','#shorts sports','#shorts nature','#shorts comedy','#shorts science','#shorts travel','#shorts food','#shorts art'];
const DAY=86400_000;
type Catalogue={pages:Map<number,ReelPage>;seen:Set<string>;first:number;cursor:number;token:string;topic:number;retryAt:number;expires:number;finished:boolean;pending?:Promise<ReelPage>};
const catalogue=(defaultFeed:boolean,now:number):Catalogue=>({pages:new Map(),seen:new Set(defaultFeed?STARTER_SHORTS:[]),first:defaultFeed?starterPages.length:0,cursor:defaultFeed?starterPages.length:0,token:'',topic:0,retryAt:0,expires:now+30*60_000,finished:false});
// One rolling quota across default browsing and all searches; identical pages
// share in-flight requests. Arbitrary client page offsets cannot spend quota.
export function createYouTubeReelsFeed(key=process.env.YOUTUBE_DATA_API_KEY?.trim(),request:typeof fetch=fetch,now=Date.now,dailyLimit=Number(process.env.PAKSAP_REELS_DAILY_SEARCH_LIMIT||60)){
  const limit=Number.isFinite(dailyLimit)?Math.min(1000,Math.max(1,Math.floor(dailyLimit))):60;
  const defaultFeed=catalogue(!key,now()),searches=new Map<string,Catalogue>();
  let calls:number[]=[],inFlight=0,globalRetryAt=0;
  const wait=(page:number,ms:number,notice?:string):ReelPage=>({ids:[],source:'search',next:page,retryAfterMs:Math.max(1000,ms),...(notice?{notice}:{})});
  return async(rawPage=0,rawQuery:unknown=''):Promise<ReelPage>=>{
    const query=normalizeReelsQuery(rawQuery),time=now();
    let page=rawPage;
    if(!Number.isSafeInteger(page)||page<0)page=0;
    if(!key&&!query&&page<starterPages.length)return {ids:starterPages[page],source:'starter',next:page+1<starterPages.length||key?page+1:null};
    if(!key)return {ids:[],source:query?'search':'starter',next:null,...(query?{notice:'Live topic search requires the administrator to configure a discovery API key.'}:{})};
    let state=defaultFeed;
    if(query){
      const existing=searches.get(query);
      if(existing&&(existing.expires>time||existing.pending))state=existing;
      else{
        if(page!==0)return {ids:[],source:'search',next:null,notice:'These search results expired. Search again.'};
        for(const [q,s] of searches){if(!s.pending&&s.expires<=time)searches.delete(q);}
        while(searches.size>=40){const oldest=[...searches].find(([,s])=>!s.pending);if(!oldest)return wait(page,3000,'Discovery is busy. Try again.');searches.delete(oldest[0]);}
        state=catalogue(false,time);searches.set(query,state);
      }
    }
    if(page>state.cursor||page<state.first)return query?{ids:[],source:'search',next:null,notice:'This page is no longer available. Search again.'}:page<state.first?{ids:[],source:'search',next:state.first}: {ids:[],source:'search',next:state.cursor,notice:'Continue browsing from the latest available page.'};
    const cached=state.pages.get(page);if(cached)return cached;
    if(state.finished)return {ids:[],source:'search',next:null};
    if(state.pending)return state.pending;
    calls=calls.filter(t=>time-t<DAY);
    if(calls.length>=limit)return wait(page,calls[0]+DAY-time,'Discovery has reached its search limit. Try again later.');
    if(time<globalRetryAt)return wait(page,globalRetryAt-time,'Live discovery is temporarily unavailable. Try again later.');
    if(time<state.retryAt)return wait(page,state.retryAt-time);
    if(inFlight>=4)return wait(page,3000,'Discovery is busy. Try again.');
    calls.push(time);inFlight++;
    const current=state;
    current.pending=(async()=>{
      try{
        const params=new URLSearchParams({part:'snippet',type:'video',q:query?query+' #shorts':topics[current.topic%topics.length],videoDuration:'short',videoEmbeddable:'true',videoSyndicated:'true',safeSearch:'strict',maxResults:'50',order:'relevance',key,...(current.token?{pageToken:current.token}:{})});
        const res=await request('https://www.googleapis.com/youtube/v3/search?'+params,{signal:AbortSignal.timeout(8000)});
        if(!res.ok)throw Error('YouTube search unavailable');
        const data=await res.json() as {nextPageToken?:unknown;items?:Array<{id?:{videoId?:string};snippet?:{channelId?:string}}>};
        // The search endpoint's "short" bucket means under four minutes, not
        // the Shorts catalogue. Verify duration, embedding, privacy and explicit
        // Shorts signals in one low-cost official videos.list request.
        const candidates=youtubeIds((data.items||[]).map(item=>item.id?.videoId)).filter(id=>!current.seen.has(id));
        const eligible=new Set<string>();
        if(candidates.length){
          const detailsParams=new URLSearchParams({part:'snippet,contentDetails,status',id:candidates.join(','),key});
          const detailsRes=await request('https://www.googleapis.com/youtube/v3/videos?'+detailsParams,{signal:AbortSignal.timeout(8000)});
          if(!detailsRes.ok)throw Error('Video metadata unavailable');
          const details=await detailsRes.json() as {items?:Array<{id?:string;snippet?:{title?:string;description?:string;tags?:string[];liveBroadcastContent?:string};contentDetails?:{duration?:string};status?:{privacyStatus?:string;embeddable?:boolean}}>};
          for(const item of details.items||[]){
            const id=item.id,duration=youtubeSeconds(item.contentDetails?.duration||'');
            const snippet=item.snippet;
            const marked=/#shorts\b/i.test((snippet?.title||'')+' '+(snippet?.description||''))||snippet?.tags?.some(tag=>/^#?shorts$/i.test(tag));
            if(validYouTubeId(id)&&candidates.includes(id)&&duration>0&&duration<=180&&marked&&snippet?.liveBroadcastContent==='none'&&item.status?.privacyStatus==='public'&&item.status.embeddable===true)eligible.add(id);
          }
        }
        const groups=new Map<string,string[]>();
        for(const item of data.items||[]){const id=item.id?.videoId;if(!validYouTubeId(id)||!eligible.has(id))continue;const channel=item.snippet?.channelId||id;const list=groups.get(channel)||[];list.push(id);groups.set(channel,list);}
        const mixed:string[]=[];while([...groups.values()].some(g=>g.length))for(const list of groups.values()){const id=list.shift();if(id)mixed.push(id);}
        const ids=youtubeIds(mixed);
        const token=typeof data.nextPageToken==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(data.nextPageToken)&&data.nextPageToken!==current.token?data.nextPageToken:'';
        current.token=token;if(!token)current.topic++;
        current.retryAt=now()+1000;current.expires=now()+30*60_000;
        if(!query&&!ids.length){current.retryAt=now()+15000;return wait(page,15000,'No fresh videos yet. Try another topic or retry later.');}
        for(const id of ids)current.seen.add(id);
        current.finished=!!query&&!token;
        const result:ReelPage={ids,source:'search',next:current.finished?null:++current.cursor,...(query&&!ids.length&&current.finished?{notice:'No matching videos remain.'}:{})};
        current.pages.set(page,result);
        const max=query?20:250;
        if(current.pages.size>max){const expired=current.pages.get(current.first);for(const id of expired?.ids||[])current.seen.delete(id);current.pages.delete(current.first++);}
        return result;
      }catch{globalRetryAt=now()+300000;return wait(page,300000,'Live discovery is temporarily unavailable. Try again later.');}
    })().finally(()=>{current.pending=undefined;inFlight--;});
    return current.pending;
  };
}
