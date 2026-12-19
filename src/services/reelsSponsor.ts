// A manually approved, first-party sponsorship. No ad SDK, personal data,
// tracking pixels, or YouTube/API-derived data.
export type ReelsSponsor={name:string;headline:string;description:string;cta:string;url:string};
export function parseReelsSponsor(value:unknown):ReelsSponsor|null {
  if(!value||typeof value!=='object')return null;
  const s=value as Partial<ReelsSponsor>;
  const fields=[s.name,s.headline,s.description,s.cta];
  const limits=[60,100,240,36];
  if(fields.some((v,i)=>typeof v!=='string'||!v.trim()||v.length>limits[i]))return null;
  if(typeof s.url!=='string'||s.url.length>1024)return null;
  try{
    const url=new URL(s.url);
    if(url.protocol!=='https:'||url.username||url.password||!url.hostname.includes('.'))return null;
    return {name:s.name!.trim(),headline:s.headline!.trim(),description:s.description!.trim(),cta:s.cta!.trim(),url:url.href};
  }catch{return null;}
}
export function configuredReelsSponsor(raw:string|undefined):ReelsSponsor|null{
  try{return raw?parseReelsSponsor(JSON.parse(raw)):null;}catch{return null;}
}
// One disclosed sponsor break at most per open reel session, after five
// actual advances through organic reels, only with another organic reel queued.
export function sponsorBreakDue(allowed:boolean,configured:boolean,shown:boolean,completed:number,hasNext:boolean):boolean {
  return allowed&&configured&&!shown&&completed>=5&&hasNext;
}
