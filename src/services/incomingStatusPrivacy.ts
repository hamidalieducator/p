export type IncomingStatusMode='everyone'|'contacts'|'except'|'selected'|'nobody';
export type IncomingStatusPolicy={mode:IncomingStatusMode;uids:string[]};
export type StatusPinLock={salt:string;digest:string;failures:number;blockedUntil:number};
export const DEFAULT_INCOMING_POLICY:IncomingStatusPolicy={mode:'everyone',uids:[]};
export const NO_INCOMING_POLICY:IncomingStatusPolicy={mode:'nobody',uids:[]};
const uidPattern=/^pk_[a-f0-9]{32}$/;
export function validIncomingPolicy(value:unknown):value is IncomingStatusPolicy{
  if(!value||typeof value!=='object')return false;
  const p=value as IncomingStatusPolicy;
  return ['everyone','contacts','except','selected','nobody'].includes(p.mode)&&Array.isArray(p.uids)&&p.uids.length<=2000&&p.uids.every(uid=>typeof uid==='string'&&uidPattern.test(uid));
}
export function incomingStatusAllowed(policy:IncomingStatusPolicy,uid:string,isContact:boolean,blocked:boolean):boolean{
  if(blocked||!uidPattern.test(uid)||!validIncomingPolicy(policy))return false;
  switch(policy.mode){
    case 'everyone':return true;
    case 'contacts':return isContact;
    case 'except':return isContact&&!policy.uids.includes(uid);
    case 'selected':return isContact&&policy.uids.includes(uid);
    case 'nobody':return false;
  }
}
export function fixedParentPolicy(policy:IncomingStatusPolicy,contacts:string[]):IncomingStatusPolicy{
  if(policy.mode==='nobody')return NO_INCOMING_POLICY;
  return {mode:'selected',uids:[...new Set(contacts.filter(uid=>incomingStatusAllowed(policy,uid,true,false)))]};
}
export function validStatusPin(pin:string){return /^\d{6,12}$/.test(pin);}
export function validStatusLock(value:unknown):value is StatusPinLock{
  if(!value||typeof value!=='object')return false;
  const l=value as StatusPinLock;
  return typeof l.salt==='string'&&/^[a-f0-9]{32}$/.test(l.salt)&&typeof l.digest==='string'&&/^[a-f0-9]{64}$/.test(l.digest)&&Number.isSafeInteger(l.failures)&&l.failures>=0&&Number.isSafeInteger(l.blockedUntil)&&l.blockedUntil>=0;
}
const hex=(value:Uint8Array)=>Array.from(value,b=>b.toString(16).padStart(2,'0')).join('');
async function derive(pin:string,salt:string){
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(pin),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:new TextEncoder().encode(salt),iterations:600000},key,256);
  return hex(new Uint8Array(bits));
}
export async function createStatusPinLock(pin:string):Promise<StatusPinLock>{
  if(!validStatusPin(pin))throw Error('Choose a PIN of 6–12 digits.');
  const salt=hex(crypto.getRandomValues(new Uint8Array(16)));
  return {salt,digest:await derive(pin,salt),failures:0,blockedUntil:0};
}
export async function verifyStatusPin(pin:string,lock:StatusPinLock,now=Date.now()):Promise<{ok:boolean;lock:StatusPinLock}>{
  if(!validStatusLock(lock))throw Error('The parent lock cannot be verified.');
  if(lock.blockedUntil>now)throw Error('Too many attempts. Try again later.');
  const actual=validStatusPin(pin)?await derive(pin,lock.salt):'';
  let mismatch=actual.length^lock.digest.length;
  for(let i=0;i<lock.digest.length;i++)mismatch|=(actual.charCodeAt(i)||0)^lock.digest.charCodeAt(i);
  if(mismatch===0)return {ok:true,lock:{...lock,failures:0,blockedUntil:0}};
  const failures=Math.min(lock.failures+1,30);
  return {ok:false,lock:{...lock,failures,blockedUntil:failures>=5?now+Math.min(3600000,30000*2**(failures-5)):0}};
}
