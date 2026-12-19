import type { ContactEntry, BlockedEntry, CallRecord, UserPrivateSettings, UserPublicProfile } from '../types/paksap';
import { readLocalMessages, saveLocalMessage, deleteLocalMessage } from './localEncryptedHistory';
import { bytesToBase64Url, importEcdsaPrivate } from '../crypto/cryptoPrimitives';
import type { StoredIdentityBundle } from '../crypto/paksapCrypto';

interface Session {
  account: { uid: string; username: string; displayName: string; signInMethod?:'google'|'password' };
  token: string;
  expiresAt: number;
}

export class OwnedUser {
  readonly authKind = 'owned';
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
  updateSession(session:Session):void {
    if(session.account.uid!==this.uid||session.token!==this.session.token)throw new Error('Unexpected account session.');
    this.session=session;
  }
  async getIdToken(): Promise<string> {
    if (Date.now() >= this.session.expiresAt) throw new Error('Your PAKSAP session expired. Sign in again.');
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
const OFFLINE_OWNER='paksap-offline-owner-v1', PENDING_LOGOUT='paksap-offline-logout-v1';
interface OfflineAccount {session:Session;profile:UserPublicProfile}
let cacheGeneration=0;
function localOwner(){try{return localStorage.getItem(OFFLINE_OWNER);}catch{return null;}}
function logoutPending(){try{return localStorage.getItem(PENDING_LOGOUT)==='1';}catch{return false;}}
export function isAccountConnectivityError(error:unknown):boolean {
  return error instanceof AccountHttpError ? error.status>=500 : error instanceof TypeError || (error instanceof DOMException && ['AbortError','TimeoutError','NetworkError'].includes(error.name));
}
export function forgetOfflineAccount(uid?:string):void{
  if(uid&&localOwner()!==uid)return;
  cacheGeneration++;
  try{localStorage.removeItem(OFFLINE_OWNER);}catch{}
}
export async function readOfflineAccount(uid:string):Promise<OfflineAccount|null>{
  if(localOwner()!==uid||logoutPending())return null;
  const id=vaultId(uid,'offline-account');
  const value=(await readLocalMessages<OfflineAccount>(id,'offline-account:'+uid))[0]?.payload;
  if(!value||value.session.account.uid!==uid||value.profile.uid!==uid||!value.session.token||!Number.isFinite(value.session.expiresAt)||Date.now()>=value.session.expiresAt){forgetOfflineAccount(uid);return null;}
  return value;
}
export async function rememberOfflineAccount(user:OwnedUser,profile:UserPublicProfile):Promise<void>{
  if(profile.uid!==user.uid||logoutPending())return;
  const generation=cacheGeneration,id=vaultId(user.uid,'offline-account');
  await saveLocalMessage({id,conversationId:id,ownerId:'offline-account:'+user.uid,createdAt:0,payload:{session:user.sessionSnapshot(),profile} satisfies OfflineAccount});
  if(generation===cacheGeneration&&!logoutPending())try{localStorage.setItem(OFFLINE_OWNER,user.uid);}catch{}
}
async function flushPendingLogout():Promise<void>{
  if(!logoutPending())return;
  await request('/logout',{method:'POST',body:'{}'});
  localStorage.removeItem(PENDING_LOGOUT);
}
export async function restoreOwnedUser():Promise<OwnedUser|null>{
  if(logoutPending()){
    if(typeof navigator!=='undefined'&&!navigator.onLine)return null;
    await flushPendingLogout();return null;
  }
  const offline=async()=>{const uid=localOwner();const value=uid?await readOfflineAccount(uid):null;return value?new OwnedUser(value.session):null;};
  if(typeof navigator!=='undefined'&&!navigator.onLine)return offline();
  // Never fall back after authoritative denial. Only transport failure allows
  // the same previously verified local device to open its encrypted workspace.
  for(let attempt=0;attempt<2;attempt++){
    try {const session=await request<Session>('/session',{signal:AbortSignal.timeout(5000)});if(localOwner()&&localOwner()!==session.account.uid)forgetOfflineAccount();return new OwnedUser(session);}
    catch(error){
      if(error instanceof AccountHttpError&&[401,403].includes(error.status)){forgetOfflineAccount();return null;}
      if(!isAccountConnectivityError(error))throw error;
      const saved=await offline();if(saved)return saved;
      if(attempt===1)throw error;
    }
  }
  return null;
}
export async function authenticateOwned(input:{username:string;password:string;displayName?:string},register:boolean):Promise<OwnedUser>{
  if(typeof navigator!=='undefined'&&!navigator.onLine)throw Error('Connect to the internet to sign in or create an account on this device.');
  await flushPendingLogout();
  const session=await request<Session>(register?'/register':'/login',{method:'POST',body:JSON.stringify(input)});
  forgetOfflineAccount();return new OwnedUser(session);
}
export async function logoutOwned(user:OwnedUser):Promise<void>{
  // Clear local access even without connectivity. Clear the HttpOnly cookie
  // on the next online launch before allowing an automatic sign-in.
  const token=await user.getIdToken().catch(()=>null);
  try{await request('/logout',{method:'POST',headers:token?{Authorization:'Bearer '+token}:{},body:'{}',signal:AbortSignal.timeout(5000)});}
  catch(error){if(!isAccountConnectivityError(error))throw error;localStorage.setItem(PENDING_LOGOUT,'1');}
  forgetOfflineAccount();
}
async function authorized<T>(user:OwnedUser,path:string,options:RequestInit={}):Promise<T>{
  return request<T>(path,{...options,headers:{Authorization:'Bearer '+await user.getIdToken(),...options.headers}});
}
export interface AccountLogin {id:string;label:string;createdAt:number;expiresAt:number;current:boolean}
export async function checkOwnedSession(user:OwnedUser):Promise<boolean>{
  try {
    const before=user.sessionSnapshot().expiresAt,next=await authorized<Session>(user,'/session');
    user.updateSession(next);
    // The server renews active sessions. Carry forward only an authoritative
    // renewal, so a long-running online tab can still reopen offline later.
    if(next.expiresAt!==before){
      const saved=await readOfflineAccount(user.uid).catch(()=>null);
      if(saved)await rememberOfflineAccount(user,saved.profile).catch(()=>{});
    }
    return true;
  }
  catch(error){if(error instanceof AccountHttpError&&error.status===401)return false;if(error instanceof Error&&error.message.includes('session expired'))return false;throw error;}
}
export async function listOwnedSessions(user:OwnedUser):Promise<AccountLogin[]>{
  return (await authorized<{sessions:AccountLogin[]}>(user,'/sessions')).sessions;
}
export async function revokeOwnedSessions(user:OwnedUser,sessionId?:string):Promise<{revoked:number;sessions:AccountLogin[]}>{
  return authorized(user,'/sessions/revoke',{method:'POST',body:JSON.stringify(sessionId?{sessionId}:{allOther:true})});
}
export async function getOwnedDeviceAvailability(user:OwnedUser):Promise<boolean|null>{return (await authorized<{online:boolean|null}>(user,'/device-availability')).online;}
export async function getOwnedProfile(user:OwnedUser):Promise<UserPublicProfile|null>{
  return (await authorized<{profile:UserPublicProfile|null}>(user,'/profile')).profile;
}
export async function publishOwnedProfile(user:OwnedUser,bundle:StoredIdentityBundle):Promise<UserPublicProfile>{
  const {identitySignPub,ecdhPub}=bundle;
  const proofPayload=JSON.stringify(['paksap-directory-key-v1',user.uid,identitySignPub,ecdhPub]);
  const sign=await importEcdsaPrivate(bundle.identitySignPrivJwk);
  const proof=bytesToBase64Url(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},sign,new TextEncoder().encode(proofPayload))));
  return (await authorized<{profile:UserPublicProfile}>(user,'/profile',{method:'POST',body:JSON.stringify({identityKeyPub:identitySignPub,ecdhKeyPub:ecdhPub,proof})})).profile;
}
export async function recoverOwnedIdentity(user:OwnedUser,bundle:StoredIdentityBundle,expectedFingerprint:string,credential:{password:string}):Promise<UserPublicProfile>{
  const {identitySignPub,ecdhPub}=bundle,sign=await importEcdsaPrivate(bundle.identitySignPrivJwk);
  const payload=JSON.stringify(['paksap-directory-key-v1',user.uid,identitySignPub,ecdhPub]);
  const proof=bytesToBase64Url(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},sign,new TextEncoder().encode(payload))));
  return (await authorized<{profile:UserPublicProfile}>(user,'/profile/recover',{method:'POST',body:JSON.stringify({confirm:'replace-primary',expectedFingerprint,identityKeyPub:identitySignPub,ecdhKeyPub:ecdhPub,proof,...credential})})).profile;
}

export async function signOwnedSocketChallenge(user:OwnedUser,bundle:StoredIdentityBundle,deviceId:string,nonce:string):Promise<string>{
  if(!/^[A-Za-z0-9_-]{43}$/.test(nonce))throw new Error('Invalid account socket challenge.');
  const key=await importEcdsaPrivate(bundle.identitySignPrivJwk);
  const payload=new TextEncoder().encode(JSON.stringify(['paksap-socket-v1',user.uid,deviceId,nonce]));
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,payload)));
}
export async function updateOwnedProfile(user:OwnedUser,updates:Partial<UserPublicProfile>):Promise<UserPublicProfile>{
  const profile=(await authorized<{profile:UserPublicProfile}>(user,'/profile',{method:'PATCH',body:JSON.stringify(updates)})).profile;
  await rememberOfflineAccount(user,profile).catch(()=>{});return profile;
}
export async function lookupOwnedPeer(user:OwnedUser,kind:'code'|'uid',value:string):Promise<UserPublicProfile>{
  return (await authorized<{profile:UserPublicProfile}>(user,'/directory/'+kind+'/'+encodeURIComponent(value))).profile;
}

export async function getPromotionSettings(user:OwnedUser):Promise<import('./promotionDirectory').PromotionSettings>{return authorized(user,'/promotion/settings');}
export async function savePromotionSettings(user:OwnedUser,updates:Partial<import('./promotionDirectory').PromotionSettings>):Promise<import('./promotionDirectory').PromotionSettings>{return authorized(user,'/promotion/settings',{method:'PATCH',body:JSON.stringify(updates)});}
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
