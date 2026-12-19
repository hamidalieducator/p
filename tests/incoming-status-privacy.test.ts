import test from 'node:test';
import assert from 'node:assert/strict';
import {incomingStatusAllowed,fixedParentPolicy,createStatusPinLock,verifyStatusPin,validIncomingPolicy,validStatusLock} from '../src/services/incomingStatusPrivacy';
const a='pk_'+ 'a'.repeat(32),b='pk_'+ 'b'.repeat(32),c='pk_'+ 'c'.repeat(32);
test('incoming privacy blocks strangers, excluded contacts, and blocked contacts appropriately',()=>{
  assert.equal(incomingStatusAllowed({mode:'everyone',uids:[]},a,false,false),true);
  assert.equal(incomingStatusAllowed({mode:'contacts',uids:[]},a,false,false),false);
  assert.equal(incomingStatusAllowed({mode:'except',uids:[a]},a,true,false),false);
  assert.equal(incomingStatusAllowed({mode:'except',uids:[a]},b,true,false),true);
  assert.equal(incomingStatusAllowed({mode:'selected',uids:[a]},a,true,false),true);
  assert.equal(incomingStatusAllowed({mode:'selected',uids:[a]},a,false,false),false);
  assert.equal(incomingStatusAllowed({mode:'selected',uids:[a]},a,true,true),false);
  assert.equal(incomingStatusAllowed({mode:'nobody',uids:[]},a,true,false),false);
  assert.equal(validIncomingPolicy({mode:'selected',uids:['invalid']}),false);
});
test('parent lock freezes the approved contact roster, including exclusions',()=>{
  const locked=fixedParentPolicy({mode:'except',uids:[b]},[a,b]);
  assert.deepEqual(locked,{mode:'selected',uids:[a]});
  assert.equal(incomingStatusAllowed(locked,c,true,false),false);
  assert.equal(incomingStatusAllowed(locked,a,true,false),true);
  assert.deepEqual(fixedParentPolicy({mode:'nobody',uids:[]},[a]),{mode:'nobody',uids:[]});
});
test('parent PIN is salted, checked and rate limited',async()=>{
  const pin='123456', lock=await createStatusPinLock(pin);
  assert.equal(validStatusLock(lock),true);
  assert.notEqual(lock.digest,pin);
  assert.notEqual((await createStatusPinLock(pin)).digest,lock.digest);
  assert.equal((await verifyStatusPin(pin,lock)).ok,true);
  let current=lock;
  for(let i=0;i<5;i++){const result=await verifyStatusPin('999999',current,1000);assert.equal(result.ok,false);current=result.lock;}
  await assert.rejects(verifyStatusPin(pin,current,1001),/Too many attempts/);
  assert.equal((await verifyStatusPin(pin,current,current.blockedUntil+1)).ok,true);
  await assert.rejects(createStatusPinLock('1234'),/6–12/);
});
