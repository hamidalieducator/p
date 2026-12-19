// Three isolated real browsers verifying status privacy and public discovery.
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
const has=(b,text)=>b.eval(`document.body.textContent.includes(${JSON.stringify(text)})`);
try {
 process.env.NODE_ENV='test';process.env.PAKSAP_OWNED_ONLY='1';process.env.PAKSAP_ACCOUNT_DB=join(tmp,'accounts.sqlite');process.env.PAKSAP_PAIRING_DB=join(tmp,'pairing.sqlite');
 const {createPaksapApp}=await import('../server.ts');const app=await createPaksapApp();({server,wss,accountStore:store}=app);
 app.app.get('/',(_req,res)=>res.sendFile(resolve('dist/index.html')));app.app.use(express.static(resolve('dist'),{index:false}));
 vite=await createViteServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'spa'});app.app.use(vite.middlewares);server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;

 const [a,b,c]=await Promise.all([launch('alpha',33.565,73.01),launch('beta',33.577,73.025),launch('gamma',33.59,73.04)]);
 for(const browser of [a,b,c]){
   await browser.send('Browser.grantPermissions',{origin,permissions:['geolocation']});
   await browser.send('Page.navigate',{url:origin+'/tests/browser-device-outbox.html'});await until(()=>browser.eval('typeof window.queueTest==="function"'),'fixture');
 }
 async function register(browser,username,displayName){
   return browser.eval(`(async()=>{const a=await import('/src/services/ownedAccountClient.ts'),k=await import('/src/crypto/paksapCrypto.ts');const user=await a.authenticateOwned({username:${JSON.stringify(username)},displayName:${JSON.stringify(displayName)},password:'Status privacy synthetic passphrase 2026'},true);const keys=await k.generateIdentityBundle();await a.saveOwnedIdentity(user.uid,keys);return await a.publishOwnedProfile(user,keys);})()`);
 }
 const [ap,bp,cp]=await Promise.all([register(a,'status_alpha','Alpha Fixture'),register(b,'status_beta','Beta Fixture'),register(c,'status_gamma','Gamma Fixture')]);
 async function seed(browser,peer){
   await browser.eval(`(async()=>{const a=await import('/src/services/ownedAccountClient.ts'),u=await a.restoreOwnedUser(),p=${JSON.stringify(peer)};await a.mutateOwnedWorkspace(u,w=>({...w,contacts:[{id:p.uid,ownerId:u.uid,contactUid:p.uid,alias:p.displayName,paksapCode:p.paksapCode,verifiedFingerprint:p.keyFingerprint,isVerified:true,isMuted:false,identityKeyPub:p.identityKeyPub,ecdhKeyPub:p.ecdhKeyPub,privacyLastSeen:'contacts'}]}));})()`);
 }
 await Promise.all([seed(a,bp),seed(b,ap)]);
 for(const browser of [a,b,c]){
   await browser.send('Network.enable');await browser.send('Page.navigate',{url:origin+'/'});
   await until(()=>browser.eval('!!document.querySelector(".paksap-workspace-header")'),'signed-in workspace');
   if(await browser.eval('!!document.querySelector(".paksap-startup-permissions[open]")'))await click(browser,'.paksap-permission-continue');
   await until(()=>browser.eval('!document.querySelector(".paksap-startup-permissions")'),'permissions dismissed');
   await click(browser,'[data-nav=updates]');
 }
 const publish=async(browser,text,withFile=false)=>{
   await browser.eval(`(()=>{const el=document.querySelector('[aria-label="Write your update"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
   if(withFile)await browser.eval(`(()=>{const input=document.querySelector('.ps-updates-page input[type=file]'),dt=new DataTransfer();dt.items.add(new File([new Uint8Array([11,22,33,44])],'public-sample.bin'));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
   await textClick(browser,'Publish update');await until(()=>has(browser,text),'owner update');
 };
 const setPolicy=async(browser,scope,uid)=>{
   await click(browser,'[data-nav=settings]');await until(()=>browser.eval(`!!document.querySelector('[aria-label="Status privacy"]')`),'privacy settings awake');
   await browser.eval(`(()=>{const s=document.querySelector('[aria-label="Status privacy"]');s.value=${JSON.stringify(scope)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
   if(scope==='selected'){await until(()=>browser.eval(`!!document.querySelector('[aria-label="Select status viewer"]')`),'person picker');await browser.eval(`(()=>{const s=document.querySelector('[aria-label="Select status viewer"]');s.value=${JSON.stringify(uid)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`);}
   await until(()=>has(browser,'Audience saved.'),'policy persisted');await click(browser,'[data-nav=updates]');
 };
 await publish(a,'Contacts only synthetic update');
 await until(()=>has(b,'Contacts only synthetic update'),'contact received default status');
 await c.eval('document.querySelector(".ps-updates-header button").click()');await sleep(1200);check(!(await has(c,'Contacts only synthetic update')),'Non-contact cannot receive contacts-only status');
 await setPolicy(a,'everyone');
 await c.eval('document.querySelector(".ps-updates-header button").click()');
 await until(()=>has(c,'Contacts only synthetic update'),'public discoverable by non-contact',45000);
 check(true,'Everyone exposes update to a non-contact via authenticated discovery');
 await publish(a,'Public original attachment fixture',true);
 await c.eval('document.querySelector(".ps-updates-header button").click()');
 await until(()=>has(c,'Public original attachment fixture'),'non-contact received new public status',45000);
 await until(()=>has(c,'Original file saved privately in Paksap'),'public file fully received',45000);
 await c.eval(`(()=>{window.saved={bytes:[],closed:false};window.showSaveFilePicker=async()=>({createWritable:async()=>({write:async x=>window.saved.bytes.push(...new Uint8Array(x)),close:async()=>window.saved.closed=true})});})()`);
 await textClick(c,'Save to device');await until(()=>c.eval('window.saved.closed'),'public attachment export');
 check(await c.eval('window.saved.bytes.join(",")==="11,22,33,44"'),'Public non-contact received and decrypted exact original bytes');
 await setPolicy(a,'selected',bp.uid);
 await until(()=>has(b,'Public original attachment fixture'),'selected contact retained current update');
 await until(async()=>!(await has(c,'Public original attachment fixture')),'non-selected viewer removal',45000);check(true,'One-person policy removes existing update from other reachable viewers');
 await setPolicy(a,'nobody');
 await until(async()=>!(await has(b,'Public original attachment fixture')),'nobody removes current contact status',45000);check(true,'Nobody removes status from previously authorized reachable contact');
 await publish(a,'Private owner only fixture');await sleep(1500);
 check(!(await has(b,'Private owner only fixture'))&&!(await has(c,'Private owner only fixture')),'Private publication stays on owner device');
 await a.send('Page.reload',{ignoreCache:false});await until(()=>a.eval('!!document.querySelector(".paksap-workspace-header")'),'privacy reload');
 await click(a,'[data-nav=settings]');await until(()=>a.eval(`document.querySelector('[aria-label="Status privacy"]')?.value==="nobody"`),'privacy persists');
 check(true,'Policy persisted on the owner device across reload');
 console.log('Status privacy regression: PASS');
}finally{
 for(const entry of browsers){entry.socket?.close();entry.proc.kill('SIGTERM');}
 wss?.clients.forEach(c=>c.terminate());wss?.close();
 if(vite)await vite.close();if(server?.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}store?.close();rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
