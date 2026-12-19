// Production-bundle offline browser regression, with synthetic accounts.
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createServer as createViteServer} from 'vite';
import WebSocket from 'ws';
import express from 'express';
import {resolve} from 'node:path';
const chrome=(process.env.CHROME_BIN?[process.env.CHROME_BIN]:['google-chrome','chromium','chromium-browser']).find(c=>spawnSync(c,['--version'],{stdio:'ignore',timeout:20000}).status===0);
if(!chrome)throw Error('Chromium is required for social UI verification.');
const tmp=mkdtempSync(join(tmpdir(),'paksap-social-'));let server,wss,store,vite;
const browsers=[];const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,timeout=30000){const end=Date.now()+timeout;while(Date.now()<end){try{const v=await fn();if(v)return v}catch{}await sleep(200);}throw Error('Timed out: '+label);}
function check(ok,label){if(!ok)throw Error(label);console.log(label+': PASS');}
async function launch(name,lat,lon){
 const profile=join(tmp,name),proc=spawn(chrome,['--headless=new','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--disable-dev-shm-usage','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,...(process.env.PAKSAP_TEST_MAP_PROXY?['--proxy-server='+process.env.PAKSAP_TEST_MAP_PROXY,'--proxy-bypass-list=localhost;127.0.0.1']:[]),...(process.getuid?.()===0?['--no-sandbox']:[]),'about:blank'],{stdio:'ignore'});
 const entry={proc};browsers.push(entry);
 const port=await until(()=>readFileSync(join(profile,'DevToolsActivePort'),'utf8').split('\n')[0],name+' browser ready');
 const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();const socket=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);entry.socket=socket;await once(socket,'open');
 let id=0;const pending=new Map();socket.on('message',raw=>{const m=JSON.parse(raw.toString()),fn=pending.get(m.id);if(fn){pending.delete(m.id);fn(m)}});
 const send=(method,params={})=>new Promise((resolve,reject)=>{const key=++id,timer=setTimeout(()=>{pending.delete(key);reject(Error(method+' timed out'))},30000);pending.set(key,m=>{clearTimeout(timer);m.error?reject(Error(m.error.message)):resolve(m.result)});socket.send(JSON.stringify({id:key,method,params}));});
 const evalIn=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 await send('Page.enable');
 // This fixture deliberately exercises encrypted online-only fallback and its
 // throttled resumable file transfer. Native WebRTC has separate tests.
 await send('Page.addScriptToEvaluateOnNewDocument',{source:'Object.defineProperty(window, "RTCPeerConnection", {value:undefined, configurable:true});'});
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});
 await send('Emulation.setGeolocationOverride',{latitude:lat,longitude:lon,accuracy:12});
 return {send,eval:evalIn};
}
const click=(b,selector)=>b.eval(`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.getClientRects().length);if(!e)throw Error('missing '+${JSON.stringify(selector)});e.click();return true})()`);
const textClick=(b,text,within='document')=>b.eval(`(()=>{const e=[...${within}.querySelectorAll('button')].find(e=>e.getClientRects().length&&e.textContent.trim()===${JSON.stringify(text)});if(!e)throw Error('Missing button '+${JSON.stringify(text)});e.click();return true})()`);
async function reload(b,ignoreCache=false){const before=await b.eval('performance.timeOrigin');await b.send('Page.reload',{ignoreCache});await until(()=>b.eval(`performance.timeOrigin!==${before}&&!!document.querySelector(".paksap-workspace-header")`),'new signed-in document');}
const has=(b,text)=>b.eval(`document.body.textContent.includes(${JSON.stringify(text)})`);
try {
 process.env.NODE_ENV='test';process.env.PAKSAP_OWNED_ONLY='1';process.env.PAKSAP_COUNTER_DB=join(tmp,'counter.sqlite');process.env.PAKSAP_ID_ISSUER_SECRET='browser-test-fixture-only-issuer-secret-1234';process.env.PAKSAP_PAIRING_DB=join(tmp,'pairing.sqlite');
 const {createPaksapApp}=await import('../server.ts');const app=await createPaksapApp();({server,wss,accountStore:store}=app);
 app.app.get('/',(_req,res)=>res.sendFile(resolve('dist/index.html')));app.app.use(express.static(resolve('dist'),{index:false}));
 vite=await createViteServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'spa'});app.app.use(vite.middlewares);server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
 const [a,b]=await Promise.all([launch('alpha',33.565,73.01),launch('beta',33.577,73.025)]);
 for(const browser of [a,b]){
   await browser.send('Browser.grantPermissions',{origin,permissions:['geolocation']});
   await browser.send('Page.navigate',{url:origin+'/tests/browser-device-outbox.html'});await until(()=>browser.eval('typeof window.queueTest==="function"'),'fixture');
 }
 async function register(browser,username,displayName){
   return browser.eval(`(async()=>{const a=await import('/src/services/ownedAccountClient.ts'),k=await import('/src/crypto/paksapCrypto.ts');const user=await a.authenticateOwned({username:${JSON.stringify(username)},displayName:${JSON.stringify(displayName)},password:'Social test fixture passphrase 2026'},true);const keys=await a.loadOwnedIdentity(user.uid);const profile=await a.publishOwnedProfile(user,keys);return profile;})()`);
 }
 const [ap,bp]=await Promise.all([register(a,'social_alpha','Alpha Fixture'),register(b,'social_beta','Beta Fixture')]);
 check(BigInt(ap.accountNumber)!==BigInt(bp.accountNumber),'Unique sequential allocation for two accounts');
 async function seed(browser,peer){
   await browser.eval(`(async()=>{const a=await import('/src/services/ownedAccountClient.ts'),u=await a.restoreOwnedUser(),p= ${JSON.stringify(peer)};await a.mutateOwnedWorkspace(u,w=>({...w,contacts:[{id:p.uid,ownerId:u.uid,contactUid:p.uid,alias:p.displayName,paksapCode:p.paksapCode,verifiedFingerprint:p.keyFingerprint,isVerified:true,isMuted:false,identityKeyPub:p.identityKeyPub,ecdhKeyPub:p.ecdhKeyPub,privacyLastSeen:'contacts'}]}));})()`);
 }
 await Promise.all([seed(a,bp),seed(b,ap)]);
 for(const browser of [a,b]){
   await browser.send('Network.enable');
   await browser.send('Page.navigate',{url:origin+'/'});
   await until(()=>browser.eval('!!document.querySelector(".paksap-workspace-header")'),'production workspace');
   if(await browser.eval('!!document.querySelector(".paksap-startup-permissions[open]")'))await click(browser,'.paksap-permission-continue');
   await until(()=>browser.eval('!!navigator.serviceWorker.controller'),'complete production offline shell');
   await until(()=>browser.eval('!document.querySelector(".paksap-startup-permissions")'),'permissions dismissed');
 }
 check(await a.eval(`(async()=>{const names=await caches.keys();const keys=await Promise.all(names.filter(n=>n.startsWith('paksap-shell-')).map(async n=>(await (await caches.open(n)).keys()).map(r=>new URL(r.url).pathname)));const paths=keys.flat();return paths.includes('/index.html')&&paths.includes('/manifest.webmanifest')&&paths.some(p=>p.includes('SettingsView'))&&paths.some(p=>p.includes('AuthGate'))&&paths.every(p=>!p.startsWith('/api/')&&!p.includes('__paksap_download'));})()`),'Entire shell and lazy screens cached; no private API entries');
 await click(a,'[data-nav=updates]');await click(b,'[data-nav=updates]');
 await a.eval(`(()=>{let el=document.querySelector('[aria-label="Write your update"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Offline saved update fixture');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await a.eval(`(()=>{const input=document.querySelector('.ps-updates-page input[type=file]'),transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array([1,3,5,7,9])],'offline-sample.bin',{type:'application/octet-stream'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
 await textClick(a,'Publish update');await until(()=>has(b,'Offline saved update fixture'),'remote cached update',45000);
 await until(()=>has(b,'Original file saved privately in Paksap'),'fully cached original file',45000);
 check(true,'Online contact update delivered and stored');
 await click(b,'[data-nav=chats]');
 const peerClick=browser=>browser.eval(`(()=>{const e=[...document.querySelectorAll('button')].find(e=>e.getClientRects().length&&e.textContent.includes('Alpha Fixture')&&!e.textContent.includes('Beta Fixture'));if(!e)throw Error('no contact');e.click();return true})()`);
 await until(()=>peerClick(b),'open cached contact');
 await until(()=>b.eval('!!document.querySelector(\'[aria-label="Type a message"]\')'),'composer');
 const typeMessage=(browser,text)=>browser.eval(`(()=>{const input=document.querySelector('[aria-label="Type a message"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(text)});input.dispatchEvent(new Event('input',{bubbles:true}));input.form.requestSubmit();})()`);
 await typeMessage(b,'Saved before offline fixture');await until(()=>has(b,'Saved before offline fixture'),'saved online chat');
 await b.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
 await until(()=>b.eval('navigator.onLine===false'),'browser offline');
 await reload(b);
 await until(()=>b.eval('navigator.onLine===false&&!!document.querySelector(".paksap-workspace-header")'),'signed-in full workspace reload with no internet');
 await until(()=>has(b,'Offline · saved data'),'offline notice');
 check(true,'Reopened full authenticated workspace completely offline');
 await click(b,'[data-nav=updates]');await until(()=>has(b,'Offline saved update fixture'),'cached update after offline reload');check(true,'Previously received update available offline');
 await b.eval(`(()=>{window.paksapExport={bytes:[],name:'',closed:false};window.showSaveFilePicker=async opts=>{window.paksapExport.name=opts.suggestedName;return{createWritable:async()=>({write:async bytes=>{window.paksapExport.bytes.push(...new Uint8Array(bytes));},close:async()=>{window.paksapExport.closed=true;}})}};return true;})()`);
 await textClick(b,'Save to device');await until(()=>b.eval('window.paksapExport.closed'),'offline file export');
 check(await b.eval('window.paksapExport.name==="offline-sample.bin"&&window.paksapExport.bytes.join(",")==="1,3,5,7,9"'),'Previously received file decrypted and exported offline exactly');

 await click(b,'[data-nav=settings]');await until(()=>has(b,'Settings'),'open unvisited lazy settings screen');check(true,'Previously unvisited lazy settings screen loads offline');
 await click(b,'[data-nav=chats]');await until(()=>peerClick(b),'cached contact after reload');
 await until(()=>has(b,'Saved before offline fixture'),'saved chat history offline');check(true,'Encrypted saved conversation available offline');
 await typeMessage(b,'Queued without internet fixture');await until(()=>has(b,'Queued without internet fixture'),'offline queued message');check(true,'Composed and queued message offline');
 await reload(b);await until(()=>b.eval('!!document.querySelector(".paksap-workspace-header")'),'second offline reopen');
 await until(()=>peerClick(b),'open contact after second offline reload');await until(()=>has(b,'Queued without internet fixture'),'durable offline queue');check(true,'Outbox persisted across offline reload');
 await b.send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
 await until(()=>b.eval('navigator.onLine===true'),'browser online');
 await click(a,'[data-nav=chats]');
 await until(()=>a.eval(`(()=>{const e=[...document.querySelectorAll('button')].find(e=>e.getClientRects().length&&e.textContent.includes('Beta Fixture')&&!e.textContent.includes('Alpha Fixture'));if(!e)return false;e.click();return true})()`),'open recipient');
 await until(()=>has(a,'Queued without internet fixture'),'queued delivery after reconnect',60000);check(true,'Queued message delivered after reconnection');
 const token=await b.eval(`(async()=>{const a=await import('/src/services/ownedAccountClient.ts');return (await a.restoreOwnedUser()).getIdToken();})()`);
 await b.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
 store.revoke(token);
 await b.send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
 await until(()=>b.eval('!document.querySelector(".paksap-workspace-header")&&localStorage.getItem("paksap-offline-owner-v2")===null'),'revoked server session cleared upon reconnection');
 await b.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
 await reload(b);
 await until(()=>b.eval('!document.querySelector(".paksap-workspace-header")&&!!document.getElementById("paksap-account-form")'),'revoked automatic session stays signed out offline');
 check(true,'Revoked automatic session stays signed out; local manual login remains available');
 console.log('Production offline regression: PASS');
}finally{
 for(const entry of browsers){entry.socket?.close();entry.proc.kill('SIGTERM');}
 if(wss){for(const c of wss.clients)c.terminate();await new Promise(r=>wss.close(r));}
 if(vite)await vite.close();if(server?.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}store?.close();rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
