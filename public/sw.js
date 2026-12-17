// Cache only the public offline document. Never persist authenticated requests,
// user data, API responses, app assets or encrypted message traffic in this worker.
const CACHE='paksap-offline-v1';
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.add('/offline.html')).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('paksap-offline-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{if(e.request.mode==='navigate'&&new URL(e.request.url).origin===self.location.origin)e.respondWith(fetch(e.request).catch(()=>caches.match('/offline.html')));});
// Notification clicks focus the app; no message information is sent via push.
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(async tabs=>{
    for(const tab of tabs){if(new URL(tab.url).origin===self.location.origin){await tab.focus();return;}}
    await self.clients.openWindow('/');
  }));
});
