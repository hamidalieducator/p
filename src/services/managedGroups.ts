import {readLocalMessages,saveLocalMessage} from './localEncryptedHistory';
export const GROUP_UPDATE_PREFIX='PAKSAP_GROUP_V1:';
export const MANAGED_ROOM_ID=/^gpm_[a-f0-9]{32}_[a-zA-Z0-9_-]{1,128}$/;
export const MANAGED_GROUP_ID=/^grp_[a-f0-9]{32}$/;
export const MAX_GROUP_MEMBERS=256;
const uidPattern=/^[a-zA-Z0-9_-]{1,128}$/;
export type GroupMember={uid:string;name:string};
export type ManagedGroup={id:string;name:string;description:string;adminUid:string;members:GroupMember[];revision:number;roomId:string;ticket:string;removed?:boolean;left?:boolean;leaveRequests?:string[];removedNotices?:{uid:string;revision:number}[]};
export type SavedGroup={id:string;name:string}&Partial<Omit<ManagedGroup,'id'|'name'>>;
export type GroupUpdate={kind:'snapshot';group:ManagedGroup}|{kind:'removed';id:string;adminUid:string;revision:number}|{kind:'leave';id:string;adminUid:string;memberUid:string};
export const newGroupRoomId=(adminUid:string)=> 'gpm_'+crypto.randomUUID().replaceAll('-','')+'_'+adminUid;
export const groupTicketPayload=(roomId:string,adminUid:string,memberUid:string)=>'PAKSAP_GROUP_TICKET_V1:'+roomId+':'+adminUid+':'+memberUid;
export const groupRoom=(g:SavedGroup)=>g.roomId||g.id;
export function isManagedGroup(g:SavedGroup):g is ManagedGroup{return typeof g.adminUid==='string'&&typeof g.roomId==='string'&&Array.isArray(g.members)&&typeof g.revision==='number';}
export function validManagedGroup(v:unknown):v is ManagedGroup{
  if(!v||typeof v!=='object')return false;const g=v as ManagedGroup;
  return typeof g.id==='string'&&MANAGED_GROUP_ID.test(g.id)&&typeof g.roomId==='string'&&MANAGED_ROOM_ID.test(g.roomId)&&
    typeof g.name==='string'&&g.name.length>0&&g.name.length<=64&&typeof g.description==='string'&&g.description.length<=256&&
    typeof g.adminUid==='string'&&uidPattern.test(g.adminUid)&&g.roomId.slice(37)===g.adminUid&&Number.isSafeInteger(g.revision)&&g.revision>0&&
    typeof g.ticket==='string'&&/^[A-Za-z0-9_-]{20,256}$/.test(g.ticket)&&
    Array.isArray(g.members)&&g.members.length>0&&g.members.length<=MAX_GROUP_MEMBERS&&
    g.members.every(m=>m&&typeof m.uid==='string'&&uidPattern.test(m.uid)&&typeof m.name==='string'&&m.name.length<=64)&&
    new Set(g.members.map(m=>m.uid)).size===g.members.length&&g.members.some(m=>m.uid===g.adminUid);
}
export function parseGroupUpdate(text:string):GroupUpdate|null{
  if(!text.startsWith(GROUP_UPDATE_PREFIX)||text.length>60000)return null;
  try{const p=JSON.parse(text.slice(GROUP_UPDATE_PREFIX.length));
    if(p?.kind==='snapshot'&&validManagedGroup(p.group))return p;
    if(p?.kind==='removed'&&typeof p.id==='string'&&MANAGED_GROUP_ID.test(p.id)&&uidPattern.test(p.adminUid)&&Number.isSafeInteger(p.revision)&&p.revision>0)return p;
    if(p?.kind==='leave'&&typeof p.id==='string'&&MANAGED_GROUP_ID.test(p.id)&&uidPattern.test(p.adminUid)&&uidPattern.test(p.memberUid))return p;
  }catch{}
  return null;
}
/** This reducer runs only after verifying the sender's encrypted envelope. */
export function applyGroupUpdate(previous:SavedGroup|undefined,owner:string,sender:string,update:GroupUpdate):SavedGroup|undefined{
  if(update.kind==='leave'){
    if(!previous||!isManagedGroup(previous)||previous.adminUid!==owner||update.adminUid!==owner||update.id!==previous.id||sender!==update.memberUid||!previous.members.some(m=>m.uid===sender)||sender===owner)return undefined;
    return {...previous,leaveRequests:[...new Set([...(previous.leaveRequests||[]),sender])]};
  }
  const admin=update.kind==='snapshot'?update.group.adminUid:update.adminUid;
  const revision=update.kind==='snapshot'?update.group.revision:update.revision;
  if(sender!==admin||owner===admin||previous?.adminUid&&previous.adminUid!==admin||revision<=(previous?.revision||0))return undefined;
  if(update.kind==='removed'){
    if(!previous)return {id:update.id,name:'Removed group',adminUid:admin,description:'',members:[],revision,removed:true,ticket:'',roomId:''};
    if(!isManagedGroup(previous))return undefined;
    return {...previous,revision,removed:true,ticket:'',roomId:''};
  }
  const g=update.group;if(!g.members.some(m=>m.uid===owner))return undefined;
  return {id:g.id,name:g.name,description:g.description,adminUid:g.adminUid,members:g.members.map(m=>({uid:m.uid,name:m.name})),revision:g.revision,roomId:g.roomId,ticket:g.ticket,left:previous?.removed?false:previous?.left};
}
const groupConversation=(owner:string)=>'local-groups:'+owner;
export async function loadSavedGroups(owner:string):Promise<SavedGroup[]>{
  return (await readLocalMessages<SavedGroup>(groupConversation(owner),owner)).map(r=>r.payload).filter(g=>g&&MANAGED_GROUP_ID.test(g.id)&&typeof g.name==='string');
}
export async function saveSavedGroup(owner:string,group:SavedGroup){
  const conversationId=groupConversation(owner);
  await saveLocalMessage({id:conversationId+':'+group.id,conversationId,ownerId:owner,createdAt:Date.now(),payload:group});
  if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent('paksap:groups-updated',{detail:{owner}}));
}
// Serialize group acceptance in each JS instance so a stale async update cannot
// overwrite a newer snapshot accepted by that same device.
const updateChains=new Map<string,Promise<unknown>>();
export async function receiveGroupUpdate(owner:string,sender:string,text:string):Promise<boolean>{
  const update=parseGroupUpdate(text);if(!update)return false;
  const id=update.kind==='snapshot'?update.group.id:update.id,key=owner+':'+id;
  const next=(updateChains.get(key)||Promise.resolve()).catch(()=>{}).then(async()=>{
    const old=(await loadSavedGroups(owner)).find(g=>g.id===id);
    const result=applyGroupUpdate(old,owner,sender,update);
    if(result)await saveSavedGroup(owner,result);
    return true;
  });
  updateChains.set(key,next);
  try{return await next;}finally{if(updateChains.get(key)===next)updateChains.delete(key);}
}
