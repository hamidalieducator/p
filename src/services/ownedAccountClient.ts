import type { ContactEntry, BlockedEntry, CallRecord, UserPrivateSettings, UserPublicProfile } from '../types/paksap';
import { readLocalMessages, saveLocalMessage, deleteLocalMessage } from './localEncryptedHistory';
import { bytesToBase64Url, importEcdsaPrivate } from '../crypto/cryptoPrimitives';
import { generateIdentityBundle, type StoredIdentityBundle } from '../crypto/paksapCrypto';
import {findLocalUid,saveDeviceCredentials,unlockDeviceCredentials,saveDeviceProfile,loadDeviceProfile,type DeviceAccount} from './deviceCredentials';
import {DEFAULT_PROMOTION_SETTINGS,normalizeBusiness,normalizePromotionView} from './promotionDirectory';

interface Session {
  account: { uid: string; username: string; displayName: string; signInMethod?:'google'|'password' };
  token: string;
  expiresAt: number;
  certificate?:string;
  epoch?:string;
}

export class OwnedUser {
  readonly authKind = 'owned';
  closed=false;
  deactivate(){this.closed=true;}
  readonly uid: string;
  readonly displayName: string;
  readonly username: string;
  readonly signInMethod:'google'|'password';
  readonly email = null;
  readonly emailVerified = false; // No email address has been verified.
  readonly photoURL = null;
  constructor(private session: Session) {
    this.uid=session.account.uid;this.displayName=session.account.displayName;this.username=session.account.username;this.signInMethod=session.account.signInMethod||(/^(google_)[a-f0-9]{20}$/.test(this.username)?'google':'password');
  }
  sessionSnapshot():Session { return this.session; }
  replaceLiveSession(next:Session){if(next.account.uid!==this.uid)throw Error('Account changed.');this.session={...next,account:this.session.account,certificate:this.session.certificate};}
  updateSession(session:Session):void {
    if(session.account.uid!==this.uid||session.token!==this.session.token)throw new Error('Unexpected account session.');
    this.session={...session,account:this.session.account,certificate:this.session.certificate,epoch:this.session.epoch};
  }
  async getIdToken(): Promise<string> {
    if(this.closed)throw Error('This device has signed out.');
    if(this.session.certificate&&(!this.session.token||Date.now()>=this.session.expiresAt)&&navigator.onLine)await reconnectDevice(this);
    if (!this.session.token||Date.now() >= this.session.expiresAt) throw new Error('Connect to use PAKSAP online services.');
    return this.session.token;
  }
}
export function isOwnedUser(user: unknown): user is OwnedUser { return user instanceof OwnedUser; }

export class AccountHttpError extends Error { constructor(readonly status:number,message:string){super(message);} }
async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response=await fetch('/api/account'+path, {...options,credentials:'same-origin',cache:'no-store',signal:options.signal??AbortSignal.timeout(15_000),
    headers:{...(options.body?{'Content-Type':'application/json'}:{}),...options.headers}});
  if (!response.ok) {const payload=await response.json().catch(()=>null) as {error?:string}|null;throw new AccountHttpError(response.status,payload?.error||'Account service is unavailable.');}
  const payload=await response.json() as T;
  return payload;
}
export async function ownedAccountCapability():Promise<{enabled:boolean;legacyGoogle:boolean}>{
  try{
    const capability=await request<{enabled:boolean;legacyGoogle?:boolean}>('/capability');
    return {enabled:capability.enabled===true,legacyGoogle:false};
  }catch{return {enabled:false,legacyGoogle:false};}
}
// Store the last verified session and matching profile only in encrypted
// IndexedDB. localStorage holds an owner selector, never credentials or keys.
// A cached session cannot activate a new device or extend an expired login.
const OFFLINE_OWNER='paksap-offline-owner-v2';
interface OfflineAccount {session:Session;profile:UserPublicProfile}
let cacheGeneration=0;
function localOwner(){try{return localStorage.getItem(OFFLINE_OWNER);}catch{return null;}}

export function isAccountConnectivityError(error:unknown):boolean {
  return error instanceof AccountHttpError ? error.status>=500 : error instanceof TypeError || (error instanceof DOMException && ['AbortError','TimeoutError','NetworkError'].includes(error.name));
}
export function forgetOfflineAccount(uid?:string):void{
  if(uid&&localOwner()!==uid)return;
  cacheGeneration++;
  try{localStorage.removeItem(OFFLINE_OWNER);}catch{}
}
export async function readOfflineAccount(uid:string):Promise<OfflineAccount|null>{
  if(localOwner()!==uid)return null;
  const id=vaultId(uid,'offline-account');
  const value=(await readLocalMessages<OfflineAccount>(id,'offline-account:'+uid))[0]?.payload;
  if(!value||value.session.account.uid!==uid||value.profile.uid!==uid||(!value.session.certificate&&(!value.session.token||!Number.isFinite(value.session.expiresAt)||Date.now()>=value.session.expiresAt))){forgetOfflineAccount(uid);return null;}
  return value;
}
export async function rememberOfflineAccount(user:OwnedUser,profile:UserPublicProfile):Promise<void>{
  if(profile.uid!==user.uid||user.closed)return;
  const generation=cacheGeneration,id=vaultId(user.uid,'offline-account');
  await saveLocalMessage({id,conversationId:id,ownerId:'offline-account:'+user.uid,createdAt:0,payload:{session:user.sessionSnapshot(),profile} satisfies OfflineAccount});
  if(generation===cacheGeneration&&!user.closed)try{localStorage.setItem(OFFLINE_OWNER,user.uid);}catch{}
}
async function signProof(bundle:StoredIdentityBundle,payload:unknown){
  const key=await importEcdsaPrivate(bundle.identitySignPrivJwk);
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,new TextEncoder().encode(JSON.stringify(payload)))));
}
function routingProfile(p:UserPublicProfile){const {displayName,about,privacyLastSeen,privacyPhoto,privacyAbout,privacyCalls,readReceipts}=p;return {displayName,about:privacyAbout==='everyone'?about:'',privacyLastSeen,privacyPhoto,privacyAbout,privacyCalls,readReceipts};}
async function connectDevice(a:DeviceAccount,bundle:StoredIdentityBundle,profile:UserPublicProfile):Promise<Session>{
  const {nonce,epoch}=await request<{nonce:string;epoch:string}>('/challenge',{method:'POST',body:'{}'});
  const proof=await signProof(bundle,['paksap-id-connect-v1',nonce,a.certificate]);
  const directoryProof=await signProof(bundle,['paksap-directory-key-v1',a.uid,bundle.identitySignPub,bundle.ecdhPub]);
  const result=await request<Session>('/connect',{method:'POST',body:JSON.stringify({nonce,certificate:a.certificate,proof,directoryProof,profile:routingProfile(profile)})});
  if(result.account.uid!==a.uid||result.epoch!==epoch)throw new Error('Invalid assigned account session.');
  return {...result,account:{uid:a.uid,username:a.username,displayName:a.displayName,signInMethod:'password'},certificate:a.certificate};
}
const reconnecting=new WeakMap<OwnedUser,Promise<void>>();
async function reconnectDevice(user:OwnedUser):Promise<void>{
  if(user.closed)throw Error('This device has signed out.');
  const current=reconnecting.get(user);if(current)return current;
  const promise=(async()=>{
    const s=user.sessionSnapshot(),b=await loadOwnedIdentity(user.uid),p=await loadDeviceProfile(user.uid);
    if(!s.certificate||!b||!p)throw Error('Restore the original encrypted device backup.');
    const session=await connectDevice({...s.account,certificate:s.certificate},b,p);
    if(user.closed){await request('/logout',{method:'POST',headers:{Authorization:'Bearer '+session.token},body:'{}'}).catch(()=>{});throw Error('This device has signed out.');}
    user.replaceLiveSession(session);
    await rememberOfflineAccount(user,p);
    const promo=await localPromotion(user);
    if(promo.business.kind==='business'&&promo.business.audience!=='nobody')await request('/promotion/settings',{method:'PATCH',headers:{Authorization:'Bearer '+user.sessionSnapshot().token},body:JSON.stringify(promo)}).catch(()=>{});
  })();
  reconnecting.set(user,promise);try{await promise;}finally{reconnecting.delete(user);}
}
export async function restoreOwnedUser():Promise<OwnedUser|null>{
  const uid=localOwner();if(!uid)return null;
  const saved=await readOfflineAccount(uid);if(!saved?.session.certificate)return null;
  const user=new OwnedUser(saved.session);
  if(navigator.onLine)try{if(!await checkOwnedSession(user)){forgetOfflineAccount(uid);return null;}}catch{/* local account remains usable offline */}
  return user;
}
async function authenticateDevice(input:{username:string;password:string;displayName?:string;legacyMigration?:boolean},register:boolean):Promise<OwnedUser>{
  const username=input.username.trim().toLowerCase();
  if(!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username))throw Error('Enter a valid username.');
  let a:DeviceAccount,bundle:StoredIdentityBundle,profile:UserPublicProfile;
  if(register){
    if(!navigator.onLine)throw Error('Connect to allocate your next PAKSAP ID.');
    if(await findLocalUid(username))throw Error('This username is already used on this device; sign in instead.');
    const name=input.displayName?.trim()||'';
    if(!name||[...name].length>64||/[\u0000-\u001f\u007f]/.test(name))throw Error('Enter a valid display name.');
    if([...input.password].length<15||new TextEncoder().encode(input.password).length>256)throw Error('Choose a passphrase of at least 15 characters.');
    bundle=await generateIdentityBundle();
    const sign=bundle.identitySignPub,exchange=bundle.ecdhPub;
    const {nonce}=await request<{nonce:string}>('/challenge',{method:'POST',body:'{}'});
    const proof=await signProof(bundle,['paksap-id-allocate-v1',nonce,sign,exchange]);
    const assigned=await request<{uid:string;number:string;certificate:string}>('/allocate',{method:'POST',body:JSON.stringify({nonce,sign,exchange,proof})});
    if(!/^[1-9][0-9]{0,38}$/.test(assigned.number)||assigned.uid!=='pk_'+BigInt(assigned.number).toString(16).padStart(32,'0'))throw Error('Invalid ID allocation.');
    a={uid:assigned.uid,username,displayName:name,certificate:assigned.certificate};
    profile={uid:a.uid,displayName:name,paksapCode:'PK-'+assigned.number.padStart(6,'0'),accountNumber:assigned.number,about:'',photoUrl:'',identityKeyPub:sign,ecdhKeyPub:exchange,keyFingerprint:bundle.keyFingerprint,privacyLastSeen:'contacts',privacyPhoto:'nobody',privacyAbout:'nobody',privacyCalls:'contacts',readReceipts:true};
    // Save the number and keys locally before attempting any online session.
    await saveOwnedIdentity(a.uid,bundle);await saveDeviceProfile(profile);await saveDeviceCredentials(a,input.password);
  }else if(input.legacyMigration){
    if(!navigator.onLine)throw Error('Connect the original device to migrate its existing account.');
    if(await findLocalUid(username))throw Error('This account already has device-owned credentials. Turn off legacy migration and sign in locally.');
    // Only explicitly selected legacy migration ever transmits an existing
    // legacy passphrase. New registration and ordinary sign-in stay local.
    const grant=await request<{nonce:string;uid:string;number:string;profile:UserPublicProfile}>('/migration/start',{method:'POST',body:JSON.stringify({username,password:input.password})});
    if(!/^pk_[a-f0-9]{32}$/.test(grant.uid)||grant.profile.uid!==grant.uid||! /^[1-9][0-9]{0,38}$/.test(grant.number))throw Error('Invalid migration response.');
    const keys=await loadOwnedIdentity(grant.uid);
    if(!keys||keys.identitySignPub!==grant.profile.identityKeyPub||keys.ecdhPub!==grant.profile.ecdhKeyPub)throw Error('Original identity not found on this device. Restore its encrypted backup first, then migrate here.');
    const proof=await signProof(keys,['paksap-legacy-migrate-v1',grant.nonce,grant.uid,grant.number,keys.identitySignPub,keys.ecdhPub]);
    const assigned=await request<{uid:string;number:string;certificate:string}>('/migration/finish',{method:'POST',body:JSON.stringify({nonce:grant.nonce,proof})});
    if(assigned.uid!==grant.uid||assigned.number!==grant.number||!assigned.certificate.startsWith('paksap-id-v1.'))throw Error('Invalid legacy ID certificate.');
    a={uid:grant.uid,username,displayName:grant.profile.displayName,certificate:assigned.certificate};
    profile={...grant.profile,accountNumber:grant.number};bundle=keys;
    await saveDeviceProfile(profile);await saveDeviceCredentials(a,input.password);
  }else{
    a=await unlockDeviceCredentials(username,input.password);
    const b=await loadOwnedIdentity(a.uid),p=await loadDeviceProfile(a.uid);
    if(!b||!p||p.identityKeyPub!==b.identitySignPub||p.ecdhKeyPub!==b.ecdhPub)throw Error('Restore your original encrypted backup before signing in.');
    bundle=b;profile=p;
  }
  let session:Session={account:{uid:a.uid,username:a.username,displayName:a.displayName,signInMethod:'password'},token:'',expiresAt:0,certificate:a.certificate};
  if(navigator.onLine)try{session=await connectDevice(a,bundle,profile);}catch(error){if(!isAccountConnectivityError(error))throw error;}
  forgetOfflineAccount();const user=new OwnedUser(session);
  await rememberOfflineAccount(user,profile);
  if(session.token){const promo=await localPromotion(user);if(promo.business.kind==='business'&&promo.business.audience!=='nobody')await request('/promotion/settings',{method:'PATCH',headers:{Authorization:'Bearer '+user.sessionSnapshot().token},body:JSON.stringify(promo)}).catch(()=>{});}
  return user;
}
export async function authenticateOwned(input:{username:string;password:string;displayName?:string;legacyMigration?:boolean},register:boolean):Promise<OwnedUser>{
 const action=()=>authenticateDevice(input,register);
 return typeof navigator!=='undefined'&&navigator.locks?navigator.locks.request('paksap-account-'+input.username.trim().toLowerCase(),action):action();
}
export async function logoutOwned(user:OwnedUser):Promise<void>{
  const token=user.sessionSnapshot().token;
  user.deactivate();
  forgetOfflineAccount(user.uid);
  await deleteLocalMessage(vaultId(user.uid,'offline-account')).catch(()=>{});
  if(token&&navigator.onLine)await request('/logout',{method:'POST',headers:{Authorization:'Bearer '+token},body:'{}',signal:AbortSignal.timeout(5000)}).catch(()=>{});
}
async function authorized<T>(user:OwnedUser,path:string,options:RequestInit={}):Promise<T>{
  const call=async()=>request<T>(path,{...options,headers:{Authorization:'Bearer '+await user.getIdToken(),...options.headers}});
  try{return await call();}catch(error){if(!(error instanceof AccountHttpError)||error.status!==401||!user.sessionSnapshot().certificate)throw error;if(!await checkOwnedSession(user))throw error;return call();}
}
export interface AccountLogin {id:string;label:string;createdAt:number;expiresAt:number;current:boolean}
export async function checkOwnedSession(user:OwnedUser):Promise<boolean>{
  const s=user.sessionSnapshot();
  if(user.closed||!s.certificate)return false;
  if(!navigator.onLine)return true;
  if(!s.token||Date.now()>=s.expiresAt){await reconnectDevice(user);return true;}
  try{const next=await request<Session>('/session',{headers:{Authorization:'Bearer '+s.token}});user.updateSession(next);return true;}
  catch(error){
    if(error instanceof AccountHttpError&&error.status===401){
      const capability=await request<{epoch:string}>('/capability');
      if(capability.epoch===s.epoch)return false;
      await reconnectDevice(user);return true;
    }
    throw error;
  }
}
export async function listOwnedSessions(user:OwnedUser):Promise<AccountLogin[]>{
  return (await authorized<{sessions:AccountLogin[]}>(user,'/sessions')).sessions;
}
export async function revokeOwnedSessions(user:OwnedUser,sessionId?:string):Promise<{revoked:number;sessions:AccountLogin[]}>{
  return authorized(user,'/sessions/revoke',{method:'POST',body:JSON.stringify(sessionId?{sessionId}:{allOther:true})});
}
export async function getOwnedDeviceAvailability(user:OwnedUser):Promise<boolean|null>{return (await authorized<{online:boolean|null}>(user,'/device-availability')).online;}
export async function getOwnedProfile(user:OwnedUser):Promise<UserPublicProfile|null>{return loadDeviceProfile(user.uid);}
export async function publishOwnedProfile(user:OwnedUser,_bundle:StoredIdentityBundle):Promise<UserPublicProfile>{
  const profile=await loadDeviceProfile(user.uid);if(!profile)throw Error('Restore the original device backup.');return profile;
}
export async function recoverOwnedIdentity(_user:OwnedUser,_bundle:StoredIdentityBundle,_expectedFingerprint:string,_credential:{password:string}):Promise<UserPublicProfile>{
  throw Error('ID ownership cannot be reset remotely. Restore your original device backup or create a new number.');
}
export async function signOwnedSocketChallenge(user:OwnedUser,bundle:StoredIdentityBundle,deviceId:string,nonce:string):Promise<string>{
  if(!/^[A-Za-z0-9_-]{43}$/.test(nonce))throw new Error('Invalid account socket challenge.');
  const key=await importEcdsaPrivate(bundle.identitySignPrivJwk);
  const payload=new TextEncoder().encode(JSON.stringify(['paksap-socket-v1',user.uid,deviceId,nonce]));
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,payload)));
}
export async function updateOwnedProfile(user:OwnedUser,updates:Partial<UserPublicProfile>):Promise<UserPublicProfile>{
  const current=await loadDeviceProfile(user.uid);if(!current)throw Error('Local profile is missing.');
  const allowed=['displayName','about','privacyLastSeen','privacyPhoto','privacyAbout','privacyCalls','readReceipts'];
  if(Object.keys(updates).some(k=>!allowed.includes(k)))throw Error('Unsupported profile update.');
  const profile={...current,...updates};
  await saveDeviceProfile(profile);
  await rememberOfflineAccount(user,profile);
  if(navigator.onLine)await authorized(user,'/profile',{method:'PATCH',body:JSON.stringify(routingProfile(profile))}).catch(error=>{if(!isAccountConnectivityError(error))throw error;});
  return profile;
}
export async function syncDeviceRouting(user:OwnedUser):Promise<void>{
 const p=await loadDeviceProfile(user.uid);
 if(p)await authorized(user,'/profile',{method:'PATCH',body:JSON.stringify(routingProfile(p))});
 const promo=await localPromotion(user);
 await authorized(user,'/promotion/settings',{method:'PATCH',body:JSON.stringify(promo)});
}
export async function lookupOwnedPeer(user:OwnedUser,kind:'code'|'uid',value:string):Promise<UserPublicProfile>{
  return (await authorized<{profile:UserPublicProfile}>(user,'/directory/'+kind+'/'+encodeURIComponent(value))).profile;
}

type PromotionSettings=import('./promotionDirectory').PromotionSettings;
async function localPromotion(user:OwnedUser):Promise<PromotionSettings>{const id=vaultId(user.uid,'promotion');return (await readLocalMessages<PromotionSettings>(id,user.uid))[0]?.payload||structuredClone(DEFAULT_PROMOTION_SETTINGS);}
export async function getPromotionSettings(user:OwnedUser):Promise<PromotionSettings>{return localPromotion(user);}
export async function savePromotionSettings(user:OwnedUser,updates:Partial<PromotionSettings>):Promise<PromotionSettings>{
 const old=await localPromotion(user);const next={business:updates.business?normalizeBusiness(updates.business):old.business,view:updates.view?normalizePromotionView(updates.view):old.view};
 const id=vaultId(user.uid,'promotion');await saveLocalMessage({id,conversationId:id,ownerId:user.uid,createdAt:0,payload:next});
 if(navigator.onLine)await authorized(user,'/promotion/settings',{method:'PATCH',body:JSON.stringify(next)});
 return next;
}
export async function searchPromotionDirectory(user:OwnedUser,query:import('./promotionDirectory').PromotionQuery):Promise<import('./promotionDirectory').PromotionResults>{return authorized(user,'/promotion/search',{method:'POST',body:JSON.stringify(query)});}

export interface OwnedWorkspace {
  profileMedia?:import('./profileMedia').ProfileMedia;
  contacts:ContactEntry[];
  blocked:BlockedEntry[];
  calls:CallRecord[];
  settings:UserPrivateSettings;
  disappearing:Record<string,number>;
  removedContacts?:string[];
  ignoredContacts?:string[];
}
export type WorkspaceOwner = {uid:string; username?:string; email?:string|null};
function emptyWorkspace(user:WorkspaceOwner):OwnedWorkspace{
  return {contacts:[],blocked:[],calls:[],disappearing:{},settings:{ownerId:user.uid,email:user.email||'@'+(user.username||'paksap'),securityNotifications:true,
    defaultDisappearingSeconds:0,appLockEnabled:false,appLockPinHash:'',twoStepEnabled:false,twoStepPinHash:''}};
}
function vaultId(uid:string,kind:string){return 'owned-vault:'+kind+':'+uid;}
export async function loadOwnedIdentity(uid:string):Promise<StoredIdentityBundle|null>{
  return (await readLocalMessages<StoredIdentityBundle>(vaultId(uid,'identity'),uid))[0]?.payload||null;
}
export async function saveOwnedIdentity(uid:string,bundle:StoredIdentityBundle):Promise<void>{
  const id=vaultId(uid,'identity');
  await saveLocalMessage({id,conversationId:id,ownerId:uid,createdAt:0,payload:bundle});
}
// A pending key is deliberately separate from the active vault: a failed
// recovery never prevents restoring the original backup.
export async function loadPendingRecovery(uid:string):Promise<StoredIdentityBundle|null>{
  return (await readLocalMessages<StoredIdentityBundle>(vaultId(uid,'recovery'),uid))[0]?.payload||null;
}
export async function savePendingRecovery(uid:string,bundle:StoredIdentityBundle):Promise<void>{
  const id=vaultId(uid,'recovery');await saveLocalMessage({id,conversationId:id,ownerId:uid,createdAt:0,payload:bundle});
}
export async function clearPendingRecovery(uid:string):Promise<void>{await deleteLocalMessage(vaultId(uid,'recovery'));}
export async function loadOwnedWorkspace(user:WorkspaceOwner):Promise<OwnedWorkspace>{
  const id=vaultId(user.uid,'workspace');
  return (await readLocalMessages<OwnedWorkspace>(id,user.uid))[0]?.payload||emptyWorkspace(user);
}
const mutations=new Map<string,Promise<unknown>>();
async function withWorkspaceLock<T>(uid:string,apply:()=>Promise<T>):Promise<T>{
  const id=vaultId(uid,'workspace');
  const work=(mutations.get(id)||Promise.resolve()).catch(()=>{}).then(()=>
    typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(id,apply) : apply());
  mutations.set(id,work);
  try {return await work;}finally{if(mutations.get(id)===work)mutations.delete(id);}
}
/** Import legacy cloud data once, only after the complete read succeeds.
 * Subsequent opens never re-import or overwrite device-local changes. */
export async function importLegacyWorkspace(user:WorkspaceOwner,read:()=>Promise<OwnedWorkspace>):Promise<OwnedWorkspace>{
  const id=vaultId(user.uid,'workspace');
  return withWorkspaceLock(user.uid,async()=>{
    const existing=(await readLocalMessages<OwnedWorkspace>(id,user.uid))[0]?.payload;
    if(existing)return existing;
    const workspace=await read();
    if(workspace.settings.ownerId!==user.uid||workspace.contacts.some(c=>c.ownerId!==user.uid)||workspace.blocked.some(b=>b.ownerId!==user.uid)||workspace.calls.some(c=>c.ownerId!==user.uid))throw new Error('Imported workspace owner mismatch.');
    await saveLocalMessage({id,conversationId:id,ownerId:user.uid,createdAt:0,payload:workspace});
    return workspace;
  });
}
export async function mutateOwnedWorkspace(user:WorkspaceOwner,update:(workspace:OwnedWorkspace)=>OwnedWorkspace):Promise<OwnedWorkspace>{
  const id=vaultId(user.uid,'workspace');
  return withWorkspaceLock(user.uid,async()=>{
    const workspace=update(await loadOwnedWorkspace(user));
    await saveLocalMessage({id,conversationId:id,ownerId:user.uid,createdAt:0,payload:workspace});
    return workspace;
  });
}

export async function getConversationRetention(user:OwnedUser,peer:string):Promise<number|null>{
  return (await authorized<{seconds:number|null}>(user,'/retention/'+encodeURIComponent(peer))).seconds;
}
export async function setConversationRetention(user:OwnedUser,peer:string,seconds:number):Promise<void>{
  await authorized(user,'/retention/'+encodeURIComponent(peer)+'/policy',{method:'POST',body:JSON.stringify({seconds})});
}
export async function publishBurnNotice(user:OwnedUser,peer:string,messageId:string,signature:string):Promise<void>{
  await authorized(user,'/retention/'+encodeURIComponent(peer)+'/burn',{method:'POST',body:JSON.stringify({messageId,signature})});
}
export async function getBurnNotices(user:OwnedUser,peer:string,ids:string[]):Promise<{messageId:string;signature:string;senderUid:string;recipientUid:string}[]>{
  return (await authorized<{notices:{messageId:string;signature:string;senderUid:string;recipientUid:string}[]}>(user,'/retention/'+encodeURIComponent(peer)+'/check',{method:'POST',body:JSON.stringify({ids})})).notices;
}
