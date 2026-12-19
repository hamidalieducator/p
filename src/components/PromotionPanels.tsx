import {useEffect,useId,useRef,useState} from 'react';
import {Store,Search,ShieldAlert,MapPin,ChevronDown,MessageCircle} from 'lucide-react';
import type {Promotions} from '../hooks/usePromotions';
import {BUSINESS_CATEGORIES,COUNTRY_OPTIONS,countryName,normalizeBusiness,normalizePromotionView,DEFAULT_BUSINESS,DEFAULT_PROMOTION_VIEW,PROMOTION_DISCLAIMER,type BusinessProfile,type PromotionPreference,type PromotionScope,type PromotionQuery,type PromotionResults,type BusinessListing} from '../services/promotionDirectory';

const input='ps-status-input min-h-11';
const label='grid gap-1 text-sm font-medium min-w-0';
const audienceLabels:Record<PromotionScope,string>={worldwide:'Worldwide',country:'My business country only',city:'My business city only',nobody:'No one (private)'};
const viewLabels:Record<PromotionScope,string>={worldwide:'Worldwide / any country',country:'One country',city:'One city in a country',nobody:'No promotions'};
const message=(error:unknown)=>error instanceof Error?error.message:'Something went wrong. Please try again.';
function CountryField({value,onChange,disabled=false,labelText='Country',all=false}:{value:string;onChange:(v:string)=>void;disabled?:boolean;labelText?:string;all?:boolean}){
  const id=useId(),[draft,setDraft]=useState(value?countryName(value):''),editing=useRef(false);
  useEffect(()=>{if(!editing.current)setDraft(value?countryName(value):'');},[value]);
  return <label className={label}>{labelText}<input className={input} aria-label={labelText} list={id} value={draft} maxLength={80} disabled={disabled} placeholder={all?'All countries':'Search for a country'} onChange={e=>{
    editing.current=true;const v=e.currentTarget.value;setDraft(v);
    const match=COUNTRY_OPTIONS.find(x=>x.name.toLowerCase()===v.trim().toLowerCase()||x.code===v.trim().toUpperCase());
    onChange(match?.code||'');
  }} onBlur={()=>{editing.current=false;setDraft(value?countryName(value):'');}} autoComplete="off"/><datalist id={id}>{COUNTRY_OPTIONS.map(option=><option key={option.code} value={option.name}/>)}</datalist></label>;
}
function CityField({value,onChange,disabled=false,cities=[],labelText='City'}:{value:string;onChange:(v:string)=>void;disabled?:boolean;cities?:string[];labelText?:string}){
  const id=useId();
  return <label className={label}>{labelText}<input aria-label={labelText} value={value} onChange={e=>onChange(e.currentTarget.value)} className={input} list={id} maxLength={80} disabled={disabled} placeholder="Search or enter a city" autoComplete="off"/><datalist id={id}>{cities.map(city=><option key={city} value={city}/>)}</datalist></label>;
}
function Availability({promotions}:{promotions:Promotions}){
  if(promotions.settings)return null;
  return <div className="text-sm text-[var(--ps-muted)]">{promotions.loading?'Loading promotion settings…':promotions.error||'Connect to the internet to manage business preferences.'}{promotions.available&&!promotions.loading&&<button type="button" className="ps-social-secondary mt-2" onClick={()=>void promotions.refresh()}>Retry</button>}</div>;
}
export function BusinessProfileSettings({promotions}:{promotions:Promotions}){
  const [draft,setDraft]=useState<BusinessProfile>(DEFAULT_BUSINESS),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  useEffect(()=>{setDraft(promotions.settings?.business||DEFAULT_BUSINESS);if(!promotions.settings)setNotice('');},[promotions.settings?.business]);
  const patch=(updates:Partial<BusinessProfile>)=>setDraft(old=>({...old,...updates}));
  const save=async()=>{
    setBusy(true);setNotice('');
    try{const business=normalizeBusiness(draft);await promotions.save({business});setNotice(business.audience==='nobody'?'Profile saved privately. No promotion is published.':'Your business listing is published.');}
    catch(error){setNotice(message(error));}finally{setBusy(false);}
  };
  const business=promotions.settings?.business;
  return <section className="grid gap-3 pt-4 border-t border-[var(--ps-line)]" aria-label="Business profile">
    <div className="ps-social-heading"><Store size={22}/><div><h3 className="font-semibold">Account use</h3><p className="text-xs text-[var(--ps-muted)]">Personal or business</p></div></div>
    <Availability promotions={promotions}/>
    {business&&<form className="grid gap-3" onSubmit={e=>{e.preventDefault();void save();}}>
      <label className={label}>I use PAKSAP for<select aria-label="Account use" className={input} value={draft.kind} disabled={busy||!promotions.available} onChange={e=>patch({kind:e.currentTarget.value as BusinessProfile['kind'],...(e.currentTarget.value==='personal'?{audience:'nobody'}:{})})}><option value="personal">Personal</option><option value="business">Business</option></select></label>
      {draft.kind==='business'&&<>
        <label className={label}>Business name<input aria-label="Business name" disabled={busy||!promotions.available} className={input} value={draft.name} maxLength={80} onChange={e=>patch({name:e.currentTarget.value})} required/></label>
        <label className={label}>Business category<select aria-label="Business category" disabled={busy||!promotions.available} className={input} value={draft.category} onChange={e=>patch({category:e.currentTarget.value as BusinessProfile['category']})} required><option value="">Select a category</option>{BUSINESS_CATEGORIES.map(c=><option key={c}>{c}</option>)}</select></label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2"><CountryField labelText="Business country" disabled={busy||!promotions.available} value={draft.country} onChange={country=>patch({country})}/><CityField labelText="Business city" disabled={busy||!promotions.available} value={draft.city} onChange={city=>patch({city})}/></div>
        <label className={label}>What does your business do?<textarea aria-label="Business description" disabled={busy||!promotions.available} className={input} rows={3} maxLength={500} value={draft.description} onChange={e=>patch({description:e.currentTarget.value})} required/></label>
        <label className={label}>Promotion or special offer (optional)<textarea aria-label="Promotion offer" disabled={busy||!promotions.available} className={input} rows={2} maxLength={500} value={draft.offer} onChange={e=>patch({offer:e.currentTarget.value})}/></label>
        <label className={label}>Where should my listing appear?<select aria-label="Promotion publishing privacy" disabled={busy||!promotions.available} className={input} value={draft.audience} onChange={e=>patch({audience:e.currentTarget.value as PromotionScope})}>{Object.entries(audienceLabels).map(([key,text])=><option key={key} value={key}>{text}</option>)}</select></label>
        <p className="text-xs text-[var(--ps-muted)]">A published listing shares the business name, description, offer, country, city and your PAKSAP contact code with eligible signed-in searchers. Country and city restrictions refer to the search area, not verified viewer residency. No precise location or private address is required.</p>
        <p className="text-xs text-[var(--ps-muted)]">{PROMOTION_DISCLAIMER}</p>
      </>}
      <button type="submit" className="ps-social-primary justify-self-start" disabled={busy||!promotions.available}>{busy?'Saving…':'Save account use & promotion'}</button>
      {notice&&<p role="status" className="text-xs text-[var(--ps-accent)]">{notice}</p>}
    </form>}
  </section>;
}
export function PromotionPrivacySettings({promotions}:{promotions:Promotions}){
  const [draft,setDraft]=useState<PromotionPreference>(DEFAULT_PROMOTION_VIEW),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  useEffect(()=>{setDraft(promotions.settings?.view||DEFAULT_PROMOTION_VIEW);if(!promotions.settings)setNotice('');},[promotions.settings?.view]);
  const patch=(updates:Partial<PromotionPreference>)=>setDraft(prev=>({...prev,...updates}));
  const save=async()=>{
    setBusy(true);setNotice('');
    try{await promotions.save({view:normalizePromotionView(draft)});setNotice('Promotion viewing preference saved.');}
    catch(error){setNotice(message(error));}finally{setBusy(false);}
  };
  return <section className="ps-social-card" aria-label="Promotion privacy">
    <div className="ps-social-heading"><ShieldAlert size={21}/><div><h3>Promotion privacy</h3><p>Choose which promotions to see.</p></div></div>
    <Availability promotions={promotions}/>
    {promotions.settings&&<form className="grid gap-3" onSubmit={e=>{e.preventDefault();void save();}}>
      <label className={label}>Show promotions from<select aria-label="Promotion viewing privacy" className={input} value={draft.scope} onChange={e=>patch({scope:e.currentTarget.value as PromotionScope})} disabled={busy||!promotions.available}>{Object.entries(viewLabels).map(([key,text])=><option key={key} value={key}>{text}</option>)}</select></label>
      {(draft.scope==='country'||draft.scope==='city')&&<CountryField labelText="Promotion preference country" disabled={busy||!promotions.available} value={draft.country} onChange={country=>patch({country,city:''})}/>}
      {draft.scope==='city'&&<CityField labelText="Promotion preference city" disabled={busy||!promotions.available} value={draft.city} onChange={city=>patch({city})}/>}
      <button type="submit" className="ps-social-secondary justify-self-start" disabled={busy||!promotions.available}>{busy?'Saving…':'Save promotion preference'}</button>
      {notice&&<p role="status" className="text-xs text-[var(--ps-accent)]">{notice}</p>}
    </form>}
  </section>;
}
export function PromotionDirectory({promotions,blocked,onContact,onProfile}:{promotions:Promotions;blocked:Set<string>;onContact:(listing:BusinessListing)=>Promise<{ok:boolean;error?:string}>;onProfile:()=>void}){
  const [open,setOpen]=useState(false),[country,setCountry]=useState(''),[city,setCity]=useState(''),[category,setCategory]=useState(''),[query,setQuery]=useState('');
  const [cities,setCities]=useState<string[]>([]);
  const [results,setResults]=useState<PromotionResults>(),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[contacting,setContacting]=useState('');
  const lastSearch=useRef<PromotionQuery|undefined>(undefined),generation=useRef(0);
  const view=promotions.settings?.view;
  const countryLocked=view?.scope==='country'||view?.scope==='city',cityLocked=view?.scope==='city';
  useEffect(()=>{generation.current++;setResults(undefined);setBusy(false);setNotice('');setCountry(countryLocked?view!.country:'');setCity(cityLocked?view!.city:'');setCategory('');setQuery('');setCities([]);},[view?.scope,view?.country,view?.city,promotions.available]);
  useEffect(()=>()=>{generation.current++;},[]);
  const run=async(search:PromotionQuery,append=false)=>{
    const serial=++generation.current;setBusy(true);setNotice('');
    if(!append)setResults(undefined);
    try{const next=await promotions.search(search);if(serial!==generation.current)return;setCities(next.cities);setResults(prev=>append&&prev?{...next,listings:[...prev.listings,...next.listings]}:next);lastSearch.current=search;}
    catch(error){if(serial===generation.current)setNotice(message(error));}
    finally{if(serial===generation.current)setBusy(false);}
  };
  const currentQuery=()=>({country,city:country?city:'',category,query,page:0});
  const clear=()=>{generation.current++;setBusy(false);setResults(undefined);setNotice('');};
  const selectCountry=(next:string)=>{if(next===country)return;clear();setCities([]);setCountry(next);setCity('');if(next)void run({country:next,city:'',category,query,page:0});};
  const listings=results?.listings.filter(item=>!blocked.has(item.uid))||[];
  return <section className="ps-social-card" aria-label="Promotion">
    <button className="flex items-center justify-between gap-3 text-left w-full min-h-11" type="button" aria-expanded={open} onClick={()=>{setOpen(v=>!v);if(!open&&view&&view.scope!=='nobody'&&promotions.available&&!results)void run(currentQuery());}}>
      <div className="flex gap-3 items-center"><Store size={24} className="text-[var(--ps-accent)] shrink-0"/><div><h2 className="font-bold text-lg">Promotion</h2><p className="text-xs text-[var(--ps-muted)]">Find businesses and offers by country, city and category.</p></div></div><ChevronDown size={20} className={'shrink-0 '+(open?'rotate-180':'')}/>
    </button>
    {open&&<>
      <PromotionPrivacySettings promotions={promotions}/>
      <button type="button" className="ps-social-secondary justify-self-start" onClick={onProfile}>Manage my business profile & listing</button>
      <div className="flex items-start gap-2 text-xs rounded-xl border border-[var(--ps-line)] p-3 text-[var(--ps-muted)]"><ShieldAlert size={19} className="shrink-0 text-[var(--ps-danger)]"/><p>{PROMOTION_DISCLAIMER}</p></div>
      {view?.scope==='nobody'?<p className="text-sm text-[var(--ps-muted)]">Promotions are off. Choose a viewing preference to browse.</p>:view&&<>
        <form className="grid gap-3" onSubmit={e=>{e.preventDefault();void run(currentQuery());}}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2"><CountryField labelText="Search country" all value={country} disabled={countryLocked} onChange={selectCountry}/><CityField labelText="Search city" value={city} disabled={!country||cityLocked} cities={cities} onChange={next=>{setCity(next);clear();}}/></div>
          <label className={label}>Category<select aria-label="Search business category" className={input} value={category} onChange={e=>{setCategory(e.currentTarget.value);clear();}}><option value="">All categories</option>{BUSINESS_CATEGORIES.map(c=><option key={c}>{c}</option>)}</select></label>
          <label className={label}>Business or offer<input aria-label="Search businesses" className={input} placeholder="Search names, services, products…" value={query} maxLength={120} onChange={e=>{setQuery(e.currentTarget.value);clear();}}/></label>
          <button type="submit" className="ps-social-primary" disabled={!promotions.available||busy}><Search size={18}/>{busy?'Searching…':'Search businesses'}</button>
        </form>
        {notice&&<p role="status" className="text-sm text-[var(--ps-danger)]">{notice}</p>}
        {results&&(!listings.length?<p className="text-sm text-[var(--ps-muted)]">No listed businesses match the selected area and filters.</p>:<div className="grid gap-3" aria-label="Promotion results">{listings.map(item=><article key={item.uid} className="rounded-xl border border-[var(--ps-line)] bg-[var(--ps-control)] p-3 grid gap-2 min-w-0">
          <div><h3 className="font-bold text-base break-words">{item.name}</h3><p className="text-xs text-[var(--ps-muted)]">{item.category}</p></div>
          <p className="text-xs flex items-center gap-1 text-[var(--ps-secondary)]"><MapPin size={14} className="shrink-0"/>{item.city}, {countryName(item.country)}</p>
          <p className="text-sm whitespace-pre-wrap break-words">{item.description}</p>{item.offer&&<p className="rounded-lg border border-[var(--ps-line)] p-2 text-sm break-words"><strong>Promotion:</strong> {item.offer}</p>}
          <p className="text-xs break-all text-[var(--ps-muted)]">PAKSAP ID: {item.code}</p>
          <button type="button" className="ps-social-secondary justify-self-start" disabled={!promotions.available||!!contacting} onClick={async()=>{setContacting(item.uid);setNotice('');try{const result=await onContact(item);if(!result.ok)setNotice(result.error||'Could not open chat.');}catch(e){setNotice(message(e));}finally{setContacting('');}}}><MessageCircle size={17}/>{contacting===item.uid?'Opening…':'Contact business'}</button>
        </article>)}</div>)}
        {results?.nextPage!==null&&results?.nextPage!==undefined&&<button type="button" disabled={busy} className="ps-social-secondary" onClick={()=>void run({...lastSearch.current,page:results.nextPage!},true)}>Load more businesses</button>}
      </>}
    </>}
  </section>;
}
