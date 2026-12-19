/** Promotion listings are deliberately public, opt-in business metadata,
 * separate from the encrypted chat and private contact list. */
export const COUNTRY_CODES='AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');
export const BUSINESS_CATEGORIES=['Retail & shopping','Food & restaurants','Education & tutoring','Health & wellness','Beauty & personal care','Home & repairs','Construction & property','Professional services','Technology & IT','Transport & delivery','Automotive','Travel & hospitality','Agriculture','Manufacturing & wholesale','Finance & insurance','Art & crafts','Fashion & clothing','Events & entertainment','Legal services','Freelance & creative','Nonprofit & community','Other'] as const;
export type BusinessCategory=typeof BUSINESS_CATEGORIES[number];
export type PromotionScope='worldwide'|'country'|'city'|'nobody';
export type BusinessProfile={kind:'personal'|'business';name:string;category:BusinessCategory|'';description:string;offer:string;country:string;city:string;audience:PromotionScope};
export type PromotionPreference={scope:PromotionScope;country:string;city:string};
export type PromotionSettings={business:BusinessProfile;view:PromotionPreference};
export type PromotionQuery={country?:string;city?:string;category?:string;query?:string;page?:number};
export type BusinessListing={uid:string;code:string;name:string;category:BusinessCategory;description:string;offer:string;country:string;city:string};
export type PromotionResults={listings:BusinessListing[];cities:string[];nextPage:number|null};
export const DEFAULT_BUSINESS:BusinessProfile={kind:'personal',name:'',category:'',description:'',offer:'',country:'',city:'',audience:'nobody'};
export const DEFAULT_PROMOTION_VIEW:PromotionPreference={scope:'nobody',country:'',city:''};
export const DEFAULT_PROMOTION_SETTINGS:PromotionSettings={business:DEFAULT_BUSINESS,view:DEFAULT_PROMOTION_VIEW};
export const PROMOTION_DISCLAIMER='Business listings and offers are self-reported, not verified or endorsed by PAKSAP. Independently verify the business, its identity and terms before paying or sharing personal information. PAKSAP is not responsible for business claims, services or transactions.';
const validCountry=(v:unknown):v is string=>typeof v==='string'&&COUNTRY_CODES.includes(v);
const validScope=(v:unknown):v is PromotionScope=>v==='worldwide'||v==='country'||v==='city'||v==='nobody';
const onlyKeys=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
function cleanText(value:unknown,max:number,required=false):string{
  if(typeof value!=='string')throw Error('Enter valid text.');
  const text=value.normalize('NFKC').trim().replace(/\s+/gu,' ');
  if(text.length>max||(required&&!text)||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text))throw Error('Check the length and characters in your listing.');
  return text;
}
export const locationKey=(text:string)=>text.normalize('NFKC').trim().replace(/\s+/gu,' ').toLocaleLowerCase('en');
function cityName(value:unknown,required=false){
  const city=cleanText(value,80,required);
  if(city&&!/^[\p{L}\p{M}\p{N} .,'’()\-]+$/u.test(city))throw Error('Enter a valid city name.');
  return city;
}
export function normalizeBusiness(input:unknown):BusinessProfile{
  if(!onlyKeys(input,['kind','name','category','description','offer','country','city','audience'])||!['personal','business'].includes(String(input.kind)))throw Error('Choose personal or business.');
  if(input.kind==='personal')return {...DEFAULT_BUSINESS};
  if(!validScope(input.audience)||!validCountry(input.country)||!BUSINESS_CATEGORIES.includes(input.category as BusinessCategory))throw Error('Choose a business category, country and promotion audience.');
  return {kind:'business',name:cleanText(input.name,80,true),category:input.category as BusinessCategory,description:cleanText(input.description,500,true),offer:cleanText(input.offer,500),country:input.country,city:cityName(input.city,true),audience:input.audience};
}
export function normalizePromotionView(input:unknown):PromotionPreference{
  if(!onlyKeys(input,['scope','country','city'])||!validScope(input.scope))throw Error('Choose a valid promotion viewing preference.');
  if(input.scope==='nobody'||input.scope==='worldwide')return {scope:input.scope,country:'',city:''};
  if(!validCountry(input.country))throw Error('Choose a country.');
  return {scope:input.scope,country:input.country,city:input.scope==='city'?cityName(input.city,true):''};
}
export function normalizePromotionQuery(input:unknown,view:PromotionPreference){
  if(!onlyKeys(input,['country','city','category','query','page']))throw Error('Invalid directory search.');
  const country=input.country??'',city=cityName(input.city??''),category=input.category??'',query=cleanText(input.query??'',120),page=input.page??0;
  if(country!==''&&!validCountry(country)||city&&!country||category!==''&&!BUSINESS_CATEGORIES.includes(category as BusinessCategory)||!Number.isSafeInteger(page)||Number(page)<0||Number(page)>10000)throw Error('Invalid directory filter.');
  const effectiveCountry=view.scope==='country'||view.scope==='city'?view.country:country as string;
  const effectiveCity=view.scope==='city'?view.city:city;
  return {country:effectiveCountry,city:effectiveCity,category:category as string,query,page:Number(page)};
}
let displayNames:Intl.DisplayNames|undefined;
try{displayNames=new Intl.DisplayNames(['en'],{type:'region'});}catch{}
export const countryName=(code:string)=>displayNames?.of(code)||code;
export const COUNTRY_OPTIONS=COUNTRY_CODES.map(code=>({code,name:countryName(code)})).sort((a,b)=>a.name.localeCompare(b.name));
