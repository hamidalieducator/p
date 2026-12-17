import test from 'node:test';
import assert from 'node:assert/strict';
import {chatTranscript,exportableMessages,imageChatEntries,conversationMessages,messageSearchText} from '../src/services/chatExport';
import type {DecryptedMessage} from '../src/types/paksap';
const make=(updates:Partial<DecryptedMessage>={}):DecryptedMessage=>({id:'m',senderUid:'my',recipientUid:'peer',plaintext:'A local message',msgType:'text',status:'delivered',verifiedSignature:true,ratchetCounter:0,expiresAtMs:0,createdAtMs:1234567890,...updates});
test('chat copy is scoped to the current conversation and skips disappearing and system messages',()=>{
 const messages=[make(),make({senderUid:'peer',recipientUid:'my',plaintext:'reply'}),make({recipientUid:'stranger',plaintext:'MUST NOT LEAK'}),make({expiresAtMs:Date.now()+60000,plaintext:'DISAPPEARING'}),make({msgType:'key_notice',plaintext:'INTERNAL'})];
 assert.equal(conversationMessages(messages,'my','peer').length,4);
 assert.equal(exportableMessages(messages,'my','peer').length,2);
 const transcript=chatTranscript(messages,'my','peer','Peer');
 assert.match(transcript,/You: A local message/);assert.match(transcript,/Peer: reply/);
 assert.doesNotMatch(transcript,/MUST NOT LEAK|DISAPPEARING|INTERNAL/);
});
test('chat search and export show attachment labels, never raw encrypted metadata or audio bytes',()=>{
 const file=make({msgType:'file',plaintext:'PAKSAP_FILE_V1:'+JSON.stringify({name:'lesson.pdf',key:'secret',chunks:['secret']})});
 const voice=make({msgType:'voice_note',plaintext:'PAKSAP_VOICE_V1:'+JSON.stringify({data:'SECRET_BASE64'})});
 const malformed=make({msgType:'file',plaintext:'secret'});
 assert.equal(messageSearchText(file),'Attachment: lesson.pdf');
 assert.equal(messageSearchText(voice),'Voice message');
 assert.equal(messageSearchText(malformed),'Attachment');
 assert.doesNotMatch(chatTranscript([file,voice,malformed],'my','peer','Peer'),/secret|SECRET_BASE64/);
});
test('image copy bounds processing to twelve eligible messages and abbreviates long messages',()=>{
 const messages=Array.from({length:20},(_,i)=>make({id:String(i),plaintext:String(i)+'🟢'.repeat(600)}));
 const result=imageChatEntries(messages,'my','peer','Peer');
 assert.equal(result.length,12);assert.ok(result[0].text.startsWith('8'));
 assert.ok(result[0].text.endsWith('…'));assert.equal([...result[0].text].length,281);
});

test('invite sharing invokes native or browser sharing and falls back to clipboard without silently succeeding',async()=>{
 const {shareText}=await import('../src/services/shareText');
 const previousNavigator=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 const data={title:'Invite',url:'https://paksap-production.up.railway.app/#group=fixture'};
 let copied='',shared=0;
 const set=(w:object,n:object)=>{
   Object.defineProperty(globalThis,'window',{configurable:true,value:w});
   Object.defineProperty(globalThis,'navigator',{configurable:true,value:n});
 };
 try{
   set({PaksapChatExport:{shareInvite:(text:string)=>{copied=text;return true}}},{});
   assert.equal(await shareText(data),'opened');assert.equal(copied,data.url);
   set({},{share:async()=>{shared++}});assert.equal(await shareText(data),'shared');assert.equal(shared,1);
   set({PaksapChatExport:{copyChatText:(text:string)=>{copied=text;return true}}},{share:async()=>{throw new DOMException('Cancelled','AbortError')}});
   assert.equal(await shareText(data),'cancelled');
   set({PaksapChatExport:{copyChatText:(text:string)=>{copied=text;return true}}},{share:async()=>{throw Error('unsupported')}});
   assert.equal(await shareText(data),'copied');assert.equal(copied,data.url);
   set({},{clipboard:{writeText:async(text:string)=>{copied=text}}});assert.equal(await shareText(data),'copied');assert.equal(copied,data.url);
   set({},{});assert.equal(await shareText(data),'unavailable');
 }finally{
   if(previousNavigator)Object.defineProperty(globalThis,'navigator',previousNavigator);else Reflect.deleteProperty(globalThis,'navigator');
   if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);else Reflect.deleteProperty(globalThis,'window');
 }
});
