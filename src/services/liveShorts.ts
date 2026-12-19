// Keep the complete public Shorts feed on the provider's top-level website.
// No video IDs, query API, or account credentials are sent by Paksap.
export const LIVE_SHORTS_URL='https://www.youtube.com/shorts';
export type NativeShortsHost={PaksapReels?:{open:()=>boolean};PaksapYouTube?:{open:(ignored:string)=>boolean}};

export function openNativeShorts(host:NativeShortsHost):boolean{
  try{
    // Modern Android and Windows wrappers expose the isolated browser.
    if(host.PaksapReels?.open()===true)return true;
  }catch{/* When the bridge is unavailable, fall back to the normal link. */}
  try{
    // Older Android wrappers ignore this compatibility parameter.
    return host.PaksapYouTube?.open('')===true;
  }catch{return false;}
}
