/**
 * Only the allocation high-water mark is durable. All inherited account,
 * directory, rate-limit and session tables live in a private :memory: DB.
 * A deployment-wide signing secret is configuration, not user information.
 */
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { AccountError, OwnedAccountStore, type OwnedSession } from './ownedAccountStore.ts';
import { LegacyAccountMigration } from './legacyAccountMigration.ts';
import { directoryProof } from './ownedProfileStore.ts';
export interface IdCertificate { number:string; sign:string; exchange:string; legacyUid?:string; legacyCode?:string }
const prefix='paksap-id-v1';
const max=(1n<<128n)-1n;
function publicKey(value:unknown) {
  if(typeof value!=='string'||value.length>512||! /^[A-Za-z0-9_-]+$/.test(value))throw new AccountError(400,'Invalid public key.');
  try{const k=createPublicKey({key:Buffer.from(value,'base64url'),format:'der',type:'spki'});if(k.asymmetricKeyType!=='ec'||k.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw Error();return k;}
  catch{throw new AccountError(400,'A P-256 public key is required.');}
}
function check(key:string,payload:string,proof:unknown){
  if(typeof proof!=='string'||! /^[A-Za-z0-9_-]{86}$/.test(proof)||!verify('sha256',Buffer.from(payload),{key:publicKey(key),dsaEncoding:'ieee-p1363'},Buffer.from(proof,'base64url')))throw new AccountError(403,'Device proof is invalid.');
}
export function numberUid(number:string){return 'pk_'+BigInt(number).toString(16).padStart(32,'0');}
export class DeviceOnlyAccountStore extends OwnedAccountStore {
  private counter:DatabaseSync;
  private legacy?:LegacyAccountMigration;
  get migrationAvailable(){return !!this.legacy;}
  readonly epoch=randomBytes(16).toString('hex');
  private challenges=new Map<string,number>();
  private cleanupTimer:ReturnType<typeof setInterval>;
  constructor(filename:string,private secret:string,now=Date.now,legacyPath?:string){
    if(secret.length<32)throw Error('Set a stable PAKSAP_ID_ISSUER_SECRET of at least 32 characters.');
    if(!isAbsolute(filename))throw Error('PAKSAP_COUNTER_DB must be an absolute path.');
    super(':memory:',now,true);
    this.db.exec('CREATE TABLE online_directory(uid TEXT PRIMARY KEY);');
    if(legacyPath){if(legacyPath===filename)throw Error('Counter and migration paths must differ.');this.legacy=new LegacyAccountMigration(legacyPath,now);}
    mkdirSync(dirname(filename),{recursive:true,mode:0o700});
    this.counter=new DatabaseSync(filename);
    chmodSync(filename,0o600);
    // Never silently use a legacy account database, or reset a counter.
    this.counter.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE;');
    const tables=this.counter.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    if(tables.some(r=>r.name!=='id_counter')){this.counter.close();super.close();throw Error('Counter path contains other tables. Refusing to open an account database.');}
    // Serialize initialization as well as allocation so two simultaneous
    // starts cannot reset or create a second counter row.
    this.counter.exec('BEGIN IMMEDIATE');
    try{
      const existing=this.counter.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='id_counter'").get();
      if(!existing){this.counter.exec("CREATE TABLE id_counter(singleton INTEGER PRIMARY KEY CHECK(singleton=1), first TEXT NOT NULL,last TEXT NOT NULL);");const high=this.legacy?.highWater||'0';this.counter.prepare('INSERT INTO id_counter VALUES(1,?,?)').run(high==='0'?'0':'1',high);}
      if(this.legacy&&this.last()<BigInt(this.legacy.highWater))throw Error('Counter is below the legacy high-water mark. Refusing to renumber existing IDs.');
      if(!this.counter.prepare("PRAGMA table_info(id_counter)").all().some(r=>r.name==='first'))this.counter.exec("ALTER TABLE id_counter ADD COLUMN first TEXT NOT NULL DEFAULT '0'; UPDATE id_counter SET first=CASE WHEN last='0' THEN '0' ELSE '1' END;");
      const last=this.last(),first=String(this.counter.prepare("SELECT first FROM id_counter WHERE singleton=1").get()?.first);if(!/^(0|[1-9][0-9]{0,38})$/.test(first)||BigInt(first)>last||(last>0n&&first==='0'))throw Error("Invalid first ID.");
      this.counter.exec('COMMIT');
    }catch(error){this.counter.exec('ROLLBACK');this.counter.close();super.close();throw error;}
    this.cleanupTimer=setInterval(()=>this.pruneVolatile(),60_000);this.cleanupTimer.unref();
  }
  close(){clearInterval(this.cleanupTimer);this.legacy?.close();this.counter.close();super.close();}
  private pruneVolatile(){
    const now=this.now();
    this.db.prepare('DELETE FROM account_sessions WHERE expires_at<=?').run(now);
    this.db.prepare('DELETE FROM account_limits WHERE expires_at<=?').run(now);
    this.db.exec('DELETE FROM accounts WHERE NOT EXISTS(SELECT 1 FROM account_sessions s WHERE s.owner=accounts.uid) AND NOT EXISTS(SELECT 1 FROM online_directory o WHERE o.uid=accounts.uid)');
    for(const [nonce,expires] of this.challenges)if(expires<=now)this.challenges.delete(nonce);
  }
  setOnline(uid:string,online:boolean){
    if(online)this.db.prepare('INSERT OR IGNORE INTO online_directory VALUES(?)').run(uid);
    else this.db.prepare('DELETE FROM online_directory WHERE uid=?').run(uid);
  }
  isOnline(uid:string){return !!this.db.prepare('SELECT 1 FROM online_directory WHERE uid=?').get(uid);}
  challenge(){
    const now=this.now();
    for(const [nonce,expires] of this.challenges)if(expires<=now)this.challenges.delete(nonce);
    if(this.challenges.size>=10000)throw new AccountError(429,'Connection service is busy. Retry shortly.');
    const nonce=randomBytes(32).toString('base64url');
    this.challenges.set(nonce,now+120000);return {nonce,epoch:this.epoch};
  }
  private consume(nonce:unknown){
    const expiry=typeof nonce==='string'?this.challenges.get(nonce):undefined;
    if(typeof nonce==='string')this.challenges.delete(nonce);
    if(!expiry||expiry<=this.now())throw new AccountError(403,'Challenge expired. Retry.');
  }
  private mac(body:string){return createHmac('sha256',this.secret).update(prefix+'.'+body).digest();}
  private last(){const value=String(this.counter.prepare('SELECT last FROM id_counter WHERE singleton=1').get()?.last);if(!/^(0|[1-9][0-9]{0,38})$/.test(value)||BigInt(value)>max)throw Error('Invalid counter state.');return BigInt(value);}
  allocate(input:Record<string,unknown>){
    if(Object.keys(input).some(k=>!['nonce','sign','exchange','proof'].includes(k)))throw new AccountError(400,'Only device public keys and proof are accepted.');
    const {sign,exchange,nonce,proof}=input;publicKey(sign);publicKey(exchange);
    this.consume(nonce);
    check(sign as string,JSON.stringify(['paksap-id-allocate-v1',nonce,sign,exchange]),proof);
    this.counter.exec('BEGIN IMMEDIATE');
    let number:string;
    try{const n=this.last()+1n;if(n>max)throw Error('ID space exhausted.');number=n.toString();this.counter.prepare("UPDATE id_counter SET first=CASE WHEN first='0' THEN ? ELSE first END,last=? WHERE singleton=1").run(number,number);this.counter.exec('COMMIT');}
    catch(e){this.counter.exec('ROLLBACK');throw e;}
    const body=Buffer.from(JSON.stringify({number,sign,exchange})).toString('base64url');
    return {number,uid:numberUid(number),certificate:prefix+'.'+body+'.'+this.mac(body).toString('base64url')};
  }
  async beginLegacyMigration(input:Record<string,unknown>){if(!this.legacy)throw new AccountError(410,'Legacy migration is disabled.');return this.legacy.start(input);}
  finishLegacyMigration(input:Record<string,unknown>){
    if(!this.legacy)throw new AccountError(410,'Legacy migration is disabled.');
    if(Object.keys(input).some(k=>!['nonce','proof'].includes(k)))throw new AccountError(400,'Original device proof is required.');
    const grant=this.legacy.consume(input.nonce),p=grant.profile;
    check(p.identityKeyPub,JSON.stringify(['paksap-legacy-migrate-v1',input.nonce,grant.uid,grant.number,p.identityKeyPub,p.ecdhKeyPub]),input.proof);
    const encoded=Buffer.from(JSON.stringify({number:grant.number,sign:p.identityKeyPub,exchange:p.ecdhKeyPub,legacyUid:grant.uid,legacyCode:p.paksapCode} satisfies IdCertificate)).toString('base64url');
    return {uid:grant.uid,number:grant.number,certificate:prefix+'.'+encoded+'.'+this.mac(encoded).toString('base64url')};
  }
  certificate(value:unknown):IdCertificate{
    if(typeof value!=='string'||value.length>2048)throw new AccountError(403,'Valid device ID certificate required.');
    const [label,body,signature,...rest]=value.split('.');
    if(label!==prefix||!body||!/^[A-Za-z0-9_-]+$/.test(body)||!/^[A-Za-z0-9_-]{43}$/.test(signature||'')||rest.length)throw new AccountError(403,'Invalid ID certificate.');
    const sig=Buffer.from(signature,'base64url'),expected=this.mac(body);
    if(sig.length!==expected.length||!timingSafeEqual(sig,expected))throw new AccountError(403,'Invalid ID certificate.');
    let cert:IdCertificate;try{cert=JSON.parse(Buffer.from(body,'base64url').toString());}catch{throw new AccountError(403,'Invalid ID certificate.');}
    if(!/^[1-9][0-9]{0,38}$/.test(cert.number)||BigInt(cert.number)>max||BigInt(cert.number)>this.last())throw new AccountError(403,'Invalid assigned ID.');
    if((cert.legacyUid!==undefined||cert.legacyCode!==undefined)&&(!/^pk_[a-f0-9]{32}$/.test(cert.legacyUid||'')||!/^PK-[A-F0-9]{24}$/.test(cert.legacyCode||'')))throw new AccountError(403,'Invalid legacy certificate.');
    publicKey(cert.sign);publicKey(cert.exchange);return cert;
  }
  connect(input:Record<string,unknown>,ua=''){
    if(Object.keys(input).some(k=>!['nonce','certificate','proof','directoryProof','profile'].includes(k)))throw new AccountError(400,'Credentials must stay on the device.');
    const cert=this.certificate(input.certificate);
    this.consume(input.nonce);
    check(cert.sign,JSON.stringify(['paksap-id-connect-v1',input.nonce,input.certificate]),input.proof);
    const uid=cert.legacyUid||numberUid(cert.number);
    check(cert.sign,directoryProof(uid,cert.sign,cert.exchange),input.directoryProof);
    const data=input.profile as Record<string,unknown>;
    if(!data||typeof data!=='object'||typeof data.displayName!=='string'||!data.displayName.trim()||[...data.displayName].length>64||/[\u0000-\u001f\u007f]/.test(data.displayName))throw new AccountError(400,'Invalid public display name.');
    const fields=['displayName','about','privacyLastSeen','privacyPhoto','privacyAbout','privacyCalls','readReceipts'];
    if(Object.keys(data).some(k=>!fields.includes(k)))throw new AccountError(400,'Only public profile settings are accepted.');
    const account={uid,username:uid,displayName:'PAKSAP '+cert.number,createdAt:0};
    // Dummy RAM-only row for existing realtime foreign keys. No user credentials.
    this.db.prepare('INSERT OR IGNORE INTO accounts(uid,username,display_name,salt,password_hash,created_at) VALUES(?,?,?,?,?,0)').run(uid,uid,account.displayName,Buffer.alloc(0),Buffer.alloc(0));
    let profile=this.profiles.own(uid);
    if(!profile)profile=this.profiles.publish(uid,String(data.displayName),{identityKeyPub:cert.sign,ecdhKeyPub:cert.exchange,proof:input.directoryProof},cert.legacyUid?{number:cert.number,code:cert.legacyCode!}:undefined);
    if(profile.identityKeyPub!==cert.sign||profile.ecdhKeyPub!==cert.exchange)throw new AccountError(403,'ID key mismatch.');
    profile=this.profiles.update(uid,data);
    return {...this.mintSession(account,ua),epoch:this.epoch,profile};
  }
  // Never expose the legacy credential or server-side key-reset paths.
  async register():Promise<OwnedSession>{throw new AccountError(410,'Use device-only account registration.');}
  async login():Promise<OwnedSession>{throw new AccountError(410,'Unlock the account on your own device.');}
  async verifyRecoveryPassword(){return false;}
}
