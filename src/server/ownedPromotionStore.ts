import type {DatabaseSync,SQLInputValue} from 'node:sqlite';
import {AccountError} from './ownedAccountStore.ts';
import {DEFAULT_PROMOTION_SETTINGS,normalizeBusiness,normalizePromotionView,normalizePromotionQuery,locationKey,type PromotionSettings,type PromotionResults,type BusinessListing,type BusinessProfile} from '../services/promotionDirectory.ts';
import {evaluateMessageSafety} from '../services/messageSafety.ts';

const PAGE_SIZE=24;
const checked=<T>(fn:()=>T):T=>{try{return fn();}catch(err){throw new AccountError(400,err instanceof Error?err.message:'Invalid promotion settings.');}};

/** Only opt-in business listing details and private search preferences live here.
 * Business descriptions are public advertisements, never private chat data.
 * Contacts, credentials, device keys and personal profiles are never enumerated. */
export class OwnedPromotionStore{
  constructor(private db:DatabaseSync,private liveOnly=false){
    db.exec(`CREATE TABLE IF NOT EXISTS account_promotions(
      uid TEXT PRIMARY KEY REFERENCES accounts(uid) ON DELETE CASCADE,
      business TEXT NOT NULL, view_preference TEXT NOT NULL,
      country TEXT NOT NULL DEFAULT '', city_key TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT 'nobody',
      search_key TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS account_promotions_location ON account_promotions(country, city_key, category, audience);
    CREATE INDEX IF NOT EXISTS account_promotions_visible ON account_promotions(audience, uid);`);
  }
  own(uid:string):PromotionSettings{
    const row=this.db.prepare('SELECT business,view_preference FROM account_promotions WHERE uid=?').get(uid);
    if(!row)return {...DEFAULT_PROMOTION_SETTINGS,business:{...DEFAULT_PROMOTION_SETTINGS.business},view:{...DEFAULT_PROMOTION_SETTINGS.view}};
    return {business:JSON.parse(String(row.business)),view:JSON.parse(String(row.view_preference))};
  }
  update(uid:string,input:unknown):PromotionSettings{
    if(!input||typeof input!=='object'||Array.isArray(input)||!Object.keys(input).length||Object.keys(input).some(k=>!['business','view'].includes(k)))throw new AccountError(400,'Unsupported promotion setting.');
    if(!this.db.prepare('SELECT 1 FROM account_profiles WHERE uid=?').get(uid))throw new AccountError(409,'Set up your PAKSAP profile first.');
    const body=input as Partial<PromotionSettings>,previous=this.own(uid);
    const business=body.business===undefined?previous.business:checked(()=>normalizeBusiness(body.business));
    const view=body.view===undefined?previous.view:checked(()=>normalizePromotionView(body.view));
    if(business.kind==='business'&&[business.name,business.description,business.offer].some(t=>t&&evaluateMessageSafety(t)!=='allow'))throw new AccountError(400,'The listing could not pass the safety check.');
    this.db.prepare(`INSERT INTO account_promotions(uid,business,view_preference,country,city_key,category,audience,search_key) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(uid) DO UPDATE SET business=excluded.business,view_preference=excluded.view_preference,country=excluded.country,city_key=excluded.city_key,category=excluded.category,audience=excluded.audience,search_key=excluded.search_key`)
      .run(uid,JSON.stringify(business),JSON.stringify(view),business.country,locationKey(business.city),business.category,business.audience,locationKey([business.name,business.category,business.description,business.offer,business.city].join(' ')));
    return {business,view};
  }
  search(uid:string,input:unknown):PromotionResults{
    const view=this.own(uid).view,q=checked(()=>normalizePromotionQuery(input,view));
    if(view.scope==='nobody')return {listings:[],cities:[],nextPage:null};
    // Audience targets the explicitly selected search area, not IP or GPS.
    // A city-only business cannot be enumerated from a worldwide/country search.
    const base='p.uid<>? AND p.audience<>\'nobody\'';
    const rules=[base,...(this.liveOnly?['EXISTS (SELECT 1 FROM online_directory online WHERE online.uid=p.uid)']:[]),"(p.audience='worldwide' OR (p.audience='country' AND p.country=? AND ?<>'') OR (p.audience='city' AND p.country=? AND p.city_key=? AND ?<>''))"];
    const cityKey=locationKey(q.city),params:SQLInputValue[]=[uid,q.country,q.country,q.country,cityKey,cityKey];
    if(q.country){rules.push('p.country=?');params.push(q.country);}
    if(q.city){rules.push('p.city_key=?');params.push(cityKey);}
    if(q.category){rules.push('p.category=?');params.push(q.category);}
    if(q.query){rules.push('instr(p.search_key,?)>0');params.push(locationKey(q.query));}
    const rows=this.db.prepare(`SELECT p.uid,p.business,a.code FROM account_promotions p JOIN account_profiles a ON a.uid=p.uid
      WHERE ${rules.join(' AND ')} ORDER BY p.search_key,p.uid LIMIT ? OFFSET ?`).all(...params,PAGE_SIZE+1,q.page*PAGE_SIZE);
    const listings=rows.slice(0,PAGE_SIZE).map(row=>{
      const b=JSON.parse(String(row.business)) as BusinessProfile;
      return {uid:String(row.uid),code:String(row.code),name:b.name,category:b.category,description:b.description,offer:b.offer,country:b.country,city:b.city} as BusinessListing;
    });
    // City suggestions contain place names only, not business records or
    // contact codes. Never include an unpublished listing's location.
    const cities=q.country?(view.scope==='city'?[view.city]:this.db.prepare(`SELECT json_extract(business,'$.city') AS city FROM account_promotions
      WHERE uid<>? AND audience<>'nobody' AND country=? ${this.liveOnly?'AND EXISTS (SELECT 1 FROM online_directory online WHERE online.uid=account_promotions.uid)':''} GROUP BY city_key ORDER BY city_key LIMIT 200`).all(uid,q.country).map(row=>String(row.city))):[];
    return {listings,cities,nextPage:rows.length>PAGE_SIZE&&q.page<10000?q.page+1:null};
  }
}
