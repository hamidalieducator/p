// Cache only integrity-verified, public build files. Private data stays in
// the encrypted device vault; network APIs and peer traffic are never cached.
/*__PAKSAP_OFFLINE_MANIFEST__*/
const release=typeof RELEASE==='undefined'?{version:'dev',assets:[['/offline.html',null]]}:RELEASE;
const PREFIX='paksap-shell-';
const CACHE=PREFIX+release.version;
const assets=new Set(release.assets.map(([path])=>path));
const staticPath=path=>path==='/'?'/index.html':path;
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
self.addEventListener('install',e=>e.waitUntil((async()=>{
  try{
    const cache=await caches.open(CACHE);
    // A release is usable only when ALL its public assets were saved and verified.
    for(let i=0;i<release.assets.length;i+=8){
      const results=await Promise.allSettled(release.assets.slice(i,i+8).map(async([path,expected])=>{
        const response=await fetch(path,{cache:'reload',credentials:'omit',redirect:'error'});
        if(!response.ok||response.type!=='basic')throw Error('Offline asset unavailable: '+path);
        if(expected&&hex(await crypto.subtle.digest('SHA-256',await response.clone().arrayBuffer()))!==expected)throw Error('Offline asset version mismatch: '+path);
        await cache.put(path,response);
      }));
      if(results.some(r=>r.status==='rejected'))throw Error('Incomplete offline shell');
    }
    await self.skipWaiting();
  }catch(error){await caches.delete(CACHE);throw error;}
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  // Keep old hashed chunks for already-open tabs. Prune old shells when
  // activation occurs without open windows, and remove the legacy placeholder.
  const keys=await caches.keys();
  await Promise.all(keys.filter(k=>k==='paksap-offline-v1'||(!clients.length&&k.startsWith(PREFIX)&&k!==CACHE)).map(k=>caches.delete(k)));
  await self.clients.claim();
})()));
async function shellResponse(request,path){
  const current=await caches.open(CACHE);
  const cached=await current.match(path);
  if(cached)return cached;
  // Previous open tabs can still request their old lazy chunks.
  if(path.startsWith('/assets/')){
    for(const name of (await caches.keys()).reverse()){
      if(!name.startsWith(PREFIX)||name===CACHE)continue;
      const old=await (await caches.open(name)).match(path);
      if(old)return old;
    }
  }
  try{return await fetch(request);}catch{
    if(request.mode==='navigate')return (await current.match('/offline.html'))||Response.error();
    return Response.error();
  }
}
// Transferred streams are ephemeral and created only when a user presses
// Download. No decrypted attachment is saved in CacheStorage or sent upstream.
const localDownloads=new Map();
const downloadPrefix='/__paksap_download/';
self.addEventListener('message',e=>{
  const m=e.data;
  if(m?.type!=='paksap:local-download')return;
  const port=e.ports[0];
  const ok=Boolean(port&&e.source?.id&&/^[a-f0-9]{32}$/.test(m.token)&&typeof m.name==='string'&&m.name.length>0&&m.name.length<=255&&Number.isSafeInteger(m.size)&&m.size>0&&m.size<=2**32*512*1024&&m.stream instanceof ReadableStream&&!localDownloads.has(m.token)&&localDownloads.size<8);
  if(!ok){if(m.stream instanceof ReadableStream)void m.stream.cancel().catch(()=>{});port?.postMessage({ok:false});return;}
  const timer=setTimeout(()=>{const d=localDownloads.get(m.token);if(d){localDownloads.delete(m.token);void d.stream.cancel().catch(()=>{});}},60000);
  localDownloads.set(m.token,{name:m.name,size:m.size,stream:m.stream,clientId:e.source.id,timer});
  port.postMessage({ok:true});
});
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url);
  if(url.origin!==self.location.origin)return;
  if(url.pathname.startsWith(downloadPrefix)){
    const token=url.pathname.slice(downloadPrefix.length),d=localDownloads.get(token);
    if(e.request.method!=='GET'||!d||(e.clientId&&d.clientId!==e.clientId)){
      e.respondWith(new Response('Download unavailable',{status:404,headers:{'Cache-Control':'no-store'}}));return;
    }
    localDownloads.delete(token);clearTimeout(d.timer);
    const name=encodeURIComponent(new TextDecoder().decode(new TextEncoder().encode(d.name))).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
    e.respondWith(new Response(d.stream,{headers:{
      'Content-Type':'application/octet-stream','Content-Length':String(d.size),
      'Content-Disposition':"attachment; filename=attachment; filename*=UTF-8''"+name,
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'
    }}));return;
  }
  if(e.request.method!=='GET')return;
  const path=staticPath(url.pathname);
  if(assets.has(path)||path.startsWith('/assets/'))e.respondWith(shellResponse(e.request,path));
  else if(e.request.mode==='navigate'&&!path.startsWith('/api/')&&!path.startsWith('/__'))e.respondWith(fetch(e.request).catch(async()=> (await (await caches.open(CACHE)).match('/offline.html'))||Response.error()));

});
// Generic call wake-up: no caller identity or private message data is received.
self.addEventListener('push',e=>{
  e.waitUntil((async()=>{
    try{
      const data=e.data?.json();
      if(!['paksap-call','paksap-file','paksap-message'].includes(data?.kind)||!Number.isFinite(data.expiresAt)||data.expiresAt<=Date.now())return;
      if(data.kind==='paksap-call'&&(typeof data.callId!=='string'||!/^call_[a-z0-9-]{1,128}$/i.test(data.callId)))return;
      const tabs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
      if(tabs.some(t=>t.visibilityState==='visible'))return;
      const isCall=data.kind==='paksap-call',isMessage=data.kind==='paksap-message';
      await self.registration.showNotification(isCall?'PAKSAP — Incoming call':isMessage?'PAKSAP — New message':'PAKSAP — File waiting',{body:isCall?'Open PAKSAP to answer if the caller is still waiting.':isMessage?'An encrypted message is waiting. Open PAKSAP to receive it while the sender is connected.':'A contact has an encrypted file queued. Open PAKSAP to receive it while they are connected.',icon:'/paksap-icon-192.png',tag:isCall?'paksap-incoming-call':isMessage?'paksap-messages':'paksap-files-waiting',renotify:true,data:{expiresAt:data.expiresAt}});
    }catch{}
  })());
});
// Notification clicks focus the app.
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(async tabs=>{
    for(const tab of tabs){if(new URL(tab.url).origin===self.location.origin){await tab.focus();return;}}
    await self.clients.openWindow('/');
  }));
});
