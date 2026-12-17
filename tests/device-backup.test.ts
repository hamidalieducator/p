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
