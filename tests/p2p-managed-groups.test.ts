import test from 'node:test';
import assert from 'node:assert/strict';
import {applyGroupUpdate,groupTicketPayload,newGroupRoomId,parseGroupUpdate,GROUP_UPDATE_PREFIX,validManagedGroup,type ManagedGroup} from '../src/services/managedGroups';
import {generateIdentityBundle} from '../src/crypto/paksapCrypto';
import {signCallPayload,verifyCallPayload} from '../src/crypto/paksapCallCrypto';
const admin='admin_1',member='member_1',id='grp_'+'a'.repeat(32);
function fixture(revision=1):ManagedGroup{return {id,name:'Fixture group',description:'Local only',adminUid:admin,members:[{uid:admin,name:'Admin'},{uid:member,name:'Member'}],revision,roomId:newGroupRoomId(admin),ticket:'a'.repeat(32)};}
test('group snapshot requires verified creator and recipient membership; later versions win',()=>{
  const group=fixture();assert.equal(validManagedGroup(group),true);
  const update={kind:'snapshot' as const,group};
  assert.equal(applyGroupUpdate(undefined,member,'impostor',update),undefined);
  assert.equal(applyGroupUpdate(undefined,'outsider',admin,update),undefined);
  const stored=applyGroupUpdate(undefined,member,admin,update)!;assert.equal(stored.adminUid,admin);
  const next=applyGroupUpdate(stored,member,admin,{kind:'snapshot',group:{...group,name:'Renamed',revision:2}})!;
  assert.equal(next.name,'Renamed');assert.equal(applyGroupUpdate(next,member,admin,update),undefined);
  assert.equal(parseGroupUpdate(GROUP_UPDATE_PREFIX+JSON.stringify({kind:'snapshot',group} ))?.kind,'snapshot');
  assert.equal(validManagedGroup({...group,roomId:newGroupRoomId('impostor')}),false);
});
test('removal prevents delayed re-admission; member leave requests cannot impersonate another member',()=>{
  const group=fixture();const removed=applyGroupUpdate(undefined,member,admin,{kind:'removed',id,adminUid:admin,revision:3})!;
  assert.equal(removed.removed,true);assert.equal(applyGroupUpdate(removed,member,admin,{kind:'snapshot',group}),undefined);
  const next=applyGroupUpdate(removed,member,admin,{kind:'snapshot',group:{...group,revision:4}})!;assert.ok(!next.removed);
  assert.equal(applyGroupUpdate(group,admin,'impostor',{kind:'leave',id,adminUid:admin,memberUid:member}),undefined);
  const left=applyGroupUpdate(group,admin,member,{kind:'leave',id,adminUid:admin,memberUid:member})!;
  assert.deepEqual(left.leaveRequests,[member]);
});
test('creator-signed ticket is bound to the exact member, room and creator identity',async()=>{
  const identity=await generateIdentityBundle(),other=await generateIdentityBundle(),room=newGroupRoomId(admin);
  const proof=await signCallPayload(groupTicketPayload(room,admin,member),identity);
  assert.ok(await verifyCallPayload(groupTicketPayload(room,admin,member),proof,identity.identitySignPub));
  assert.equal(await verifyCallPayload(groupTicketPayload(room,admin,'outsider'),proof,identity.identitySignPub),false);
  assert.equal(await verifyCallPayload(groupTicketPayload(newGroupRoomId(admin),admin,member),proof,identity.identitySignPub),false);
  assert.equal(await verifyCallPayload(groupTicketPayload(room,admin,member),proof,other.identitySignPub),false);
});
