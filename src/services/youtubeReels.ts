// Public YouTube IDs only: neither media nor users' private Paksap updates
// are sent through Paksap's servers. These are a small starter selection
// for deployments that have not configured the optional Data API key.
export const STARTER_SHORTS = ['57Sacg8Bt0g','H1DdwDod-ZQ','lfbHNoJI590','HeZhYdpifCM','FwHUNUJSRGM','XrdGM7gNvU8'];
export function validYouTubeId(value:unknown):value is string {
  return typeof value==='string' && /^[a-zA-Z0-9_-]{11}$/.test(value);
}
export function youtubeIds(value:unknown):string[] {
  return Array.isArray(value)?[...new Set(value.filter(validYouTubeId))].slice(0,50):[];
}
export function youtubeReelsAllowed(ready:boolean,mode:string,locked:boolean,saving:boolean):boolean {
  return ready && mode==='everyone' && !locked && !saving;
}
export function youtubeEmbedUrl(id:string,origin:string):string {
  if(!validYouTubeId(id))throw Error('Invalid YouTube video ID.');
  const params=new URLSearchParams({enablejsapi:'1',playsinline:'1',autoplay:'0',origin});
  return 'https://www.youtube-nocookie.com/embed/'+id+'?'+params;
}
