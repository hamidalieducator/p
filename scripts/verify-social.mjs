// Isolated two-account browser regression; test coordinates are synthetic.
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createServer as createViteServer} from 'vite';
import WebSocket from 'ws';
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
const has=(b,text)=>b.eval(`document.body.textContent.includes(${JSON.stringify(text)})`);
try {
 process.env.NODE_ENV='test';process.env.PAKSAP_OWNED_ONLY='1';process.env.PAKSAP_ACCOUNT_DB=join(tmp,'accounts.sqlite');process.env.PAKSAP_PAIRING_DB=join(tmp,'pairing.sqlite');
 const {createPaksapApp}=await import('../server.ts');const app=await createPaksapApp();({server,wss,accountStore:store}=app);
 vite=await createViteServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'spa'});app.app.use(vite.middlewares);server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
 const [a,b]=await Promise.all([launch('alpha',33.565,73.01),launch('beta',33.577,73.025)]);
 for(const browser of [a,b]){
   await browser.send('Browser.grantPermissions',{origin,permissions:['geolocation']});
   await browser.send('Page.navigate',{url:origin+'/tests/browser-device-outbox.html'});await until(()=>browser.eval('typeof window.queueTest==="function"'),'fixture');
 }
 async function register(browser,username,displayName){
   return browser.eval(`(async()=>{const a=await import('/src/services/ownedAccountClient.ts'),k=await import('/src/crypto/paksapCrypto.ts');const user=await a.authenticateOwned({username:${JSON.stringify(username)},displayName:${JSON.stringify(displayName)},password:'Social test fixture passphrase 2026'},true);const keys=await k.generateIdentityBundle();await a.saveOwnedIdentity(user.uid,keys);const profile=await a.publishOwnedProfile(user,keys);return profile;})()`);
 }
 const [ap,bp]=await Promise.all([register(a,'social_alpha','Alpha Fixture'),register(b,'social_beta','Beta Fixture')]);
 check(BigInt(ap.accountNumber)!==BigInt(bp.accountNumber),'Unique sequential allocation for two accounts');
 async function seed(browser,peer){
   await browser.eval(`(async()=>{const a=await import('/src/services/ownedAccountClient.ts'),u=await a.restoreOwnedUser(),p= ${JSON.stringify(peer)};await a.mutateOwnedWorkspace(u,w=>({...w,contacts:[{id:p.uid,ownerId:u.uid,contactUid:p.uid,alias:p.displayName,paksapCode:p.paksapCode,verifiedFingerprint:p.keyFingerprint,isVerified:true,isMuted:false,identityKeyPub:p.identityKeyPub,ecdhKeyPub:p.ecdhKeyPub,privacyLastSeen:'contacts'}]}));})()`);
 }
 await Promise.all([seed(a,bp),seed(b,ap)]);
 for(const browser of [a,b]){
   await browser.send('Page.navigate',{url:origin+'/'});await until(()=>browser.eval('!!document.querySelector(".paksap-workspace-header")'),'signed-in workspace');
   const needs=await browser.eval('!!document.querySelector(".paksap-startup-permissions[open]")');if(needs)await click(browser,'.paksap-permission-continue');
   await until(()=>browser.eval('!document.querySelector(".paksap-startup-permissions")'),'permissions dismissed');
   await until(()=>browser.eval(`(async()=>{let a=await import('/src/services/ownedAccountClient.ts'),u=await a.restoreOwnedUser();return await a.getOwnedDeviceAvailability(u)===true;})()`),'authenticated device online');
 }
 for(const width of [280,320,390,768,960,1440]){
   await a.send('Emulation.setDeviceMetricsOverride',{width,height:800,deviceScaleFactor:1,mobile:false});
   await click(a,'[data-nav=updates]');await until(()=>has(a,'My update'),'updates page');
   const good=await a.eval(`(()=>{const page=document.querySelector('.ps-updates-page'),nav=[...document.querySelectorAll('[data-nav]')].filter(n=>n.getClientRects().length);return page.scrollWidth<=page.clientWidth+1&&nav.length===6&&nav.every(n=>n.getBoundingClientRect().right<=innerWidth+1)})()`);
   check(good,'Updates layout at '+width+' px');await click(a,'[data-nav=chats]');
 }
 await a.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});
 if(process.env.PAKSAP_TEST_LOCATION_ONLY!=='1'){
 await click(a,'[data-nav=updates]');await click(b,'[data-nav=updates]');
 await a.eval(`(()=>{let el=document.querySelector('[aria-label="Write your update"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Hello from Alpha!');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await a.eval(`(()=>{const s=document.querySelector('[aria-label="Publish country"]');s.value='PK';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await until(()=>a.eval(`!!document.querySelector('[aria-label="Publish city"]')`),'city field available');
 await a.eval(`(()=>{const el=document.querySelector('[aria-label="Publish city"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'Rawalpindi');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await textClick(a,'Publish update');await until(()=>has(a,'Hello from Alpha!'),'own saved update');await until(()=>has(b,'Hello from Alpha!'),'received update');
 await until(()=>b.eval(`[...document.querySelectorAll('.ps-status-card')].some(e=>e.textContent.includes('Hello from Alpha!')&&e.textContent.includes('Rawalpindi')&&e.textContent.includes('Pakistan'))`),'received area metadata');
 await b.eval(`(()=>{const s=document.querySelector('[aria-label="Browse country"]');s.value='GB';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await textClick(b,'Apply area filter');
 await until(()=>b.eval(`![...document.querySelectorAll('.ps-status-card')].some(e=>e.textContent.includes('Hello from Alpha!'))`),'country filter excludes update');
 await b.eval(`(()=>{const s=document.querySelector('[aria-label="Browse country"]');s.value='PK';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await textClick(b,'Apply area filter');await until(()=>has(b,'Hello from Alpha!'),'matching country restores update');

 check(await b.eval(`(async()=>{const api=await import('/src/services/ownedAccountClient.ts'),h=await import('/src/services/localEncryptedHistory.ts'),u=await api.restoreOwnedUser(),id='owned-vault:social:'+u.uid;const rows=await h.readLocalMessages(id,u.uid);return JSON.stringify(rows).includes('Hello from Alpha!')})()`),'Received update cached on recipient device');
 await b.send('Page.reload',{ignoreCache:true});await until(()=>b.eval('!!document.querySelector(".paksap-workspace-header")'),'recipient reload');
 await click(b,'[data-nav=updates]');await until(()=>has(b,'Hello from Alpha!'),'cached update after reload');console.log('Status persisted across reload: PASS');
 // A real synthetic JPEG exercises preparation, encrypted photo sync, and explicit export.
 await a.eval(`(async()=>{const c=document.createElement('canvas');c.width=90;c.height=60;const ctx=c.getContext('2d');ctx.fillStyle='#0b68be';ctx.fillRect(0,0,90,60);const blob=await new Promise(r=>c.toBlob(r,'image/jpeg'));const input=document.querySelector('.ps-updates-page input[type=file]'),transfer=new DataTransfer();transfer.items.add(new File([blob],'fixture.jpg',{type:'image/jpeg'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
 await textClick(a,'Publish update');await until(()=>b.eval('!!document.querySelector(".ps-status-photo")'),'received JPEG status');
 check(await b.eval('document.querySelector(".ps-status-photo").src.startsWith("data:image/jpeg;base64,")'),'Encrypted photo update received');
 await until(()=>has(b,'Original file saved privately in Paksap'),'JPEG original transfer completed');
 // Intercept the streaming save API, not the compressed thumbnail. Verify the
 // export writes the original selected JPEG bytes through the real decryptor.
 await b.eval(`(()=>{window.paksapExport={size:0,name:'',closed:false};window.showSaveFilePicker=async opts=>{window.paksapExport.name=opts.suggestedName;return{createWritable:async()=>({write:async bytes=>{window.paksapExport.size+=bytes.byteLength;},close:async()=>{window.paksapExport.closed=true;}})}};return true;})()`);
 await textClick(b,'Save to device');await until(()=>b.eval('window.paksapExport.closed'),'JPEG export writer closed');
 check(await b.eval('window.paksapExport.name=== "fixture.jpg" && window.paksapExport.size>0'),'Original photo explicitly exported');
 // Synthetic binary file exceeds the old 20 MB limit. Both browser profiles
 // transfer and persist all bytes. No cloud/object-storage upload is used.
 await a.eval(`(()=>{const data=new Uint8Array(21*1024*1024);data.fill(47);data[0]=31;data[data.length-1]=99;const input=document.querySelector('.ps-updates-page input[type=file]'),transfer=new DataTransfer();transfer.items.add(new File([data],'test-movie.mp4',{type:'video/mp4'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
 await textClick(a,'Publish update');await until(()=>has(a,'test-movie.mp4'),'21 MiB status published',60000);
 await until(()=>has(b,'test-movie.mp4'),'21 MiB status metadata received',60000);
 await until(()=>b.eval(`(()=>{const p=document.querySelector('[aria-label="Status file download progress"]');return !!p&&p.value>0&&p.value<p.max;})()`),'partial status file received',60000);
 // Stop the recipient mid-transfer; the source must recover using the durable
 // prefix after the new browser session reconnects rather than losing bytes.
 await b.send('Page.reload',{ignoreCache:true});await until(()=>b.eval('!!document.querySelector(".paksap-workspace-header")'),'recipient reloaded mid-transfer');await click(b,'[data-nav=updates]');
 await until(()=>has(b,'Original file saved privately in Paksap'),'21 MiB resumed encrypted transfer',150000);
 console.log('Interrupted status transfer resumed: PASS');
 check(await b.eval(`(async()=>{const a=await import('/src/services/ownedAccountClient.ts'),h=await import('/src/services/localEncryptedHistory.ts'),f=await import('/src/services/paksapFileTransfer.ts'),s=await import('/src/services/statusFiles.ts'),u=await a.restoreOwnedUser(),id='owned-vault:social:'+u.uid,rows=await h.readLocalMessages(id,u.uid),[peer,status]=Object.entries(rows[0].payload.statuses).find(([p,v])=>v.attachment?.name==='test-movie.mp4'),m=s.statusLocalManifest(status.attachment,u.uid,peer);let total=0,valid=true;for await(const bytes of f.decryptedFileChunks(m)){for(let i=0;i<bytes.length;i++){const absolute=total+i;if(bytes[i]!== (absolute===0?31:absolute===21*1024*1024-1?99:47))valid=false;}total+=bytes.length;}return total===21*1024*1024&&valid;})()`),'21 MiB recipient bytes match original');
 await b.send('Page.reload',{ignoreCache:true});await until(()=>b.eval('!!document.querySelector(".paksap-workspace-header")'),'recipient reload after large file');await click(b,'[data-nav=updates]');await until(()=>has(b,'Original file saved privately in Paksap'),'Status attachment stays cached after reload');console.log('Large attachment persisted offline: PASS');
 // Tiny self-generated WebM; exercise encrypted transfer and real browser decode.
 await a.eval(`(()=>{const s=document.querySelector('[aria-label="Upload type"]');s.value='reel';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await until(()=>a.eval(`!!document.querySelector('[aria-label="Reel category"]')`),'reel category chooser');
 await a.eval(`(()=>{const s=document.querySelector('[aria-label="Reel category"]');s.value='Education';s.dispatchEvent(new Event('change',{bubbles:true}));const input=document.querySelector('.ps-updates-page input[type=file]'),dt=new DataTransfer(),bytes=Uint8Array.from(atob('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAKyEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggKc7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAj0AAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIntQIpRru4PacgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QHc1lA4JCwgUC6gWCagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAzc3PWY8CLY8WIntQIpRru4PZnyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z1QPPngQCjxoEAAIDwAwCdASpAAGAAAEcIhYWIhYSIAgICdaoD+AIGwSzT6hw4cOHDhw4ZAP7/TRL//FhX8WFfxYV/8WFf/PzO7cX85gCjloEAfQDRAQABEBAAGAAYWC/0AAiP8ACjloEA+gDRAQABEBAAGAAYWC/0AAiP8ACjloEBdwDRAQABEBAAGAAYWC/0AAiP8ACjloEB9ADRAQABEBAAGAAYWC/0AAiP8ACjloECcQDRAQABEBAAGAAYWC/0AAiP8ACjloEC7gDRAQABEBAAGAAYWC/0AAiP8ACjloEDawDRAQABEBAUYABhYL/QACI/wAAcU7trkbuPs4EAt4r3gQHxggGj8IED'),c=>c.charCodeAt(0));dt.items.add(new File([bytes],'synthetic.webm',{type:'video/webm'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await textClick(a,'Publish reel');await until(()=>has(a,'synthetic.webm'),'owner reel published');
 await textClick(b,'▶ Reels');await until(()=>b.eval(`!!document.querySelector('[aria-label="Full-screen reels"]')`),'full-screen reel dialog');
 await textClick(b,'Auto next: On');
 await until(()=>b.eval(`(()=>{const v=document.querySelector('[aria-label="Full-screen reels"] video');return v&&v.readyState>=2&&v.videoWidth>0&&v.src.startsWith('blob:');})()`),'reel decrypted and decoded',60000);
 check(await b.eval(`document.querySelector('[aria-label="Full-screen reels"]').textContent.includes('Education')`),'reel category visible');
 await b.eval(`document.querySelector('[aria-label="Full-screen reels"] video').dispatchEvent(new Event('ended'))`);
 check(await b.eval(`!!document.querySelector('[aria-label="Full-screen reels"] video')`),'manual mode retains current reel at end');
 await textClick(b,'Auto next: Off');await b.eval(`document.querySelector('[aria-label="Full-screen reels"] video').dispatchEvent(new Event('ended'))`);
 await until(()=>b.eval(`!document.querySelector('[aria-label="Full-screen reels"] video')`),'auto next removes consumed video');
 await click(b,'[aria-label="Close reels"]');console.log('Regional status and encrypted reel playback: PASS');

 }
 await click(a,'[data-nav=settings]');await until(()=>a.eval('!!document.querySelector("[aria-label=\\"Live location privacy\\"] [role=switch]")'),'location settings');
 await click(a,'[aria-label="Live location privacy"] [role=switch]');await until(()=>has(a,'Your live profile location'),'own location');
 await click(b,'[data-nav=chats]');await until(()=>b.eval(`[...document.querySelectorAll('button')].some(e=>e.textContent.includes('Alpha Fixture'))`),'contact list');
 await b.eval(`[...document.querySelectorAll('button')].find(e=>e.textContent.includes('Alpha Fixture')).click()`);
 await click(b,'[aria-label="Open contact info"]');await until(()=>has(b,"Alpha Fixture's live profile location"),'peer profile fix');
 console.log('Opt-in live profile location received: PASS');
 check(await b.eval('!document.querySelector("iframe[src*=google]")'),'No map-provider request before opening location');
 await click(b,'.ps-location-card .ps-map-link');await until(()=>b.eval('!!document.querySelector(".ps-google-map-dialog[open] iframe")'),'in-app Google Maps opened');
 check(await b.eval(`(()=>{const frame=document.querySelector('.ps-google-map-dialog iframe'),url=new URL(frame.src);return url.hostname==='www.google.com'&&url.searchParams.get('q')==='33.565000,73.010000'&&url.searchParams.get('output')==='embed'&&!frame.sandbox.contains('allow-top-navigation')})()`),'Google Maps receives only the shared coordinates');
 for(const width of [280,320,390,768,960,1440]){
   await b.send('Emulation.setDeviceMetricsOverride',{width,height:800,deviceScaleFactor:1,mobile:false});
   check(await b.eval(`(()=>{const dialog=document.querySelector('.ps-google-map-dialog'),frame=dialog.querySelector('iframe'),d=dialog.getBoundingClientRect(),f=frame.getBoundingClientRect();return d.left>=0&&d.right<=innerWidth+1&&d.top>=0&&d.bottom<=innerHeight+1&&dialog.scrollWidth<=dialog.clientWidth+1&&f.width>=200&&f.height>=200})()`),'Google Maps responsive dialog '+width+' px');
 }
 await b.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});
 const tree=await b.send('Page.getFrameTree');console.log('Map frame navigation observed:',JSON.stringify(tree.frameTree.childFrames?.map(f=>({url:f.frame.url.startsWith('https://www.google.com/maps')?'Google Maps':f.frame.url.split(':')[0]}))||[]));
 await b.eval(`(function(){window.__mapFrame=document.querySelector('.ps-google-map-dialog iframe');return true})()`);await sleep(6000);
 check(await b.eval(`window.__mapFrame===document.querySelector('.ps-google-map-dialog iframe')`),'Stationary map stays mounted across live clock updates');
 await a.send('Emulation.setGeolocationOverride',{latitude:33.575,longitude:73.018,accuracy:12});
 await until(()=>b.eval(`new URL(document.querySelector('.ps-google-map-dialog iframe').src).searchParams.get('q')==='33.575000,73.018000'`),'moving live location refreshes map',40000);
 console.log('Live Google Maps position updates: PASS');
 await click(a,'[aria-label="Live location privacy"] [role=switch]');await until(()=>b.eval(`!document.body.textContent.includes("Alpha Fixture's live profile location")`),'profile stop removes fix');
 check(await b.eval('!document.querySelector(".ps-google-map-dialog")'),'Revoking sharing closes the map and removes the frame');
 console.log('Profile sharing revocation: PASS');
 await click(b,'[aria-label="Close contact info"]');await click(a,'[data-nav=chats]');
 await a.eval(`[...document.querySelectorAll('button')].find(e=>e.textContent.includes('Beta Fixture')).click()`);
 await click(a,'button[aria-label="Location sharing"]');await textClick(a,'Current location');
 await until(()=>b.eval('!!document.querySelector(".ps-location-card") && document.body.textContent.includes("Current location")'),'current location in chat');
 console.log('Current location encrypted chat delivery: PASS');
 await click(b,'.ps-location-card .ps-map-link');await until(()=>b.eval('!!document.querySelector(".ps-google-map-dialog[open]")'),'chat map displayed');
 await click(b,'[aria-label="Close Google Maps"]');check(await b.eval('!document.querySelector(".ps-google-map-dialog")'),'Close map returns to chat');
 await textClick(a,'Request mutual location');await until(()=>has(b,'Accept & share'),'mutual request');
 check(!(await has(b,"Alpha Fixture's live chat location")),'No live position before consent');
 await textClick(b,'Accept & share');await until(()=>has(a,"Beta Fixture's live chat location"),'requester receives peer fix');
 await until(()=>has(b,"Alpha Fixture's live chat location"),'recipient receives peer fix');
 check(await a.eval('!!document.querySelector(".ps-relative-map")'),'Mutual share retains relative distance');
 await click(a,'.ps-chat-location-panel .ps-location-card .ps-map-link');await until(()=>a.eval('!!document.querySelector(".ps-google-map-tabs")'),'Mutual Google Maps location selector');await textClick(a,'You');
 await until(()=>a.eval(`new URL(document.querySelector('.ps-google-map-dialog iframe').src).searchParams.get('q')==='33.575000,73.018000'`),'Own position in same map dialog');await click(a,'[aria-label="Close Google Maps"]');console.log('Both participants viewable in Google Maps: PASS');
 await textClick(a,'Stop live sharing');await until(()=>b.eval(`!document.body.textContent.includes("Alpha Fixture's live chat location")`),'one-to-one location stopped');
 await textClick(b,'Stop live sharing');console.log('Mutual consent and independent revocation: PASS');
 check(await a.eval(`(async()=>{const api=await import('/src/services/ownedAccountClient.ts'),h=await import('/src/services/localEncryptedHistory.ts'),u=await api.restoreOwnedUser(),rows=await h.readLocalOwnerRecords(u.uid);return !rows.some(r=>r.payload?.envelope?.msgType==='social_update')})()`),'No live coordinates stored in durable chat history');
 console.log('PAKSAP social browser fixture: PASS');
}finally{
 for(const {socket,proc} of browsers){socket?.close();if(proc&&proc.exitCode===null){proc.kill('SIGTERM');await Promise.race([once(proc,'exit'),sleep(1500)]);if(proc.exitCode===null)proc.kill('SIGKILL');}}
 if(wss){for(const c of wss.clients)c.terminate();await new Promise(r=>wss.close(r));}
 if(vite)await vite.close();if(server?.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}store?.close();rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
