import test from 'node:test';
import assert from 'node:assert/strict';
import {contactPicture,contactPicturePatch} from '../src/services/contactPictures.ts';
import {previewKind,previewManifest,PREVIEW_LIMIT} from '../src/services/attachmentPreview.ts';
import {createEncryptedFileManifest} from '../src/services/paksapFileTransfer.ts';
import {getDeterministicConvId} from '../src/services/paksapPrivacy.ts';
const custom='data:image/jpeg;base64,/9j/AAAA';
test('private contact picture preferences override global safely, without changing public profile',()=>{
  assert.equal(contactPicture(undefined,'original',false),'original');
  assert.equal(contactPicture(undefined,'original',true),'');
  assert.equal(contactPicture(contactPicturePatch('hidden'),'original',false),'');
  assert.equal(contactPicture(contactPicturePatch('original'),'original',true),'original');
  assert.equal(contactPicture(contactPicturePatch('original'),'',true),''); // owner denies original
  assert.equal(contactPicture(contactPicturePatch('custom',custom),'original',true),custom);
  assert.equal(contactPicture(contactPicturePatch('custom',custom),'original',false,true),'');
  assert.equal(contactPicture(contactPicturePatch('default'),'original',true),'');
  assert.throws(()=>contactPicturePatch('custom','javascript:alert(1)'));
});
test('attachment preview allows safe bounded formats and disallows active documents and oversized content',()=>{
  assert.equal(previewKind('image/jpeg',2000),'image');
  assert.equal(previewKind('text/plain',2000),'text');
  assert.equal(previewKind('audio/webm',2000),'audio');
  assert.equal(previewKind('video/mp4',2000),'video');
  for(const mime of ['image/svg+xml','text/html','application/javascript','application/pdf','application/zip','application/octet-stream','__proto__'])assert.equal(previewKind(mime,2000),null);
  assert.equal(previewKind('image/png',PREVIEW_LIMIT+1),null);
  assert.equal(previewKind('text/plain',1024*1024+1),null);
});
test('preview descriptor is bound to the exact sender and recipient conversation',async()=>{
  const sender='alice',recipient='bob',conversationId=getDeterministicConvId(sender,recipient);
  const manifest=await createEncryptedFileManifest({file:new File(['hello'],'notes.txt',{type:'text/plain'}),conversationId,senderUid:sender,recipientUid:recipient});
  const descriptor='PAKSAP_FILE_V1:'+JSON.stringify(manifest);
  assert.equal(previewManifest(descriptor,sender,recipient).fileId,manifest.fileId);
  assert.throws(()=>previewManifest(descriptor,recipient,sender),/misaddressed/);
  assert.throws(()=>previewManifest(descriptor,'mallory',recipient),/misaddressed/);
  assert.throws(()=>previewManifest('invalid',sender,recipient));
});
