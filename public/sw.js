// Cache only the public offline document. Never persist authenticated requests,
// user data, API responses, app assets or encrypted message traffic in this worker.
const CACHE='paksap-offline-v1';
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.add('/offline.html')).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('paksap-offline-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
// Transferred streams are ephemeral and created only when a user presses
// Download. No decrypted attachment is saved in CacheStorage or sent upstream.
const localDownloads=new Map();
const downloadPrefix='/__paksap_download/';
self.addEventListener('message',e=>{
  const m=e.data;
  if(m?.type!=='paksap:local-download')return;
  const port=e.ports[0];
  const ok=Boolean(port&&e.source?.id&&/^[a-f0-9]{32}$/.test(m.token)&&typeof m.name==='string'&&m.name.length>0&&m.name.length<=255&&Number.isSafeInteger(m.size)&&m.size>0&&m.size<=5*1024**3&&m.stream instanceof ReadableStream&&!localDownloads.has(m.token)&&localDownloads.size<8);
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
  if(e.request.mode==='navigate')e.respondWith(fetch(e.request).catch(()=>caches.match('/offline.html')));
});
// Notification clicks focus the app; no message information is sent via push.
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(async tabs=>{
    for(const tab of tabs){if(new URL(tab.url).origin===self.location.origin){await tab.focus();return;}}
    await self.clients.openWindow('/');
  }));
});
