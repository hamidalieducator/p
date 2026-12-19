// Area labels are deliberately chosen by the publisher/viewer, not inferred
// from GPS or IP addresses. Existing contact / blocked-user policy still wins.
export const COUNTRY_CODES = 'AF AX AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BQ BA BW BV BR IO BN BG BF BI CV KH CM CA KY CF TD CL CN CX CC CO KM CG CD CK CR CI HR CU CW CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FK FO FJ FI FR GF PF TF GA GM GE DE GH GI GR GL GD GP GU GT GG GN GW GY HT HM VA HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE JO KZ KE KI KP KR KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MQ MR MU YT MX FM MD MC MN ME MS MA MZ MM NA NR NP NL NC NZ NI NE NG NU NF MK MP NO OM PK PW PS PA PG PY PE PH PN PL PT PR QA RE RO RU RW BL SH KN LC MF PM VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS SS ES LK SD SR SJ SE CH SY TW TJ TZ TH TL TG TK TO TT TN TR TM TC TV UG UA AE GB US UM UY UZ VU VE VN VG VI WF EH YE ZM ZW'.split(' ');
const countrySet=new Set(COUNTRY_CODES);
export type StatusArea={country:string;region:string;city:string};
export type StatusKind='update'|'reel';
export type ReelCategory='General'|'Education'|'Entertainment'|'News'|'Sports'|'Travel'|'Music'|'Food'|'Technology'|'Lifestyle'|'Other';
export const REEL_CATEGORIES:ReelCategory[]=['General','Education','Entertainment','News','Sports','Travel','Music','Food','Technology','Lifestyle','Other'];
export const WORLDWIDE:StatusArea={country:'',region:'',city:''};
export type StatusBrowseFilter={area:StatusArea;includeWorldwide:boolean;kind?:StatusKind;category?:ReelCategory};
export const DEFAULT_BROWSE:StatusBrowseFilter={area:WORLDWIDE,includeWorldwide:false};
export const MAX_REEL_BYTES=32*1024*1024;
export const isReelVideo=(mime:string,size:number)=>/^video\/(mp4|webm|ogg|quicktime)$/i.test(mime)&&Number.isSafeInteger(size)&&size>0&&size<=MAX_REEL_BYTES;
const cleanLabel=(v:unknown):v is string=>typeof v==='string'&&v.length<=80&&v===v.trim()&&!/[\x00-\x1f\x7f]/.test(v);
export function validStatusArea(value:unknown):value is StatusArea{
  if(!value||typeof value!=='object')return false;
  const a=value as StatusArea;
  return typeof a.country==='string'&&(a.country===''||countrySet.has(a.country))&&cleanLabel(a.region)&&cleanLabel(a.city)&&!!(a.country||(!a.region&&!a.city));
}
export function validReelCategory(value:unknown):value is ReelCategory{return REEL_CATEGORIES.includes(value as ReelCategory);}
export function validStatusBrowse(value:unknown):value is StatusBrowseFilter{
  if(!value||typeof value!=='object')return false;
  const f=value as StatusBrowseFilter;
  return validStatusArea(f.area)&&typeof f.includeWorldwide==='boolean'&&(f.kind===undefined||f.kind==='update'||f.kind==='reel')&&(f.category===undefined||f.kind==='reel'&&validReelCategory(f.category));
}
const norm=(s:string)=>s.normalize('NFKC').toLocaleLowerCase('en').trim().replace(/\s+/g,' ');
export function matchesStatusArea(area:StatusArea|undefined,filter:StatusBrowseFilter):boolean{
  const a=area||WORLDWIDE,f=filter.area;
  if(!f.country)return true;
  if(!a.country)return filter.includeWorldwide;
  if(a.country!==f.country)return false;
  if(f.region&&a.region&&norm(a.region)!==norm(f.region))return false;
  if(f.city&&a.city&&norm(a.city)!==norm(f.city))return false;
  if(f.city&&!a.city&&a.region&&!f.region)return false;
  if(f.region&&!a.region&&a.city&&!f.city)return false;
  // Country-wide or region-wide posts also cover cities inside their area.
  return true;
}
export type StatusDiscoveryMeta={area?:StatusArea;kind?:StatusKind;category?:ReelCategory};
export function validStatusDiscoveryMeta(value:unknown):value is StatusDiscoveryMeta{
  if(!value||typeof value!=='object')return false;
  const m=value as StatusDiscoveryMeta;
  return (m.area===undefined||validStatusArea(m.area))&&(m.kind===undefined||m.kind==='update'||m.kind==='reel')&&(m.kind==='reel'?validReelCategory(m.category):m.category===undefined);
}
export function statusDiscoveryMeta(meta:StatusDiscoveryMeta):StatusDiscoveryMeta{
  return {...(meta.area?{area:{country:meta.area.country,region:meta.area.region,city:meta.area.city}}:{}),...(meta.kind?{kind:meta.kind}:{}),...(meta.category?{category:meta.category}:{})};
}
export function matchesStatusBrowse(meta:StatusDiscoveryMeta,filter:StatusBrowseFilter){
  return (!filter.kind||(meta.kind||'update')===filter.kind)&&(!filter.category||meta.category===filter.category)&&matchesStatusArea(meta.area,filter);
}
export function countryName(code:string){try{return new Intl.DisplayNames(['en'],{type:'region'}).of(code)||code;}catch{return code;}}
export function areaLabel(area?:StatusArea){return area?.country?[area.city,area.region,countryName(area.country)].filter(Boolean).join(', '):'Worldwide';}
