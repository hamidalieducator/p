import React from 'react';
import {Download,Smartphone,Monitor,Laptop} from './PaksapIcons';

const options=[
  {id:'android',label:'Android',kind:'APK / web app',icon:Smartphone},
  {id:'ios',label:'iPhone & iPad',kind:'Home-screen app',icon:Smartphone},
  {id:'windows',label:'Windows',kind:'Desktop ZIP',icon:Monitor},
  {id:'macos',label:'macOS',kind:'Install web app',icon:Laptop},
  {id:'linux',label:'Linux',kind:'Install web app',icon:Monitor},
  {id:'chromeos',label:'Chromebook',kind:'Install web app',icon:Laptop},
  {id:'web',label:'Web browser',kind:'No installation',icon:Monitor},
] as const;

/** Every device sees the same platform choices, including installed clients. */
export function AppDownloads(){
  return <section aria-label="Download PAKSAP for all devices" className="w-full min-w-0 rounded-2xl border border-[var(--ps-line)] bg-[var(--ps-surface)] p-3 sm:p-4 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--ps-text)]"><Download size={19} className="shrink-0 text-[var(--ps-accent)]"/> Download PAKSAP</h2>
      <a href="/downloads.html" className="text-sm font-semibold text-[var(--ps-accent)] underline-offset-4 hover:underline">All downloads</a>
    </div>
    <div className="grid grid-cols-2 min-[420px]:grid-cols-3 gap-2">
      {options.map(({id,label,kind,icon:Icon})=><a key={id} data-download-platform={id} href={'/downloads.html#'+id} className="min-w-0 min-h-14 rounded-xl border border-[var(--ps-line)] bg-[var(--ps-control)] px-2.5 py-2 flex items-center gap-2 hover:border-[var(--ps-accent-line)] hover:bg-[var(--ps-raised)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ps-accent)]">
        <Icon aria-hidden="true" size={19} className="shrink-0 text-[var(--ps-accent)]"/>
        <span className="min-w-0"><span className="block text-sm font-semibold text-[var(--ps-text)] break-words">{label}</span><span className="block text-[11px] text-[var(--ps-muted)] leading-snug">{kind}</span></span>
      </a>)}
    </div>
  </section>;
}
