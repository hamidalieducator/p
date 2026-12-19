import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const read=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');

test('direct APK and browser-managed installation are separate choices; no silent installation',()=>{
  const page=read('public/downloads.html');
  const script=read('public/install-app.js');
  const manifest=read('android/app/src/main/AndroidManifest.xml');
  assert.match(page,/id="download-android-apk" href="https:\/\/github\.com\/hamidalieducator\/p\/releases\/download\/downloads\/paksap-android\.apk"/);
  assert.match(page,/id="install-web-app" type="button"/);
  assert.match(script,/document\.addEventListener\('click'/);
  assert.match(script,/await prompt\.prompt\(\)/);
  assert.match(script,/appinstalled/);
  assert.doesNotMatch(manifest,/REQUEST_INSTALL_PACKAGES|MANAGE_EXTERNAL_STORAGE|READ_CONTACTS|READ_SMS|ACCESS_BACKGROUND_LOCATION/);
  assert.match(page,/Do not turn off device security/);
});

test('production release is gated on the verified persistent signing certificate',()=>{
  const ci=read('.github/workflows/ci.yml');
  assert.match(ci,/ANDROID_PUBLIC_READY: \x24\{\{ needs\.verify\.outputs\.android_release_ready \}\}/);
  assert.match(ci,/if \[\[ "\$ANDROID_PUBLIC_READY" == true \]\]; then\s+cp android-download\/paksap-android\.apk release-files\//);
  assert.match(ci,/else[\s\S]*?PREVIEW="paksap-android-preview-/);
  assert.match(ci,/needs\.windows-desktop\.result == 'success'/);
  assert.match(ci,/\[\[ "\$CERT" == "\$PAKSAP_ANDROID_EXPECTED_CERT" \]\]/);
  assert.match(ci,/github\.ref == 'refs\/heads\/main' && secrets\.PAKSAP_ANDROID_KEYSTORE_BASE64/);
  assert.match(ci,/assembleRelease bundleRelease/);
  assert.match(ci,/public_ready=false/);
});

test('incomplete release signing fails instead of generating a substitute certificate',()=>{
  const temp=mkdtempSync(join(tmpdir(),'paksap-signing-test-'));
  try {
    const result=spawnSync('bash',[new URL('../scripts/prepare-android-signing.sh',import.meta.url).pathname],{
      env:{...process.env,RUNNER_TEMP:temp,GITHUB_ENV:join(temp,'env'),GITHUB_OUTPUT:join(temp,'output'),ANDROID_KEYSTORE_B64:'',ANDROID_KEYSTORE_PASSWORD:'',ANDROID_KEY_ALIAS:'',ANDROID_SIGNER_SHA256:'f'.repeat(64)},encoding:'utf8'
    });
    assert.equal(result.status,1);
    assert.match(result.stderr,/Incomplete persistent signing configuration/);
  } finally { rmSync(temp,{recursive:true,force:true}); }
});

test('certificate parser accepts old and new apksigner formats but rejects ambiguity',()=>{
  const temp=mkdtempSync(join(tmpdir(),'paksap-cert-test-'));
  const file=join(temp,'cert.txt'), sha='a'.repeat(64);
  const check=(log:string)=>{writeFileSync(file,log);return spawnSync('bash',[new URL('../scripts/verify-android-certificate.sh',import.meta.url).pathname,file],{encoding:'utf8'});};
  try {
    for(const signer of ['Signer #1','V2 Signer:','V3.1 Signer:']){
      const result=check('Number of signers: 1\n'+signer+' certificate SHA-256 digest: '+sha+'\n');
      assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),sha);
    }
    assert.notEqual(check('Number of signers: 2\nV2 Signer: certificate SHA-256 digest: '+sha+'\n').status,0);
    assert.notEqual(check('Number of signers: 1\nV2 Signer: certificate SHA-256 digest: '+sha+'\nV3 Signer: certificate SHA-256 digest: '+'b'.repeat(64)+'\n').status,0);
  } finally {rmSync(temp,{recursive:true,force:true});}
});

test('stable package can coexist with legacy app and disposable previews cannot conflict',()=>{
  const gradle=read('android/app/build.gradle');
  const ci=read('.github/workflows/ci.yml');
  assert.match(gradle,/applicationId \(System\.getenv\("PAKSAP_ANDROID_EXPECTED_CERT"\) \? "com\.paksap\.messenger" : "com\.paksap\.messenger\.preview"\)/);
  assert.match(ci,/EXPECTED_PACKAGE=com\.paksap\.messenger[\s\S]+EXPECTED_PACKAGE=com\.paksap\.messenger\.preview/);
  assert.match(ci,/dump badging/);
  assert.match(ci,/github\.event_name == 'workflow_dispatch'/);
  assert.match(read('public/downloads.html'),/Do not remove the old app until you can open and verify your restored messages/);
});
test('owner signing setup requires recoverable backup, rejects pin mismatch and sends secrets via stdin',()=>{
  const script=read('scripts/setup-android-release.sh');
  assert.match(script,/repository certificate is already pinned/);
  assert.match(script,/Local signing key does not match the repository pin/);
  assert.match(script,/BACKED UP/);
  assert.match(script,/base64 < "\$keyfile" \| tr -d .* \| gh secret set PAKSAP_ANDROID_KEYSTORE_BASE64/);
  assert.match(script,/printf '%s' "\$STORE_PASSWORD" \| gh secret set PAKSAP_ANDROID_KEYSTORE_PASSWORD/);
  assert.match(script,/gh workflow run ci\.yml --repo "\$repo" --ref main/);
});

test('native permission handling is explicit, scoped to the trusted app and least privilege',()=>{
  const main=read('android/app/src/main/java/com/paksap/app/MainActivity.java');
  const manifest=read('android/app/src/main/AndroidManifest.xml');
  const windows=read('windows/Paksap.Desktop/MainWindow.xaml.cs');
  const ci=read('.github/workflows/ci.yml');
  for(const permission of ['CAMERA','RECORD_AUDIO','POST_NOTIFICATIONS','ACCESS_FINE_LOCATION','ACCESS_COARSE_LOCATION'])assert.match(manifest,new RegExp('android.permission.'+permission));
  assert.doesNotMatch(manifest,/MANAGE_EXTERNAL_STORAGE|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|READ_CONTACTS|ACCESS_BACKGROUND_LOCATION|FOREGROUND_SERVICE_LOCATION/);
  assert.match(main,/requestPermissions\(needed.toArray/);
  assert.match(main,/onGeolocationPermissionsShowPrompt/);
  assert.match(main,/trusted\(Uri.parse\(origin\)\)/);
  assert.match(windows,/CoreWebView2PermissionKind.Geolocation/);
  // Never allow Google HTML to run in the authenticated, bridge-bearing view.
  assert.match(main,/if \(!request.isForMainFrame\(\)\) return !trusted\(request.getUrl\(\)\)/);
  assert.match(main,/WebView isolated=new WebView\(this\)/);
  assert.match(main,/isolated\.setWebViewClient/);
  assert.doesNotMatch(main,/isolated\.addJavascriptInterface/);
  assert.match(windows,/mapUri.Host == "www.google.com"/);
  assert.match(main,/ACTION_APPLICATION_DETAILS_SETTINGS/);
  assert.match(main,/if\(!foreground\|\|!trustedPage\)return "unavailable"/);
  assert.match(main,/trusted\(request.getOrigin\(\)\)/);
  assert.match(windows,/CoreWebView2PermissionKind.Notifications/);
  assert.match(windows,/MessageBoxButton.YesNo/);
  assert.match(ci,/NSCameraUsageDescription/);
  assert.match(ci,/NSMicrophoneUsageDescription/);
});

test('Android Back and predictive gesture navigate inside PAKSAP; only confirmed exit returns to the launcher',()=>{
  const main=read('android/app/src/main/java/com/paksap/app/MainActivity.java');
  const manifest=read('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest,/android:enableOnBackInvokedCallback="true"/);
  assert.match(main,/registerOnBackInvokedCallback\(OnBackInvokedDispatcher.PRIORITY_DEFAULT,appBackCallback\)/);
  assert.match(main,/unregisterOnBackInvokedCallback\(appBackCallback\)/);
  assert.match(main,/onBackPressed\(\)\{navigateBack\(\);\}/);
  assert.match(main,/dispatchEvent\(new Event\('paksap:navigate-back'\)\)/);
  assert.doesNotMatch(main,/super\.onBackPressed/);
  assert.match(main,/new AppNavigation\(\),"PaksapNavigation"/);
  assert.match(main,/home.addCategory\(Intent.CATEGORY_HOME\)/);
  assert.match(main,/startActivity\(home\)/);
  assert.match(main,/finishAndRemoveTask\(\)/);
  assert.match(main,/setNegativeButton\("Cancel",null\)\.setPositiveButton\("Exit",\(dialog,which\)->exitToHome\(\)\)/);
});

test('launcher prefers transparent faceted mark on platforms that permit it; Apple uses an opaque blue tile',()=>{
  const manifest=JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(manifest.id,'/');assert.equal(manifest.icons.length,2);assert.ok(manifest.icons.every((icon:{src:string;purpose:string})=>icon.purpose==='any'&&icon.src.endsWith('?v=3')));
  assert.doesNotMatch(read('android/app/src/main/AndroidManifest.xml'),/android:roundIcon/);
  for (const [size,name] of [[180,'apple-touch-icon.png'],[167,'apple-touch-icon-167x167.png'],[152,'apple-touch-icon-152x152.png']] as const) {
    const png=readFileSync(new URL('../public/'+name,import.meta.url));
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16),size);
    assert.equal(png.readUInt32BE(20),size);
    assert.equal(png[25],2,'Apple icon must be opaque RGB');
    for (const page of ['index.html','public/downloads.html']) {
      assert.ok(read(page).includes('rel="apple-touch-icon" sizes="'+size+'x'+size+'" href="/'+name+'?v=1"'));
    }
    assert.ok(read('scripts/build-offline-shell.mjs').includes("'"+name+"'"));
  }
  assert.match(read('windows/Paksap.Desktop/Paksap.Desktop.csproj'),/ApplicationIcon>paksap.ico/);
  assert.match(read('windows/Paksap.Desktop/MainWindow.xaml'),/Icon="paksap.ico"/);
  assert.doesNotMatch(read('android/app/src/main/res/values/colors.xml'),/#00A884/i);
});

test('downloads are available on installed sign-in, signed-in workspace and settings',()=>{
  const page=read('public/downloads.html'),panel=read('src/components/AppDownloads.tsx');
  const auth=read('src/components/AuthGate.tsx'),workspace=read('src/App.tsx'),settings=read('src/components/SettingsView.tsx');
  assert.match(auth,/id="paksap-downloads-link" href="\/downloads.html"/);
  assert.match(auth,/<AppDownloads\/>/);
  assert.doesNotMatch(auth,/!installed&&<AppDownloads/);
  assert.match(workspace,/href="\/downloads.html" aria-label="Download PAKSAP apps"/);
  assert.match(settings,/<AppDownloads\/>/);
  for(const id of ['android','ios','windows','macos','linux','chromeos','web']){
    assert.ok(panel.includes("id:'"+id+"'"),'Missing platform '+id);
    assert.ok(page.includes('id="'+id+'"'),'Missing download section '+id);
    assert.ok(page.includes('href="#'+id+'"'),'Missing platform navigation '+id);
  }
});
