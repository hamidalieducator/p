import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sealBackup,openBackup} from '../src/services/deviceBackup.ts';
const passphrase='Strong fixture backup passphrase';
const archive={version:1 as const,ownerId:'pk_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',records:[],attachments:[]};
test('backup format encrypts identifiers and authenticates ciphertext',async()=>{
  const sealed=await sealBackup(archive,passphrase);
  assert.ok(!(await sealed.text()).includes(archive.ownerId));
  assert.deepEqual(await openBackup(sealed,passphrase),archive);
  const bytes=new Uint8Array(await sealed.arrayBuffer());bytes[bytes.length-1]^=1;
  await assert.rejects(openBackup(new Blob([bytes]),passphrase),/Incorrect backup passphrase or damaged backup/);
});
test('backup rejects incorrect and weak passphrases, foreign format',async()=>{
  await assert.rejects(sealBackup(archive,'short'),/15/);
  const sealed=await sealBackup(archive,passphrase);
  await assert.rejects(openBackup(sealed,'Different long passphrase'),/Incorrect backup passphrase/);
  await assert.rejects(openBackup(new Blob(['X'.repeat(100)]),passphrase),/Select a PAKSAP/);
});

import {makeBackupFile,canShareBackup,sharePreparedBackup} from '../src/services/backupFileExport.ts';

test('prepared file preserves sealed bytes and a stable .paksap filename',async()=>{
  const sealed=await sealBackup(archive,passphrase);
  const file=makeBackupFile(sealed,new Date('2026-01-02T03:04:05.000Z'));
  assert.equal(file.name,'PAKSAP-backup-2026-01-02T03-04-05-000Z.paksap');
  assert.equal(file.type,'application/octet-stream');
  assert.deepEqual(await file.arrayBuffer(),await sealed.arrayBuffer());
  assert.deepEqual(await openBackup(file,passphrase),archive);
});

test('prepared backup invokes share synchronously from a new tap with encrypted bytes',async()=>{
  const file=makeBackupFile(await sealBackup(archive,passphrase));
  let tapped=true,called=false;
  const target={canShare:({files}:ShareData)=>files?.[0]===file,share:async({files}:ShareData)=>{
    assert.equal(tapped,true,'sharing requires a fresh user activation');
    assert.equal(files?.[0],file);called=true;
  }} as unknown as Navigator;
  const pending=sharePreparedBackup(file,target);
  tapped=false;
  assert.equal(called,true,'sharing must start before awaiting anything');
  assert.equal(await pending,'shared');
});

test('blocked or cancelled file sharing leaves the encrypted file usable for download',async()=>{
  const file=makeBackupFile(await sealBackup(archive,passphrase));
  for(const [error,result] of [
    [new DOMException('Permission denied','NotAllowedError'),'download-instead'],
    [new DOMException('Cancelled','AbortError'),'cancelled'],
    [new TypeError('Unsupported file type'),'download-instead'],
  ] as const){
    const target={canShare:()=>true,share:async()=>{throw error;}} as unknown as Navigator;
    assert.equal(await sharePreparedBackup(file,target),result);
    assert.deepEqual(await openBackup(file,passphrase),archive);
  }
  const unavailable={} as Navigator;
  assert.equal(canShareBackup(file,unavailable),false);
  assert.equal(await sharePreparedBackup(file,unavailable),'download-instead');
  const blocked={canShare:()=>{throw new DOMException('Permission denied','NotAllowedError');},share:async()=>{assert.fail('Sharing should not be attempted');}} as unknown as Navigator;
  assert.equal(await sharePreparedBackup(file,blocked),'download-instead');
});

import {isChatWallpaper,wallpaperRecordId} from '../src/services/chatWallpaper.ts';
test('wallpaper records are scoped to one account and only bounded JPEG data URLs are accepted',()=>{
  assert.notEqual(wallpaperRecordId('a'),wallpaperRecordId('b'));
  assert.equal(isChatWallpaper('data:image/jpeg;base64,/9j/AA=='),true);
  for(const invalid of ['',null,'https://example.com/image.jpg','data:image/svg+xml;base64,AAAA','data:image/jpeg;base64,/9j/"bad','data:image/jpeg;base64,/9j/'+'A'.repeat(2_000_001)])assert.equal(isChatWallpaper(invalid),false);
});
