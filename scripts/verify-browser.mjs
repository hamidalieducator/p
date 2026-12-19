// Run the real Chromium WebCrypto/IndexedDB/WebRTC fixture against isolated
// first-party staging. No external account, host, TURN service or browser SDK.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer as createViteServer } from 'vite';
import WebSocket from 'ws';

const candidates = process.env.CHROME_BIN ? [process.env.CHROME_BIN] : ['google-chrome', 'chromium', 'chromium-browser'];
const executable = candidates.find(command => spawnSync(command, ['--version'], {timeout: 20000, stdio:'ignore'}).status === 0);
if (!executable) throw new Error('A working Chromium/Chrome executable is required. Set CHROME_BIN to its path.');
const temp = mkdtempSync(join(tmpdir(), 'paksap-browser-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitUntil(fn, label, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await fn().catch(() => null);
    if (result) return result;
    await sleep(200);
  }
  throw new Error('Timed out: ' + label);
}
let browser, socket, vite, server, wss, accountStore;
try {
  process.env.NODE_ENV = 'test';
  process.env.PAKSAP_ACCOUNT_DB = join(temp, 'accounts.sqlite');
  process.env.PAKSAP_PAIRING_DB = join(temp, 'pairing.sqlite');
  process.env.PAKSAP_OWNED_ONLY = '1';
  const { createPaksapApp } = await import('../server.ts');
  const app = await createPaksapApp();
  ({server,wss,accountStore} = app);
  vite = await createViteServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'spa'});
  app.app.use(vite.middlewares);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = spawn(executable, [
    '--headless=new','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--disable-dev-shm-usage','--no-first-run','--no-default-browser-check',
    '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
    '--user-data-dir='+join(temp,'chrome'),
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    'about:blank'
  ], {stdio:'ignore'});
  let launchError;
  browser.on('error',error=>{launchError=error});
  const port = await waitUntil(async ()=>{
    if (launchError || browser.exitCode !== null) throw new Error('Chromium failed to start');
    return readFileSync(join(temp,'chrome','DevToolsActivePort'),'utf8').split('\n')[0];
  },'Chromium DevTools port');
  const tabs = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const tab = tabs.find(item=>item.type==='page');
  if(!tab?.webSocketDebuggerUrl) throw new Error('No Chromium test tab');
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await once(socket,'open');
  let requestId=0;
  const pending=new Map();
  socket.on('message',raw=>{
    const data=JSON.parse(raw.toString());
    const handler=pending.get(data.id);
    if(handler){ pending.delete(data.id);handler(data); }
  });
  function send(method,params={},timeout=60000){
    return new Promise((resolve,reject)=>{
      const id=++requestId;
      const timer=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timed out: '+method));},timeout);
      pending.set(id,data=>{clearTimeout(timer);data.error?reject(new Error(data.error.message)):resolve(data.result)});
      socket.send(JSON.stringify({id,method,params}));
    });
  }
  async function evaluate(expression){
    const response=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description||response.exceptionDetails.text||'Browser exception');
    return response.result.value;
  }
  async function dismissStartupPermissionSetup(){
    const needed=await evaluate(`(async()=>{const service=await import('/src/services/devicePermissions.ts');return service.needsStartupPermissions(await service.readStartupPermissions());})()`);
    if(!needed)return;
    await waitUntil(()=>evaluate("!!document.querySelector('.paksap-startup-permissions[open]')"),'Startup permission check');
    await evaluate("document.querySelector('.paksap-permission-continue').click()");
    await waitUntil(()=>evaluate("!document.querySelector('.paksap-startup-permissions')"),'Permission setup dismissed');
  }
  async function ready(previousBootId=null){
    return waitUntil(()=>evaluate('document.readyState==="complete" && typeof window.queueTest==="function" && window.fixtureBootId !== '+JSON.stringify(previousBootId)+' && window.fixtureBootId'),'browser fixture');
  }
  await send('Page.enable');
  await send('Page.navigate',{url:origin+'/tests/browser-device-outbox.html'});
  const bootId=await ready();
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:640,deviceScaleFactor:1,mobile:false});
  await evaluate('mountReactionFixture()');
  await waitUntil(()=>evaluate(`!!document.querySelector('#reaction-fixture [aria-label="React 👍"]')`),'Reaction picker');
  await evaluate(`document.querySelector('#reaction-fixture [aria-label="React 👍"]').click()`);
  await waitUntil(()=>evaluate(`window.reactionFixtureValue==='👍'&&!!document.querySelector('#reaction-fixture [aria-label="Reaction 👍"]')`),'Existing emoji reaction');
  await evaluate(`[...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent.includes('Remove reaction')).click()`);
  await waitUntil(()=>evaluate(`window.reactionFixtureValue===''&&!document.querySelector('#reaction-fixture [aria-label="Reaction 👍"]')`),'Remove emoji reaction');
  await evaluate(`[...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent.trim()==='Picture').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Choose reaction picture"]')`),'Picture reaction picker');
  await evaluate(`(async()=>{const input=document.querySelector('[aria-label="Choose reaction picture"]'),canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;const ctx=canvas.getContext('2d');ctx.fillStyle='#39a679';ctx.fillRect(0,0,320,180);const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));const data=new DataTransfer();data.items.add(new File([blob],'reaction-fixture.png',{type:'image/png'}));input.files=data.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await waitUntil(()=>evaluate(`document.querySelector('img[alt="Reaction picture preview"]')?.naturalWidth===192`),'Resized picture preview');
  await evaluate(`[...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent==='Send picture reaction').click()`);
  await waitUntil(()=>evaluate(`window.reactionFixtureValid()&&!!document.querySelector('#reaction-fixture img[alt="Custom reaction"]')`),'Picture reaction sent and rendered');
  await evaluate(`[...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent.trim()==='Draw').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('canvas[aria-label="Draw your custom emoji"]')&&[...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent==='Send drawing reaction').disabled`),'Blank drawing cannot be sent');
  const drawReactionStroke=async()=>{
    const p=await evaluate(`(()=>{const c=document.querySelector('canvas[aria-label="Draw your custom emoji"]');c.scrollIntoView({block:'center'});const r=c.getBoundingClientRect();return {x:r.left+r.width/3,y:r.top+r.height/3};})()`);
    await send('Input.dispatchMouseEvent',{type:'mousePressed',x:p.x,y:p.y,button:'left',buttons:1,clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x+38,y:p.y+38,button:'left',buttons:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x+38,y:p.y+38,button:'left',buttons:0,clickCount:1});
  };
  await drawReactionStroke();
  await waitUntil(()=>evaluate(`![...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent==='Send drawing reaction').disabled`),'Drawing stroke enables send');
  await evaluate(`[...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent.trim()==='Undo').click()`);
  await waitUntil(()=>evaluate(`[...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent==='Send drawing reaction').disabled`),'Undo restores blank drawing');
  await drawReactionStroke();
  await evaluate(`[...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent==='Clear').click()`);
  await waitUntil(()=>evaluate(`[...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent==='Send drawing reaction').disabled`),'Clear restores blank drawing');
  await drawReactionStroke();
  const previousReaction=await evaluate('window.reactionFixtureValue');
  await evaluate(`[...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent==='Send drawing reaction').click()`);
  await waitUntil(()=>evaluate(`window.reactionFixtureValid()&&window.reactionFixtureValue!==${JSON.stringify(previousReaction)}&&document.querySelector('#reaction-fixture img[alt="Custom reaction"]')?.naturalWidth===192`),'Custom drawing replaces picture reaction');
  await evaluate(`[...document.querySelectorAll('#reaction-fixture button')].find(b=>b.textContent.includes('Remove reaction')).click()`);
  await waitUntil(()=>evaluate(`window.reactionFixtureValue===''&&!document.querySelector('#reaction-fixture img[alt="Custom reaction"]')`),'Custom reaction removal');
  await evaluate('closeReactionFixture()');
  await send('Emulation.clearDeviceMetricsOverride');
  console.log('Emoji, resized image preview, drawing, undo, clear, replacement and removal: PASS');
  console.log(await evaluate('queueTest()'));
  console.log(await evaluate('ownedCreateTest()'));
  // New document, same encrypted origin storage and login cookie.
  await send('Page.reload',{ignoreCache:true});
  await ready(bootId);
  console.log(await evaluate('ownedRestoreTest()'));
  console.log(await evaluate('deliveryTest()'));
  console.log(await evaluate('pspFileTransportTest(true)'));
  console.log(await evaluate('pspFileTransportTest(false)'));
  console.log(await evaluate('voiceCancelTest()'));
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:640,deviceScaleFactor:1,mobile:false});
  console.log('Portrait 320×640: '+await evaluate('videoCallTest()'));
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
  console.log('Landscape 1280×800: '+await evaluate('videoCallTest()'));
  await send('Emulation.clearDeviceMetricsOverride');
  if(process.env.PAKSAP_TEST_TURN==='1'){
    console.log(await evaluate('setupRelayFixture()'));
    try{
      for(const transport of ['udp','tcp'])for(const media of ['audio','video'])for(const reverse of [false,true])
        console.log(await evaluate('relayCallTest('+JSON.stringify(transport)+','+JSON.stringify(media)+','+reverse+')'));
    }finally{await evaluate('closeRelayFixture()');}
  }
  console.log(await evaluate('groupCallTest()'));
  console.log(await evaluate('backupTest()'));
  console.log(await evaluate('localStreamingDownloadTest()'));
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:740,deviceScaleFactor:1,mobile:false});
  // Start with predictable permission states, without touching any real user
  // media or storage. Chromium's fake devices exercise real track lifetimes.
  const permissionProbe=await send('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const states={camera:'prompt',microphone:'prompt'};let stored=false;
    const checks=window.startupPermissionProbe={media:[],storage:0,notifications:0};
    let notificationState='default';
    Object.defineProperty(Notification,'permission',{configurable:true,get:()=>notificationState});
    Notification.requestPermission=async()=>{checks.notifications++;notificationState='granted';return notificationState;};
    const query=navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query=({name})=>name in states?Promise.resolve({state:states[name]}):query({name});
    const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia=async constraints=>{
      const stream=await get(constraints);checks.media.push({constraints,tracks:stream.getTracks()});
      if(constraints.video)states.camera='granted';if(constraints.audio)states.microphone='granted';
      return stream;
    };
    navigator.storage.persisted=async()=>stored;
    navigator.storage.persist=async()=>{checks.storage++;stored=true;return true};
  })()`});
  await send('Page.navigate',{url:origin+'/'});
  await waitUntil(()=>evaluate("!!document.querySelector('.paksap-startup-permissions[open]')"),'Startup permission dialog before sign-in');
  const startupLayout=await evaluate(`(()=>{const dialog=document.querySelector('.paksap-startup-permissions'),r=dialog.getBoundingClientRect(),probe=window.startupPermissionProbe;return {fits:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&dialog.scrollWidth<=dialog.clientWidth+1,requested:probe.media.length+probe.storage+probe.notifications,actions:dialog.querySelectorAll('button[aria-label^="Allow "]').length}})()`);
  if(!startupLayout.fits||startupLayout.requested!==0||startupLayout.actions!==4)throw Error('Startup permission setup regression: '+JSON.stringify(startupLayout));
  for(const kind of ['camera','microphone','notifications','storage']){
    await evaluate(`document.querySelector('[aria-label="Allow ${kind} at startup"]').click()`);
    await waitUntil(()=>evaluate(`!document.querySelector('[aria-label="Allow ${kind} at startup"]')`),'Granted startup '+kind);
  }
  const startupRequests=await evaluate(`(()=>{const {media,storage,notifications}=window.startupPermissionProbe;return media.length===2&&media[0].constraints.video===true&&media[0].constraints.audio===false&&media[1].constraints.audio===true&&media[1].constraints.video===false&&media.every(m=>m.tracks.every(t=>t.readyState==='ended'))&&storage===1&&notifications===1})()`);
  if(!startupRequests)throw Error('Startup permission requests were not explicit and scoped');
  await evaluate("document.querySelector('.paksap-permission-continue').click()");
  await waitUntil(()=>evaluate("!document.querySelector('.paksap-startup-permissions')"),'Startup setup completed');
  await send('Page.removeScriptToEvaluateOnNewDocument',{identifier:permissionProbe.identifier});
  console.log('Startup permissions at 320px: no automatic capture, scoped prompts, stopped tracks, and explicit notification and storage requests: PASS');
  await waitUntil(()=>evaluate("!!document.getElementById('paksap-account-form')"),'sign-up form');
  await evaluate("Array.from(document.querySelectorAll('#paksap-account-form button')).find(b=>b.textContent==='Create account').click()");
  await waitUntil(()=>evaluate("!!document.getElementById('account-confirmPassword')"),'registration fields');
  await evaluate("document.querySelector('#paksap-account-form button[type=submit]').click()");
  await waitUntil(()=>evaluate("document.querySelectorAll('#paksap-account-form [aria-invalid=true]').length===4&&document.querySelectorAll('#paksap-account-form [role=alert]').length===4"),'red validation feedback');
  const authUi=await evaluate(`(()=>{const f=document.querySelector('#paksap-account-form');return {example:f.textContent.includes('amina.khan'),fits:document.documentElement.scrollWidth<=innerWidth+1&&f.getBoundingClientRect().right<=innerWidth+1,icons:Array.from(f.querySelectorAll('[role=alert]')).every(p=>!!p.querySelector('svg'))}})()`);
  if(!authUi?.example||!authUi.fits||!authUi.icons)throw new Error('Sign-up guidance or layout regression');
  await evaluate("Array.from(document.querySelectorAll('#paksap-account-form button')).find(b=>b.textContent==='Suggest a strong passphrase').click()");
  await waitUntil(()=>evaluate("document.getElementById('account-password').value.length===24&&document.getElementById('account-password').value===document.getElementById('account-confirmPassword').value"),'local password suggestion');
  if(await evaluate(`/Continue with Google|Open older Google account|Link this device or join a room|Connect directly to Google Drive/.test(document.body.textContent)`))throw Error('Alternative authentication appeared on the manual sign-in screen');
  console.log('Sign-up examples, four inline errors with icons, 320px layout and local passphrase suggestion: PASS');
  // Exercise the real registration form and the same account's login/logout
  // repeatedly against a disposable local database. Simulate a slow service so
  // the regression cannot hide a full-page animation behind fast responses.
  const slowAuth=await send('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=window.fetch.bind(window);
    window.fetch=(input,options)=>{
      const url=new URL(typeof input==='string'?input:input.url,location.href);
      const wait=url.origin===location.origin&&['/api/account/session','/api/account/register','/api/account/login'].includes(url.pathname)?3000:0;
      return wait?new Promise(resolve=>setTimeout(resolve,wait)).then(()=>original(input,options)):original(input,options);
    };
  })()`});
  await send('Page.reload',{ignoreCache:true});
  await waitUntil(()=>evaluate(`!!document.querySelector('[data-auth-connection-status="startup"]')&&!!document.getElementById('paksap-account-form')`),'Visible sign-in form during a deliberately delayed startup');
  const pendingStyle=await evaluate(`(()=>{const status=document.querySelector('[data-auth-connection-status]');return !!status.querySelector('button')&&!status.querySelector('.animate-spin')&&!status.querySelector('.rounded-full')&&document.querySelector('#paksap-account-form button[type=submit]').disabled})()`);
  if(!pendingStyle)throw Error('Pending startup hid the login screen, lacked retry or used a circular animation');
  await dismissStartupPermissionSetup();
  await waitUntil(()=>evaluate(`!document.querySelector('[data-auth-connection-status]')&&!document.querySelector('#paksap-account-form button[type=submit]')?.disabled`),'Login available after startup');
  await evaluate(`Array.from(document.querySelectorAll('#paksap-account-form button')).find(b=>b.textContent==='Create account').click()`);
  await waitUntil(()=>evaluate(`!!document.getElementById('account-confirmPassword')`),'QA registration form');
  const qaPass='Isolated browser release fixture 2026';
  async function setAccountFields(fields){
    await evaluate(`(()=>{const fields=${JSON.stringify(fields)};for(const [name,value] of Object.entries(fields)){const input=document.getElementById('account-'+name);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));}})()`);
  }
  async function submitAccount(){
    await evaluate(`document.querySelector('#paksap-account-form button[type=submit]').click()`);
  }
  async function requireWorkspace(label){
    await waitUntil(()=>evaluate(`!!document.querySelector('.paksap-mobile-nav [data-nav="settings"]')&&!document.querySelector('[data-auth-connection-status]')`),label);
  }
  async function qaLogout(){
    await evaluate(`document.querySelector('.paksap-mobile-nav [data-nav="settings"]').click()`);
    await waitUntil(()=>evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Sign Out')`),'Sign-out action visible');
    await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Sign Out').click()`);
    await waitUntil(()=>evaluate(`!!document.querySelector('#paksap-account-form')&&!document.querySelector('[data-auth-connection-status]')`),'Signed out to login');
    const cookieRevoked=await evaluate(`fetch('/api/account/session',{credentials:'same-origin'}).then(r=>r.status===401)`);
    if(!cookieRevoked)throw Error('Session remained authenticated after logout');
  }
  await setAccountFields({displayName:'Release QA fixture',username:'ui_release_fixture',password:qaPass,confirmPassword:qaPass});
  await submitAccount();
  await waitUntil(()=>evaluate(`!!document.querySelector('[data-auth-connection-status="sign-in"]')&&!!document.getElementById('paksap-account-form')`),'Registration stays on the form during submission');
  if(!await evaluate(`!document.querySelector('[data-auth-connection-status] .animate-spin')`))throw Error('Sign-in showed a rotating loader');
  await requireWorkspace('New account registration opens chats');
  await send('Page.removeScriptToEvaluateOnNewDocument',{identifier:slowAuth.identifier});
  await send('Page.reload',{ignoreCache:true});
  await requireWorkspace('Newly registered account survives reload');
  await dismissStartupPermissionSetup();
  await qaLogout();
  await setAccountFields({username:'ui_release_fixture',password:'Wrong fixture passphrase 2026'});
  await submitAccount();
  await waitUntil(()=>evaluate(`document.body.textContent.includes('Invalid username or passphrase.')&&!document.querySelector('[data-auth-connection-status]')&&!document.querySelector('#paksap-account-form button[type=submit]').disabled`),'Invalid passphrase returns to the usable form');
  for(let attempt=1;attempt<=3;attempt++){
    await setAccountFields({username:'ui_release_fixture',password:qaPass});
    await submitAccount();
    await requireWorkspace('Repeat login '+attempt);
    await send('Page.reload',{ignoreCache:true});
    await requireWorkspace('Restored session '+attempt);
    await dismissStartupPermissionSetup();
    await qaLogout();
  }
  console.log('Delayed startup/sign-in without circular loader, real account registration, incorrect credential recovery, three successful logins, reloads and session-revoking logouts: PASS');
  const originalUserAgent=await evaluate('navigator.userAgent');
  await send('Emulation.setUserAgentOverride',{userAgent:originalUserAgent+' PAKSAPAndroid/3'});
  await send('Page.reload',{ignoreCache:true});
  await waitUntil(()=>evaluate("document.querySelector('[data-installed-shell=true]') && !!document.getElementById('paksap-account-form')"),'installed app sign-in shell');
  await dismissStartupPermissionSetup();
  const nativeUi=await evaluate(`(()=>{const page=document.querySelector('[data-installed-shell=true]');return {heading:page.querySelector('h1')?.textContent,downloadLinks:page.querySelectorAll('[data-download-platform]').length,restore:page.textContent.includes('Restore backup'),qr:!!page.querySelector('#paksap-qr-login'),google:/Continue with Google|Open older Google account/.test(page.textContent)}})()`);
  if(nativeUi.heading!=='Welcome to PAKSAP'||nativeUi.downloadLinks!==7||!nativeUi.restore||!nativeUi.qr||nativeUi.google)throw new Error('Installed app missing sign-in, restore, or download choices: '+JSON.stringify(nativeUi));
  console.log('Installed-client sign-in shell with all seven platform download choices: PASS');
  await evaluate("document.querySelector('#paksap-qr-login').click()");
  await waitUntil(()=>evaluate("!!document.querySelector('img[alt=\"PAKSAP device sign-in QR code\"]')"),'QR sign-in available before password login on installed devices');
  await evaluate("document.querySelector('#paksap-qr-login').click()");
  await waitUntil(()=>evaluate("!document.querySelector('#paksap-qr-panel')"),'QR panel closes');

  const installedDownloadLinks=await evaluate(`Array.from(document.querySelectorAll('[data-download-platform]'),a=>({platform:a.dataset.downloadPlatform,hash:new URL(a.href).hash,visible:a.getBoundingClientRect().width>0}))`);
  if(installedDownloadLinks.some(a=>!a.visible||a.hash!=='#'+a.platform))throw new Error('Installed download links are not visible or target the wrong platform');
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Restore backup').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Choose backup from this device"]')&&!!document.querySelector('[aria-label="Choose encrypted backup file"]')`),'Local backup restore available in native shell');
  const restoreLocalFirst=await evaluate(`(()=>{const dialog=document.querySelector('[aria-label="Encrypted backup and restore"]');return dialog.textContent.includes('Restore selected file')&&!dialog.textContent.includes('Connect directly to Google Drive')&&dialog.querySelector('input[type=file]').getAttribute('accept')===null})()`);
  if(!restoreLocalFirst)throw new Error('Local restore must be usable without Google consent or restrictive MIME filtering');
  await evaluate(`document.querySelector('[aria-label="Encrypted backup and restore"] [aria-label="Close"]').click()`);
  console.log('Native/local file restore is available without Drive OAuth: PASS');

  await send('Emulation.setUserAgentOverride',{userAgent:originalUserAgent});

  // Verify the website installation path without downloading or launching an APK.
  await send('Page.navigate',{url:origin+'/downloads.html#android'});
  await waitUntil(()=>evaluate("document.readyState==='complete' && !!document.getElementById('install-web-app')"),'Android installation page');
  const installLayout=await evaluate(`(()=>{const apk=document.getElementById('download-android-apk');return {sameOfficialApk:apk.href==='https://github.com/hamidalieducator/p/releases/download/downloads/paksap-android.apk',fits:document.documentElement.scrollWidth<=innerWidth+1,button:!!document.getElementById('install-web-app'),fallbackHidden:document.getElementById('install-web-fallback').hidden}})()`);
  if(!installLayout.sameOfficialApk||!installLayout.fits||!installLayout.button||!installLayout.fallbackHidden)throw new Error('Installation screen regression: '+JSON.stringify(installLayout));
  await evaluate("document.getElementById('install-web-app').click()");
  await waitUntil(()=>evaluate("!document.getElementById('install-web-fallback').hidden && document.getElementById('install-web-status').textContent.includes('browser')"),'browser install fallback');
  // Dispatch and click synchronously in the same browser task, so a real
  // beforeinstallprompt event cannot replace the synthetic prompt in between.
  const simulatedInstall=await evaluate(`(async()=>{let count=0;const event=new Event('beforeinstallprompt',{cancelable:true});Object.defineProperties(event,{prompt:{value:async()=>{count++}},userChoice:{value:Promise.resolve({outcome:'accepted'})}});window.dispatchEvent(event);const automatic=count;const button=document.getElementById('install-web-app');const disabled=button.disabled;button.click();await new Promise(resolve=>setTimeout(resolve,50));return {count,automatic,disabled,prevented:event.defaultPrevented,status:document.getElementById('install-web-status').textContent}})()`);
  if(simulatedInstall.automatic!==0||simulatedInstall.count!==1||!simulatedInstall.prevented||!simulatedInstall.status.includes('Installation requested'))throw new Error('User-initiated install prompt regression: '+JSON.stringify(simulatedInstall));
  await evaluate("window.dispatchEvent(new Event('appinstalled'))");
  await waitUntil(()=>evaluate("document.getElementById('install-web-app').disabled&&document.getElementById('install-web-status').textContent.includes('PAKSAP is installed')"),'installed state');
  await evaluate("document.getElementById('install-ios-app').click()");
  await waitUntil(()=>evaluate("!document.getElementById('install-ios-steps').hidden&&document.getElementById('install-ios-app').getAttribute('aria-expanded')==='true'"),'iOS install instructions');
  console.log('320px downloads, Android install dialog and iOS guided install: PASS');

  await send('Page.navigate',{url:origin+'/tests/browser-device-outbox.html'});
  await ready();
  await evaluate('ownedLoginForLayout()');
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:640,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:origin+'/'});
  await waitUntil(()=>evaluate("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.includes('Paksap Echo Vault'))"),'signed-in workspace');
  await dismissStartupPermissionSetup();
  // The workspace opens directly on the branded header: no global back/exit
  // strip. Check the real sidebar container at phone and desktop widths.
  for(const [width,height] of [[280,620],[320,640],[360,740],[390,844],[430,932],[768,1024],[960,720],[1440,900]]){
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await sleep(150);
    const header=await evaluate(`(()=>{const h=document.querySelector('.paksap-workspace-header'),logo=h?.querySelector('.paksap-workspace-logo'),title=h?.querySelector('h1 span'),download=h?.querySelector('a[aria-label="Download PAKSAP apps"]');if(!h||!logo||!title||!download)return null;const bounds=h.getBoundingClientRect(),actions=[...h.querySelectorAll('.paksap-header-actions>a,.paksap-header-actions>button')];return {noToolbar:!document.querySelector('.paksap-mobile-backbar,[aria-label="Navigate back"],button[aria-label="Exit PAKSAP"]'),brand:logo.complete&&logo.naturalWidth>0&&title.textContent==='Paksap'&&title.scrollWidth<=title.clientWidth+1,download:new URL(download.href).pathname==='/downloads.html',fits:h.scrollWidth<=h.clientWidth+1&&actions.every(a=>{const r=a.getBoundingClientRect();return r.width>=36&&r.left>=bounds.left&&r.right<=bounds.right+1;}),downloadLabel:getComputedStyle(download.querySelector('span')).display!=='none'};})()`);
    if(!header||!header.noToolbar||!header.brand||!header.download||!header.fits||(width>=360&&width<960&&!header.downloadLabel))throw Error('Branded header regression at '+width+': '+JSON.stringify(header));
    console.log('Responsive branded header '+width+'x'+height+': PASS');
  }
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:640,deviceScaleFactor:1,mobile:false});
  await evaluate(`document.querySelector('[aria-label="Open My Profile"]').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="My Profile"]')&&document.activeElement===document.querySelector('[aria-label="My Profile"]')`),'My Profile quick access');
  await evaluate(`Array.from(document.querySelectorAll('[data-nav="chats"]')).find(b=>b.getClientRects().length).click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Open My Profile"]')`),'Back to chats');
  console.log('My Profile quick access on mobile: PASS');
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Requests (2)').click()`);
  await waitUntil(()=>evaluate(`document.body.textContent.includes('Decline request fixture')&&document.body.textContent.includes('Accept request fixture')`),'Separate request inbox');
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Decline request fixture')).click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Message request actions"]')&&!document.querySelector('[aria-label="Type a message"]')`),'Request cannot send before acceptance');
  await evaluate(`Array.from(document.querySelectorAll('[aria-label="Message request actions"] button')).find(b=>b.textContent==='Mark as spam').click()`);
  await waitUntil(()=>evaluate(`document.querySelector('[aria-label="Message request actions"]')?.textContent.includes('Spam conversation')`),'Request moved to spam');
  await evaluate(`window.confirm=()=>true;Array.from(document.querySelectorAll('[aria-label="Message request actions"] button')).find(b=>b.textContent.includes("Don't receive again")).click()`);
  await waitUntil(()=>evaluate(`!document.querySelector('[aria-label="Message request actions"]')`),'Declined request removed');
  const declined=await evaluate(`(async()=>{const {loadOwnedWorkspace,restoreOwnedUser}=await import('/src/services/ownedAccountClient.ts');const user=await restoreOwnedUser(),w=await loadOwnedWorkspace(user);return w.ignoredContacts.includes('pk_request_fixture_0')&&!w.blocked.some(b=>b.blockedUid==='pk_request_fixture_0')&&!w.contacts.some(c=>c.contactUid==='pk_request_fixture_0')})()`);
  if(!declined)throw Error('Decline created a visible blocked entry or did not persist');
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Requests (1)').click()`);
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Accept request fixture')).click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Message request actions"]')`),'Second request opens');
  await evaluate(`Array.from(document.querySelectorAll('[aria-label="Message request actions"] button')).find(b=>b.textContent==='Accept').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Type a message"]')&&!document.querySelector('[aria-label="Message request actions"]')`),'Acceptance unlocks composer');
  await evaluate(`document.querySelector('[aria-label="Open contact info"]').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Contact picture settings"]')`),'Accepted contact picture settings');
  await evaluate(`(async()=>{const input=document.querySelector('[aria-label="Custom contact picture file"]'),canvas=document.createElement('canvas');canvas.width=32;canvas.height=32;const ctx=canvas.getContext('2d');ctx.fillStyle='#39a679';ctx.fillRect(0,0,32,32);const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));const dt=new DataTransfer();dt.items.add(new File([blob],'contact-fixture.png',{type:'image/png'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await waitUntil(()=>evaluate(`document.querySelector('[aria-label="Contact picture settings"]')?.textContent.includes('Custom contact picture saved.')`),'Custom picture saved');
  await evaluate(`Array.from(document.querySelectorAll('[aria-label="Contact picture settings"] button')).find(b=>b.textContent==='Restore original').click()`);
  await waitUntil(()=>evaluate(`document.querySelector('[aria-label="Contact picture settings"]')?.textContent.includes('Original profile picture restored.')`),'Restore original picture');
  await evaluate(`document.querySelector('.paksap-contact-body').scrollTop=10000;Array.from(document.querySelectorAll('.paksap-contact-body button')).find(b=>b.textContent.includes('Encryption')).click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Close modal"]')`),'Nested safety dialog open');
  await evaluate(`window.dispatchEvent(new Event('paksap:navigate-back'))`);
  await waitUntil(()=>evaluate(`!document.querySelector('[aria-label="Close modal"]')&&!!document.querySelector('#paksap-contact-info')`),'Native Back closes only nested dialog');
  await evaluate(`history.back()`);
  await waitUntil(()=>evaluate(`!document.querySelector('#paksap-contact-info')&&document.querySelector('.paksap-composer')?.getBoundingClientRect().width>0`),'Browser Back restores conversation');
  await evaluate(`window.dispatchEvent(new Event('paksap:navigate-back'))`);
  await waitUntil(()=>evaluate(`document.querySelector('[aria-label="Open My Profile"]')?.getClientRects().length>0&&document.querySelector('.paksap-composer')?.getBoundingClientRect().width===0`),'Second Back returns to chats');
  for(let i=0;i<4;i++)await evaluate(`window.dispatchEvent(new Event('paksap:navigate-back'))`);
  await waitUntil(()=>evaluate(`document.querySelector('[aria-label="Open My Profile"]')?.getClientRects().length>0`),'Repeated system Back remains on home');
  await evaluate(`document.querySelector('[aria-label="Workspace menu"]').click()`);
  await waitUntil(()=>evaluate(`document.querySelector('[role="menu"]')?.textContent.includes('My Paksap ID')&&!!document.querySelector('[role="menuitem"][aria-label="Exit PAKSAP"]')`),'Exit and ID available from workspace menu');
  await evaluate(`document.querySelector('[role="menuitem"][aria-label="Exit PAKSAP"]').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[role="dialog"][aria-label="Exit PAKSAP"]')`),'Explicit exit requires confirmation');
  await evaluate(`window.dispatchEvent(new Event('paksap:navigate-back'))`);
  await waitUntil(()=>evaluate(`!document.querySelector('[role="dialog"][aria-label="Exit PAKSAP"]')`),'Back cancels explicit exit');
  console.log('Contact photo custom/restore, nested dialog Back, browser/system Back, home protection and exit confirmation: PASS');
  console.log('Request inbox, spam move, decline without blocked-list entry and acceptance: PASS');
  await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Paksap Echo Vault')).click()");
  for(const [width,height] of [[280,620],[320,640],[360,740],[375,667],[390,844],[430,932],[768,1024],[960,720],[1440,900]]){
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await sleep(250);
    const report=await evaluate(`(()=>{const form=document.querySelector('.paksap-composer'),button=form?.querySelector('[aria-label="Send encrypted message"]'),input=form?.querySelector('textarea');if(!form||!button||!input)return null;const b=button.getBoundingClientRect(),i=input.getBoundingClientRect(),f=form.getBoundingClientRect();return {width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,buttonRight:b.right,buttonBottom:b.bottom,buttonWidth:b.width,inputWidth:i.width,formRight:f.right};})()`);
    if(!report||report.scrollWidth>width+1||report.buttonRight>width+1||report.formRight>width+1||report.buttonBottom>height+1||report.buttonWidth<39||report.inputWidth<40) throw new Error('Responsive composer overflow: '+JSON.stringify(report));
    console.log('Responsive signed-in composer '+width+'x'+height+': PASS');
  }
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:640,deviceScaleFactor:1,mobile:false});
  await evaluate(`(()=>{const input=document.querySelector('.paksap-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Quick tools fixture');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await waitUntil(()=>evaluate("!document.querySelector('[aria-label=\"Send encrypted message\"]').disabled"),'composer ready');
  await evaluate("document.querySelector('[aria-label=\"Type a message\"]').focus()");
  const sendButton=await evaluate(`(()=>{const r=document.querySelector('[aria-label="Send encrypted message"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...sendButton});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...sendButton});
  await waitUntil(()=>evaluate(`document.activeElement===document.querySelector('[aria-label="Type a message"]')&&document.activeElement.value===''`),'Send keeps message field focused and clears the sent draft');
  await waitUntil(()=>evaluate(`!!document.querySelector('.paksap-message-bubble [aria-label="Message actions"]')`),'Message actions present');
  await evaluate(`Array.from(document.querySelectorAll('.paksap-message-bubble [aria-label="Message actions"]')).at(-1).click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Quick message actions"]')`),'Quick action menu');
  await evaluate(`document.querySelector('[aria-label="Close message actions"]').click();document.querySelector('[aria-label="Type a message"]').focus()`);
  console.log('Quick message action menu: PASS');
  await evaluate(`document.querySelector('[aria-label="Open emoji picker"]').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Emoji picker"]')`),'Emoji picker opens');
  await evaluate(`document.querySelector('[aria-label="Insert 😀"]').click()`);
  await waitUntil(()=>evaluate(`document.activeElement===document.querySelector('[aria-label="Type a message"]')&&document.activeElement.value==='😀'`),'Emoji inserts into focused composer');
  await evaluate(`document.querySelector('[aria-label="Close emoji picker"]').click();const input=document.querySelector('[aria-label="Type a message"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}));`);
  console.log('Message send retains input focus; emoji picker inserts into composer: PASS');
  // Submit again while earlier crypto/storage work is still pending.
  for(const text of ['Rapid fixture one','Rapid fixture two','Rapid fixture two','Rapid fixture three']){
    await evaluate(`(()=>{const input=document.querySelector('[aria-label="Type a message"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(text)});input.dispatchEvent(new Event('input',{bubbles:true}));input.form.requestSubmit();})()`);
  }
  await evaluate(`(()=>{const input=document.querySelector('[aria-label="Type a message"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Rapid fixture unsent draft');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await waitUntil(()=>evaluate(`(()=>{const bubbles=[...document.querySelectorAll('.paksap-message-bubble')];const exact=t=>bubbles.filter(b=>[...b.querySelectorAll('p')].some(p=>p.textContent===t)).length;return exact('Rapid fixture one')===1&&exact('Rapid fixture two')===2&&exact('Rapid fixture three')===1&&document.querySelector('[aria-label="Type a message"]').value==='Rapid fixture unsent draft';})()`),'Rapid messages saved once each, identical intentional messages preserved, later draft unchanged');
  await evaluate(`(()=>{const input=document.querySelector('[aria-label="Type a message"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'I will hurt you');input.dispatchEvent(new Event('input',{bubbles:true}));input.form.requestSubmit();})()`);
  await waitUntil(()=>evaluate(`document.querySelector('.paksap-composer [role="alert"]')?.textContent.includes('Message not sent')&&document.querySelector('.paksap-composer [role="alert"]')?.textContent.includes('No contact has been blocked')&&document.querySelector('[aria-label="Type a message"]').value==='I will hurt you'&&![...document.querySelectorAll('.paksap-message-bubble')].some(b=>[...b.querySelectorAll('p')].some(p=>p.textContent==='I will hurt you'))`),'Threat withheld, sender warned, draft remains editable');
  await evaluate(`(()=>{const input=document.querySelector('[aria-label="Type a message"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  console.log('Rapid encrypted sends and local safety preflight: PASS');

  // Contact details must never squeeze the conversation to zero width on
  // narrow screens or leave its controls visible through the drawer.
  for(const theme of ['light','dark']){
    await evaluate(`document.documentElement.dataset.paksapTheme=${JSON.stringify(theme)}`);
    const palette=await evaluate(`(()=>{const canvas=document.querySelector('.paksap-message-canvas'),banner=canvas?.querySelector('button');return canvas&&banner?{canvas:getComputedStyle(canvas).backgroundColor,art:getComputedStyle(canvas).backgroundImage,ink:getComputedStyle(banner).color,panel:getComputedStyle(banner).backgroundColor}:null})()`);
    const expected=theme==='light'?'rgb(255, 255, 255)':'rgb(11, 20, 34)';
    if(!palette||palette.canvas!==expected||!palette.art.includes('repeating-linear-gradient')||palette.ink===palette.panel)throw new Error('Chat theme canvas or contrast failed: '+JSON.stringify(palette));

    for(const [width,height] of [[280,620],[320,640],[360,740],[390,844],[768,1024],[960,720],[1280,900],[1440,900]]){
      await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await sleep(150);
      await evaluate(`document.documentElement.dataset.paksapTheme=${JSON.stringify(theme)};document.querySelector('[aria-label="Open contact info"]').click()`);
      await waitUntil(()=>evaluate("!!document.querySelector('#paksap-contact-info')"),'Contact details open');
      const drawer=await evaluate(`(async()=>{
        const panel=document.querySelector('.paksap-contact-drawer'), chat=document.querySelector('.paksap-main-chat'), composer=document.querySelector('.paksap-composer');
        const rect=panel.getBoundingClientRect(), cr=chat.getBoundingClientRect(), header=panel.querySelector('.paksap-contact-header'), close=header.querySelector('button'), body=panel.querySelector('.paksap-contact-body');
        const menu=panel.querySelector('select'), call=[...panel.querySelectorAll('button')].find(b=>b.textContent.trim()==='Video Call');
        const bounds=e=>{const b=e.getBoundingClientRect();return b.left>=rect.left-1&&b.right<=rect.right+1&&b.width>0};
        body.scrollTop=body.scrollHeight;
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const buttonRect=close.getBoundingClientRect(), last=[...panel.querySelectorAll('button')].at(-1), lastRect=last.getBoundingClientRect();
        const hit=document.elementFromPoint(buttonRect.x+buttonRect.width/2,buttonRect.y+buttonRect.height/2);
        return {fits:rect.left>=0&&rect.right<=innerWidth+1&&rect.bottom<=innerHeight+1&&document.documentElement.scrollWidth<=innerWidth+1,
          noHorizontalScroll:body.scrollWidth<=body.clientWidth+1,controlsFit:bounds(menu)&&bounds(call),sticky:Math.abs(header.getBoundingClientRect().top-rect.top)<=1&&close.contains(hit),bottomReachable:lastRect.bottom<=rect.bottom+1,
          chatHidden:getComputedStyle(chat).display==='none'&&composer.getBoundingClientRect().width===0,desktopSplit:cr.width>=300&&cr.right<=rect.left+1,chatWidth:cr.width,panelWidth:rect.width};
      })()`);
      if(!drawer.fits||!drawer.noHorizontalScroll||!drawer.controlsFit||!drawer.sticky||!drawer.bottomReachable||(width<1280?!drawer.chatHidden:!drawer.desktopSplit))throw new Error('Contact drawer '+theme+' '+width+'px: '+JSON.stringify(drawer));
      await evaluate(`document.querySelector('[aria-label="Close contact info"]').click()`);
      await waitUntil(()=>evaluate(`!document.querySelector('.paksap-contact-drawer')&&document.querySelector('.paksap-composer').getBoundingClientRect().width>0`),'Conversation restored after closing contact details');
    }
  }
  console.log('Contact details: isolated narrow-screen layout, scrollable actions, sticky close, safe desktop split in light and dark themes (16 layouts): PASS');
  // Long natural-language and unbroken text stays inside the composer and bubbles.
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:380,deviceScaleFactor:1,mobile:false});
  const longText='Large mobile draft '+('unbroken'.repeat(160))+' end';
  await evaluate(`(()=>{const field=document.querySelector('[aria-label="Type a message"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,${JSON.stringify(longText)});field.dispatchEvent(new Event('input',{bubbles:true}));field.focus();})()`);
  await waitUntil(()=>evaluate(`(()=>{const t=document.querySelector('[aria-label="Type a message"]'),b=document.querySelector('[aria-label="Send encrypted message"]');return t.value.length>1000&&t.clientHeight>44&&t.clientHeight<=113&&b.getBoundingClientRect().bottom<=innerHeight+1&&b.getBoundingClientRect().right<=innerWidth+1&&document.documentElement.scrollWidth<=innerWidth+1})()`),'Long text composer and reduced keyboard viewport');
  await evaluate(`document.querySelector('[aria-label="Send encrypted message"]').click()`);
  await waitUntil(()=>evaluate(`(()=>{const bubble=[...document.querySelectorAll('.paksap-message-bubble')].find(b=>b.textContent.includes('Large mobile draft'));return !!bubble&&bubble.getBoundingClientRect().left>=0&&bubble.getBoundingClientRect().right<=innerWidth+1&&bubble.scrollWidth<=bubble.clientWidth+1})()`),'Unbroken long message stays within its bubble');
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:640,deviceScaleFactor:1,mobile:false});
  console.log('Long draft wraps, long message stays within bubble, composer fits shortened viewport: PASS');

  await waitUntil(()=>evaluate("Array.from(document.querySelectorAll('main p')).some(p=>p.textContent==='Quick tools fixture')"),'test message visible');
  await evaluate("Array.from(document.querySelectorAll('main button')).find(b=>b.textContent.trim()==='Find').click()");
  await waitUntil(()=>evaluate("!!document.querySelector('[aria-label=\"Find messages in this chat\"]')"),'chat search field');
  await evaluate(`(()=>{const input=document.querySelector('[aria-label="Find messages in this chat"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Quick tools fixture');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await waitUntil(()=>evaluate("document.querySelector('[aria-label=\"Find messages in this chat\"]').value==='Quick tools fixture' && !document.querySelector('main').textContent.includes('Test encrypted messaging and voice or video calls with Echo Vault.')"),'search filters message canvas');
  await evaluate("document.querySelector('[aria-label=\"Clear chat search\"]').click()");
  await evaluate("Array.from(document.querySelectorAll('main button')).find(b=>b.textContent.includes('Copy & save chat')).click()");
  await waitUntil(()=>evaluate("!!document.querySelector('[aria-label=\"Chat transcript preview\"]')"),'chat export dialog');
  const chatCopy=await evaluate(`(()=>{const preview=document.querySelector('[aria-label="Chat transcript preview"]');const dialog=document.querySelector('[aria-label="Copy or save chat"]');return {text:preview.value.includes('Quick tools fixture'),privacy:dialog.textContent.includes('not encrypted'),button:Array.from(dialog.querySelectorAll('button')).some(b=>b.textContent.includes('Save image')&&!b.disabled),fits:document.documentElement.scrollWidth<=innerWidth+1&&dialog.getBoundingClientRect().right<=innerWidth+1}})()`);
  if(!chatCopy.text||!chatCopy.privacy||!chatCopy.button||!chatCopy.fits)throw new Error('Chat export UI regression: '+JSON.stringify(chatCopy));
  const imageValid=await evaluate(`(async()=>{const {chatImage}=await import('/src/services/chatExport.ts');const blob=await chatImage([{id:'1',senderUid:'a',recipientUid:'b',plaintext:'Image fixture',msgType:'text',status:'read',verifiedSignature:true,ratchetCounter:0,expiresAtMs:0,createdAtMs:Date.now()}],'a','b','Fixture');const bytes=new Uint8Array(await blob.arrayBuffer());return blob.type==='image/png'&&bytes[0]===137&&bytes[1]===80&&bytes.length>100;})()`);
  if(!imageValid)throw new Error('Local PNG copy was not generated');
  await evaluate("document.querySelector('[aria-label=\"Close chat export\"]').click()");
  console.log('Chat search, scoped local transcript, private export dialog at 320px and PNG image generation: PASS');
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:640,deviceScaleFactor:1,mobile:false});
  await evaluate(`document.querySelector('[aria-label="Back to chats"]').click()`);
  await evaluate(`document.querySelector('.paksap-mobile-nav [data-nav=calls]').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Delete call with Echo fixture"]')`),'Call history controls');
  await evaluate(`document.querySelector('[aria-label="Delete call with Echo fixture"]').click()`);
  await waitUntil(()=>evaluate(`!document.querySelector('[aria-label="Delete call with Echo fixture"]')&&!!document.querySelector('[aria-label="Delete call with Second fixture"]')`),'Delete one call record');
  const remaining=await evaluate(`(async()=>{const {restoreOwnedUser,loadOwnedWorkspace}=await import('/src/services/ownedAccountClient.ts');const user=await restoreOwnedUser();if(!user)return [];return (await loadOwnedWorkspace(user)).calls.map(c=>c.id);})()`);
  if(remaining.length!==1||remaining[0]!=='fixture-log-two')throw new Error('Individual call removal did not persist: '+JSON.stringify(remaining));
  // Confirm an explicit delete-all selection without touching real user data.
  await evaluate(`window.confirm=()=>true;Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Clear call history')).click()`);
  await waitUntil(()=>evaluate(`!document.querySelector('[aria-label="Delete call with Second fixture"]')&&document.body.textContent.includes('Call history cleared.')`),'Clear all call records');
  const cleared=await evaluate(`(async()=>{const {restoreOwnedUser,loadOwnedWorkspace}=await import('/src/services/ownedAccountClient.ts');const user=await restoreOwnedUser();return !!user&&(await loadOwnedWorkspace(user)).calls.length===0;})()`);
  if(!cleared)throw new Error('Clear all call logs did not persist');
  await evaluate(`document.querySelector('.paksap-mobile-nav [data-nav=settings]').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="App appearance"]')`),'Settings appearance');
  // The app must fill the actual viewport; Settings owns exactly one scroll.
  for(const [width,height] of [[320,640],[390,844],[1440,900]]){
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await waitUntil(()=>evaluate(`innerWidth===${width}&&innerHeight===${height}`),'Settings viewport');
    const fit=await evaluate(`(()=>{const app=document.querySelector('.paksap-workspace'),scroll=document.querySelector('.paksap-settings-scroll'),nav=document.querySelector('.paksap-mobile-nav'),last=document.querySelector('.paksap-settings-content').lastElementChild;scroll.scrollTop=1e6;const a=app.getBoundingClientRect(),v=scroll.getBoundingClientRect(),l=last.getBoundingClientRect();return {app:Math.abs(a.bottom-innerHeight)<=1,nav:innerWidth>=960||Math.abs(nav.getBoundingClientRect().bottom-a.bottom)<=1,document:window.scrollY===0&&document.documentElement.scrollHeight<=innerHeight+1,bottom:Math.abs(l.bottom-v.bottom)<=2,icons:[...document.querySelectorAll('[data-nav] .paksap-nav-glyph svg')].length>=5};})()`);
    if(!Object.values(fit).every(Boolean))throw new Error('Settings viewport '+width+'px: '+JSON.stringify(fit));
  }
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:640,deviceScaleFactor:1,mobile:false});
  console.log('Settings single scroll, viewport and signature navigation (mobile and desktop): PASS');

  await evaluate(`Array.from(document.querySelectorAll('[aria-label="App appearance"] button')).find(b=>b.textContent==='light').click()`);
  await waitUntil(()=>evaluate(`document.documentElement.dataset.paksapTheme==='light'`),'Light appearance');
  // Real wallpaper upload and account-local encrypted persistence.
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Upload chat background"]')&&!document.querySelector('[aria-label="Upload chat background"]').disabled`),'Wallpaper controls ready');
  await evaluate(`(async()=>{const input=document.querySelector('[aria-label="Upload chat background"]'),canvas=document.createElement('canvas');canvas.width=64;canvas.height=48;const ctx=canvas.getContext('2d');ctx.fillStyle='#2459a1';ctx.fillRect(0,0,64,48);const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));const dt=new DataTransfer();dt.items.add(new File([blob],'wallpaper-fixture.png',{type:'image/png'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await waitUntil(()=>evaluate(`document.querySelector('[aria-label="Chat wallpaper preview"]')?.dataset.custom==='true'&&document.querySelector('[aria-label="Chat wallpaper"]')?.textContent.includes('Chat wallpaper saved.')`),'Wallpaper preview updates');
  const wallpaperStored=await evaluate(`(async()=>{const {restoreOwnedUser}=await import('/src/services/ownedAccountClient.ts');const {loadChatWallpaper}=await import('/src/services/chatWallpaper.ts');const user=await restoreOwnedUser();return !!user&&(await loadChatWallpaper(user.uid)).startsWith('data:image/jpeg;base64,')&&!(await loadChatWallpaper('other_account_fixture'));})()`);
  if(!wallpaperStored)throw new Error('Wallpaper storage or account scoping failed');
  await evaluate(`document.querySelector('.paksap-mobile-nav [data-nav=chats]').click()`);
  await waitUntil(()=>evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.includes('Paksap Echo Vault'))`),'Chat list after changing wallpaper');
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Paksap Echo Vault')).click()`);
  await waitUntil(()=>evaluate(`document.querySelector('.paksap-message-canvas')?.dataset.custom==='true'`),'Custom wallpaper applied to conversation');
  const lightCanvas=await evaluate(`getComputedStyle(document.querySelector('.paksap-message-canvas')).backgroundColor`);
  if(lightCanvas!=='rgb(255, 255, 255)')throw new Error('Light theme chat canvas is not white: '+lightCanvas);
  await evaluate(`window.dispatchEvent(new Event('paksap:navigate-back'))`);
  await waitUntil(()=>evaluate(`document.querySelector('.paksap-mobile-nav [data-nav=settings]')?.getClientRects().length>0`),'Return to navigation');
  await evaluate(`document.querySelector('.paksap-mobile-nav [data-nav=settings]').click()`);
  await waitUntil(()=>evaluate(`document.querySelector('[aria-label="Chat wallpaper preview"]')?.dataset.custom==='true'`),'Custom wallpaper retained in Settings');
  await evaluate(`Array.from(document.querySelectorAll('[aria-label="Chat wallpaper"] button')).find(b=>b.textContent.trim()==='Restore default').click()`);
  await waitUntil(()=>evaluate(`document.querySelector('[aria-label="Chat wallpaper preview"]')?.dataset.custom==='false'&&document.querySelector('[aria-label="Chat wallpaper"]')?.textContent.includes('Default PakSAP wallpaper restored.')`),'Default wallpaper restored');
  const defaultCleared=await evaluate(`(async()=>{const {restoreOwnedUser}=await import('/src/services/ownedAccountClient.ts');const {loadChatWallpaper}=await import('/src/services/chatWallpaper.ts');return !(await loadChatWallpaper((await restoreOwnedUser()).uid));})()`);
  if(!defaultCleared)throw new Error('Restore default did not remove the persisted wallpaper');
  console.log('Wallpaper upload, canvas rendering, white theme, account-scoped storage and restore default: PASS');
  // A separate browser's credential gets a separate revocable session.
  const secondLogin=await accountStore.login({username:'browser_fixture',password:'Fixture-only passphrase 2026'},'Android Chrome');
  // Settings queries permission state without capturing media. Explicitly test individual requests.
  await evaluate(`(()=>{const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);window.permissionTests=[];navigator.mediaDevices.getUserMedia=async constraints=>{const stream=await original(constraints);window.permissionTests.push({constraints,tracks:stream.getTracks()});return stream;};})()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Device permissions"]')`),'Device permissions panel');
  if(await evaluate('window.permissionTests.length')!==0)throw new Error('Settings automatically captured media');
  await evaluate(`document.querySelector('[aria-label="Allow camera"]').click()`);
  await waitUntil(()=>evaluate(`window.permissionTests.length===1&&window.permissionTests[0].tracks.every(t=>t.readyState==='ended')&&!document.querySelector('[aria-label="Allow microphone"]').disabled`),'Camera permission test immediately stops capture');
  await evaluate(`document.querySelector('[aria-label="Allow microphone"]').click()`);
  await waitUntil(()=>evaluate(`window.permissionTests.length===2&&window.permissionTests[1].tracks.every(t=>t.readyState==='ended')`),'Microphone permission test immediately stops capture');
  const permissionScope=await evaluate(`window.permissionTests[0].constraints.video===true&&window.permissionTests[0].constraints.audio===false&&window.permissionTests[1].constraints.audio===true&&window.permissionTests[1].constraints.video===false`);
  if(!permissionScope)throw new Error('Permission test requested unrelated media');
  const permissionFits=await evaluate(`document.querySelector('[aria-label="Device permissions"]').getBoundingClientRect().right<=innerWidth+1&&document.documentElement.scrollWidth<=innerWidth+1`);
  if(!permissionFits)throw new Error('Device permissions panel overflows narrow screen');
  console.log('Device permission requests are explicit and scoped, media test tracks stop immediately, narrow layout: PASS');
  await evaluate(`document.querySelector('[aria-label="Refresh account logins"]').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Sign out Android · Chrome"]')`),'Other signed-in browser listed');
  await evaluate(`window.confirm=()=>true; document.querySelector('[aria-label="Sign out Android · Chrome"]').click()`);
  await waitUntil(()=>evaluate(`!document.querySelector('[aria-label="Sign out Android · Chrome"]')&&document.body.textContent.includes('1 other login signed out.')`),'Other browser signed out');
  if(accountStore.verify(secondLogin.token))throw new Error('Other browser session remained valid after revocation');
  console.log('Account login list, individual logout and persisted server session revocation: PASS');
  const lockFit=await evaluate(`(()=>{const pin=Array.from(document.querySelectorAll('input')).find(i=>i.placeholder.includes('Screen Lock PIN'));if(!pin)return false;const button=pin.closest('form').querySelector('button');return pin.getBoundingClientRect().right<=innerWidth+1&&button.getBoundingClientRect().right<=innerWidth+1&&pin.getBoundingClientRect().width>100&&document.documentElement.scrollWidth<=innerWidth+1})()`);
  if(!lockFit)throw new Error('Screen Lock controls overflow on narrow mobile screen');
  await evaluate(`Array.from(document.querySelectorAll('[aria-label="App appearance"] button')).find(b=>b.textContent==='dark').click()`);
  await waitUntil(()=>evaluate(`document.documentElement.dataset.paksapTheme==='dark'`),'Dark appearance');
  console.log('Call log individual and clear-all deletion, light/dark setting and narrow-screen lock alignment: PASS');
  // Create a persistent group without requesting the microphone or entering a call.
  await evaluate(`document.querySelector('.paksap-mobile-nav [data-nav=chats]').click()`);
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Group calls').click()`);
  await waitUntil(()=>evaluate(`!!document.getElementById('new-group-name')`),'Group creation screen');
  await evaluate(`(()=>{const input=document.getElementById('new-group-name');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Mobile group fixture');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await waitUntil(()=>evaluate(`!Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Create group').disabled`),'Group name entered');
  const beforePermissionTests=await evaluate('window.permissionTests.length');
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Create group').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Group settings"]')&&document.querySelector('[aria-label="Group settings"]').textContent.includes('Admin')`),'Creator is admin');
  if(await evaluate('window.permissionTests.length')!==beforePermissionTests)throw Error('Group creation activated microphone without calling');
  const groupSaved=await evaluate(`(async()=>{const {restoreOwnedUser}=await import('/src/services/ownedAccountClient.ts');const {loadSavedGroups}=await import('/src/services/managedGroups.ts');const u=await restoreOwnedUser();return (await loadSavedGroups(u.uid)).some(g=>g.name==='Mobile group fixture'&&g.adminUid===u.uid&&g.members.length===1&&g.ticket.length>20)})()`);
  if(!groupSaved)throw Error('Creator group data not saved locally');
  await evaluate(`document.querySelector('[aria-label="Close group calls"]').click()`);
  console.log('Managed group creation, local admin role and settings, no implicit microphone capture: PASS');
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Paksap Echo Vault')).click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Start encrypted video call"]')`),'Echo conversation selected');
  // Start a real local Echo video call, share a synthetic test stream, and
  // open the encrypted chat without replacing or closing the peer connection.
  await send('Emulation.setDeviceMetricsOverride',{width:360,height:740,deviceScaleFactor:1,mobile:false});
  await evaluate(`document.querySelector('[aria-label="Start encrypted video call"]').click()`);
  await waitUntil(()=>evaluate(`(()=>{const v=document.querySelector('[data-video-tile=remote] video');return v&&v.videoWidth>0&&!!document.querySelector('[aria-label="Chat during call"]')})()`),'Echo video is connected and chat button is visible',45000);
  // Exercise the front/back button through the real live Echo connection.
  // The fixture has no physical rear lens: supply camera streams for exact
  // facing requests and verify their actual negotiated sender and preview.
  await evaluate(`(()=>{const media=navigator.mediaDevices,local=document.querySelector('[data-video-tile=local] video').srcObject;window.fixtureOldCamera=local.getVideoTracks()[0];window.fixtureCameraAudio=local.getAudioTracks()[0];window.fixtureCameraGetMedia=media.getUserMedia;window.fixtureCameraTracks=[];window.fixtureCameraReplacements=[];window.fixtureCameraReplaceOriginal=RTCRtpSender.prototype.replaceTrack;RTCRtpSender.prototype.replaceTrack=function(track){window.fixtureCameraReplacements.push(track);return window.fixtureCameraReplaceOriginal.call(this,track)};media.getUserMedia=async function(c){const facing=c.video?.facingMode?.exact;if(!facing)return window.fixtureCameraGetMedia.call(this,c);if(c.audio!==false)throw Error('Camera switch requested microphone');const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;const ctx=canvas.getContext('2d');ctx.fillStyle=facing==='environment'?'#1249dd':'#dd4912';ctx.fillRect(0,0,640,360);const stream=canvas.captureStream(20),track=stream.getVideoTracks()[0],settings=track.getSettings.bind(track);Object.defineProperty(track,'getSettings',{value:()=>({...settings(),facingMode:facing,deviceId:'fixture-'+facing})});window.fixtureCameraTracks.push(track);window.fixtureCameraCanvas=canvas;return stream};document.querySelector('[aria-label="Switch to back camera"]').click()})()`);
  await waitUntil(()=>evaluate(`(()=>{const video=document.querySelector('[data-video-tile=local] video'),rear=window.fixtureCameraTracks[0];return !!rear&&video?.srcObject?.getVideoTracks()[0]===rear&&video.srcObject.getAudioTracks()[0]===window.fixtureCameraAudio&&window.fixtureOldCamera.readyState==='ended'&&window.fixtureCameraReplacements.filter(t=>t===rear).length>=2&&!video.classList.contains('-scale-x-100')&&!!document.querySelector('[aria-label="Switch to front camera"]')})()`),'Back camera reaches both Echo video senders and is not mirrored');
  await evaluate(`document.querySelector('[aria-label="Switch to front camera"]').click()`);
  await waitUntil(()=>evaluate(`(()=>{const video=document.querySelector('[data-video-tile=local] video'),front=window.fixtureCameraTracks[1];return !!front&&video?.srcObject?.getVideoTracks()[0]===front&&window.fixtureCameraTracks[0].readyState==='ended'&&window.fixtureCameraReplacements.filter(t=>t===front).length>=2&&video.classList.contains('-scale-x-100')&&!!document.querySelector('[aria-label="Switch to back camera"]')})()`),'Front camera is restored during the same call');
  await evaluate(`(()=>{navigator.mediaDevices.getUserMedia=window.fixtureCameraGetMedia;RTCRtpSender.prototype.replaceTrack=window.fixtureCameraReplaceOriginal})()`);
  console.log('Camera flip: back/front tracks really replaced the live Echo senders, microphone unchanged, rear preview not mirrored: PASS');
  await evaluate(`(()=>{const media=navigator.mediaDevices;window.originalDisplayMedia=media.getDisplayMedia;Object.defineProperty(media,'getDisplayMedia',{configurable:true,value:undefined});document.querySelector('[aria-label="Share screen"]').click()})()`);
  await waitUntil(()=>evaluate(`document.body.textContent.includes('Screen capture is not available in this browser')`),'Unsupported screenshare is explained');
  await evaluate(`(()=>{document.querySelector('[aria-label="Dismiss alert"]')?.click();const media=navigator.mediaDevices;Object.defineProperty(media,'getDisplayMedia',{configurable:true,value:async()=>{const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;const ctx=canvas.getContext('2d');ctx.fillStyle='#119977';ctx.fillRect(0,0,640,360);const stream=canvas.captureStream(15);window.fixtureScreenTrack=stream.getVideoTracks()[0];return stream}});window.fixtureReplacedTracks=[];window.fixtureReplaceOriginal=RTCRtpSender.prototype.replaceTrack;RTCRtpSender.prototype.replaceTrack=function(track){window.fixtureReplacedTracks.push(track);return window.fixtureReplaceOriginal.call(this,track);};document.querySelector('[aria-label="Share screen"]').click()})()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Stop screen sharing"]')&&window.fixtureReplacedTracks.includes(window.fixtureScreenTrack)`),'Captured screen actually replaces negotiated video sender');
  await evaluate(`document.querySelector('[aria-label="Stop screen sharing"]').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Share screen"]')&&window.fixtureScreenTrack.readyState==='ended'&&window.fixtureReplacedTracks.length>=2`),'Share stop restores camera and stops capture');
  await evaluate(`(()=>{Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:window.originalDisplayMedia,configurable:true});RTCRtpSender.prototype.replaceTrack=window.fixtureReplaceOriginal;document.querySelector('[aria-label="Chat during call"]').click()})()`);
  await waitUntil(()=>evaluate(`(()=>{const v=document.querySelector('.paksap-call-mini-video video');const input=document.querySelector('[aria-label="Type a message"]'),button=document.querySelector('[aria-label="Send encrypted message"]');return v&&v.videoWidth>0&&input.getBoundingClientRect().width>0&&!document.querySelector('.paksap-call-overlay')&&document.querySelector('.paksap-call-mini').getBoundingClientRect().bottom<button.getBoundingClientRect().top})()`),'Live floating video with usable composer');
  await evaluate(`(()=>{const input=document.querySelector('[aria-label="Type a message"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Chat during video fixture');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await waitUntil(()=>evaluate(`!document.querySelector('[aria-label="Send encrypted message"]').disabled`),'In-call message ready');
  await evaluate(`document.querySelector('[aria-label="Send encrypted message"]').click()`);
  await waitUntil(()=>evaluate(`document.querySelector('.paksap-call-mini-video video').videoWidth>0&&[...document.querySelectorAll('main p')].some(p=>p.textContent==='Chat during video fixture')`),'In-call chat message appears while video continues');
  await evaluate(`document.querySelector('[aria-label="Return to full video call"]').click()`);
  await waitUntil(()=>evaluate(`document.querySelector('[data-video-tile=remote] video')?.videoWidth>0`),'Full video restored after chatting');
  await evaluate(`document.querySelector('[aria-label="End call"]').click()`);
  await waitUntil(()=>evaluate(`!document.querySelector('.paksap-call-overlay')&&!document.querySelector('.paksap-call-mini')`),'Call ended');
  console.log('Connected call: explicit unsupported sharing feedback, synthetic screen track actually sent, camera restored, live floating video and chat composer: PASS');

  await evaluate(`document.querySelector('[aria-label="Back to chats"]').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('.paksap-mobile-nav [data-nav=contacts]')`),'Mobile navigation restored');
  await evaluate(`document.querySelector('.paksap-mobile-nav [data-nav=contacts]').click()`);
  await waitUntil(()=>evaluate(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Share my ID'))`),'Share ID action available');
  const shareCheck=await evaluate(`(async()=>{const original=Object.getOwnPropertyDescriptor(navigator,'share');Object.defineProperty(navigator,'share',{configurable:true,value:undefined});const old=window.PaksapChatExport;window.fixtureShared='';window.PaksapChatExport={copyChatText(text){window.fixtureShared=text;return true}};[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Share my ID')).click();await new Promise(r=>setTimeout(r,150));window.PaksapChatExport=old;if(original)Object.defineProperty(navigator,'share',original);else delete navigator.share;return window.fixtureShared.includes('My ID: PK-')&&window.fixtureShared.includes('/#connect=PK-')&&document.body.textContent.includes('Invitation copied');})()`);
  if(!shareCheck)throw new Error('Share ID clipboard fallback failed');
  console.log('Share ID action copies a usable invitation when system share is unavailable: PASS');
  // Simulate a valid signed-in user whose original browser keys are absent.
  // Only a deliberate re-verification may activate the new browser.
  const lost=await evaluate(`(async()=>{const {authenticateOwned,publishOwnedProfile}=await import('/src/services/ownedAccountClient.ts');const {generateIdentityBundle}=await import('/src/crypto/paksapCrypto.ts');const user=await authenticateOwned({username:'recovery_fixture',displayName:'Recovery Fixture',password:'Recovery fixture passphrase 2026'},true);const p=await publishOwnedProfile(user,await generateIdentityBundle());return {uid:user.uid,code:p.paksapCode,fingerprint:p.keyFingerprint};})()`);
  await send('Page.reload',{ignoreCache:true});
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Activate this browser"]')`),'Signed-in browser without the original keys');
  await dismissStartupPermissionSetup();
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Activate this browser').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="Activate this browser"] input[type=password]')`),'Explicit identity recovery confirmation');
  const initiallyDisabled=await evaluate(`Array.from(document.querySelectorAll('[aria-label="Activate this browser"] button')).find(b=>b.textContent==='Verify and activate').disabled`);
  if(!initiallyDisabled)throw new Error('Recovery enabled without explicit confirmation');
  await evaluate(`(()=>{const panel=document.querySelector('[aria-label="Activate this browser"]');panel.querySelector('input[type=checkbox]').click();const pass=panel.querySelector('input[type=password]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(pass,'Recovery fixture passphrase 2026');pass.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await waitUntil(()=>evaluate(`!Array.from(document.querySelectorAll('[aria-label="Activate this browser"] button')).find(b=>b.textContent==='Verify and activate').disabled`),'Recovery confirmed');
  await evaluate(`Array.from(document.querySelectorAll('[aria-label="Activate this browser"] button')).find(b=>b.textContent==='Verify and activate').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('.paksap-mobile-nav [data-nav=settings]')&&!document.querySelector('[aria-label="Activate this browser"]')`),'Recovery opens the full messaging app');
  const recovered=accountStore.profiles.own(lost.uid);
  if(!recovered||recovered.paksapCode!==lost.code||recovered.keyFingerprint===lost.fingerprint)throw new Error('Recovery did not preserve PAKSAP ID and update registered keys');
  await evaluate(`document.querySelector('.paksap-mobile-nav [data-nav=settings]').click()`);
  await waitUntil(()=>evaluate(`!!document.querySelector('[aria-label="App appearance"]')`),'Recovered settings');
  const identifierHidden=await evaluate(`!document.body.textContent.includes('@recovery_fixture')`);
  if(!identifierHidden)throw new Error('Internal account identifier is visible');
  console.log('Missing-key browser recovery, explicit confirmation, full app access, stable account code, hidden internal identifier: PASS');
  console.log('PAKSAP real-browser fixture: PASS');
} finally {
  if(socket) socket.close();
  if(browser && browser.exitCode===null){
    browser.kill('SIGTERM');
    await Promise.race([once(browser,'exit'),sleep(3000)]);
    if(browser.exitCode===null) browser.kill('SIGKILL');
  }
  if(wss) for(const client of wss.clients) client.terminate();
  if(wss) await new Promise(resolve=>wss.close(resolve));
  if(vite) await vite.close();
  if(server?.listening) {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  accountStore?.close();
  rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
