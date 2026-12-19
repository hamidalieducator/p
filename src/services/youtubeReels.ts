export type YouTubeClip={id:string;title:string;channel:string};
export function youtubeVideoId(value:string):string|undefined{
  try{const u=new URL(value.trim());if(u.protocol!=='https:')return;const host=u.hostname.toLowerCase();let id:string|null|undefined;
    if(host==='youtu.be')id=u.pathname.split('/')[1];
    else if(['youtube.com','www.youtube.com','m.youtube.com','www.youtube-nocookie.com'].includes(host)){const p=u.pathname.split('/');id=p[1]==='shorts'||p[1]==='embed'?p[2]:u.pathname==='/watch'?u.searchParams.get('v'):undefined;}
    return id&&/^[A-Za-z0-9_-]{11}$/.test(id)?id:undefined;
  }catch{return undefined;}
}
export function youtubeSeconds(value:string){const m=/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(value);return m?Number(m[1]||0)*3600+Number(m[2]||0)*60+Number(m[3]||0):Infinity;}
export async function searchYouTubeClips(query:string,key:string,signal:AbortSignal,pageToken=''){
  if(!key.trim())throw Error('Enter your own restricted YouTube Data API browser key.');
  const request=async(endpoint:string,params:Record<string,string>)=>{const u=new URL('https://www.googleapis.com/youtube/v3/'+endpoint);for(const [k,v] of Object.entries({...params,key:key.trim()}))u.searchParams.set(k,v);const response=await fetch(u,{signal,referrerPolicy:'strict-origin-when-cross-origin',cache:'no-store'});if(!response.ok)throw Error('YouTube search is unavailable. Check your API key and quota.');return response.json();};
  const search=await request('search',{part:'snippet',type:'video',videoDuration:'short',videoEmbeddable:'true',safeSearch:'moderate',q:query,maxResults:'25',...(pageToken?{pageToken}:{})});
  const ids=(search.items||[]).map((v:any)=>v?.id?.videoId).filter((v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9_-]{11}$/.test(v));
  if(!ids.length)return {items:[] as YouTubeClip[],next:''};
  const videos=await request('videos',{part:'snippet,contentDetails,status',id:ids.join(',')});
  const items:YouTubeClip[]=(videos.items||[]).filter((v:any)=>v.status?.embeddable&&youtubeSeconds(v.contentDetails?.duration)>0&&youtubeSeconds(v.contentDetails?.duration)<=60).map((v:any)=>({id:String(v.id),title:String(v.snippet.title),channel:String(v.snippet.channelTitle)}));
  return {items,next:typeof search.nextPageToken==='string'?search.nextPageToken:''};
}

export const STARTER_SHORTS = ['57Sacg8Bt0g','grz0q-EiuyA','RM0ayO3A1LE','bS_8nhseVC8','Pt7EUVwGRTM','VTQ9uofZHbc','H1DdwDod-ZQ','LWiOjMS2iW0','FKDzdgT8Ctg','gJiqrS681KA','lfbHNoJI590','KJXsUDvBHfk','HeZhYdpifCM','tyROL6hO_sg','yB6e6aNQniA','FwHUNUJSRGM','9VIJkMh42Ig','YxKjID7nkjo','XrdGM7gNvU8'];
export function validYouTubeId(value:unknown):value is string{return typeof value==='string'&&/^[A-Za-z0-9_-]{11}$/.test(value);}
export function youtubeIds(value:unknown):string[]{return Array.isArray(value)?[...new Set(value.filter(validYouTubeId))].slice(0,50):[];}
export function youtubeReelsAllowed(ready:boolean,online:boolean,view:string):boolean{return ready&&online&&view==='everyone';}
export const STARTER_CLIPS:YouTubeClip[]=STARTER_SHORTS.map(id=>({id,title:'YouTube Short',channel:'YouTube'}));
