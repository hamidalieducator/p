import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { UserPublicProfile } from '../types/paksap.ts';
import { AccountError } from './ownedAccountStore.ts';
export const OWNED_UID = /^pk_[a-f0-9]{32}$/;
const CODE = /^PK-[A-F0-9]{24}$/;
const SCOPES = ['everyone','contacts','nobody'];
const CALL_SCOPES = ['everyone','contacts','silence_unknown'];

export function directoryProof(uid: string, signingKey: string, exchangeKey: string): string {
  return JSON.stringify(['paksap-directory-key-v1',uid,signingKey,exchangeKey]);
}
function ecPublic(value: unknown) {
  if (typeof value !== 'string' || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new AccountError(400,'Invalid public encryption key.');
  try {
    const key = createPublicKey({key:Buffer.from(value,'base64url'),format:'der',type:'spki'});
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('Unsupported key');
    return key;
  } catch {throw new AccountError(400,'A valid P-256 public key is required.');}
}
function checkProof(uid:string, sign:string, exchange:string, signature:unknown, verifier:string=sign) {
  ecPublic(sign); ecPublic(exchange);
  if (typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
    !verify('sha256',Buffer.from(directoryProof(uid,sign,exchange)),{key:ecPublic(verifier),dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url'))) {
    throw new AccountError(403,'Device key possession could not be verified.');
  }
}
// A unique challenge for every socket prevents replay on a new connection.
export function ownedSocketProof(uid:string,deviceId:string,nonce:string):string {
  return JSON.stringify(['paksap-socket-v1',uid,deviceId,nonce]);
}
export function verifyOwnedSocketProof(uid:string,deviceId:string,nonce:string,identityKeyPub:string,signature:unknown):boolean {
  try {
    return typeof signature === 'string' && /^[A-Za-z0-9_-]{86}$/.test(signature) &&
      verify('sha256',Buffer.from(ownedSocketProof(uid,deviceId,nonce)),{key:ecPublic(identityKeyPub),dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url'));
  } catch { return false; }
}
function validateMetadata(input: Record<string,unknown>, profile: UserPublicProfile): UserPublicProfile {
  const next = {...profile};
  if (input.displayName !== undefined) {
    if (typeof input.displayName !== 'string' || !input.displayName.trim() || [...input.displayName.trim()].length>64 || /[\u0000-\u001f\u007f]/.test(input.displayName)) throw new AccountError(400,'Invalid display name.');
    next.displayName=input.displayName.trim();
  }
  if (input.about !== undefined) {
    if (typeof input.about !== 'string' || [...input.about].length>160 || /[\u0000-\u001f\u007f]/.test(input.about)) throw new AccountError(400,'Invalid about text.');
    next.about=input.about;
  }
  for (const field of ['privacyLastSeen','privacyPhoto','privacyAbout'] as const) {
    const value=input[field];
    if(value!==undefined) {
      if(typeof value!=='string'||!SCOPES.includes(value)) throw new AccountError(400,'Invalid privacy setting.');
      next[field]=value as UserPublicProfile[typeof field];
    }
  }
  if(input.privacyCalls!==undefined) {
    if(typeof input.privacyCalls!=='string'||!CALL_SCOPES.includes(input.privacyCalls)) throw new AccountError(400,'Invalid call privacy setting.');
    next.privacyCalls=input.privacyCalls as UserPublicProfile['privacyCalls'];
  }
  if(input.readReceipts!==undefined) {
    if(typeof input.readReceipts!=='boolean') throw new AccountError(400,'Invalid receipt setting.');
    next.readReceipts=input.readReceipts;
  }
  return next;
}

/** Minimal public directory only. No messages, contacts, private settings,
 * call records, or private key material are accepted or stored. */
export class OwnedProfileStore {
  constructor(private db: DatabaseSync, private deviceOnly=false) {
    db.exec(`CREATE TABLE IF NOT EXISTS account_profiles(
      uid TEXT PRIMARY KEY REFERENCES accounts(uid) ON DELETE CASCADE,
      code TEXT UNIQUE NOT NULL, profile TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_number_allocator(id INTEGER PRIMARY KEY CHECK(id=1), last_number TEXT NOT NULL);
    INSERT OR IGNORE INTO account_number_allocator(id,last_number) VALUES(1,'0');`);
  }

  own(uid: string): UserPublicProfile | null {
    if (!OWNED_UID.test(uid)) return null;
    const row=this.db.prepare('SELECT profile FROM account_profiles WHERE uid=?').get(uid);
    return row ? JSON.parse(String(row.profile)) : null;
  }

  publish(uid:string, displayName:string, input:Record<string,unknown>, legacy?:{number:string;code:string}): UserPublicProfile {
    if (!OWNED_UID.test(uid)) throw new AccountError(403,'Invalid account.');
    if (this.own(uid)) throw new AccountError(409,'This account already has a device identity. Use the original device or link through QR.');
    const sign=input.identityKeyPub, exchange=input.ecdhKeyPub;
    if(typeof sign!=='string'||typeof exchange!=='string') throw new AccountError(400,'Public device keys are required.');
    checkProof(uid,sign,exchange,input.proof);
    const profile:UserPublicProfile={
      uid,displayName,paksapCode:this.deviceOnly?'PK-'+BigInt('0x'+uid.slice(3)).toString().padStart(6,'0'):'PK-'+randomBytes(12).toString('hex').toUpperCase(),about:'',
      photoUrl:'',identityKeyPub:sign,ecdhKeyPub:exchange,
      keyFingerprint:createHash('sha256').update(sign+':'+exchange).digest('hex').slice(0,32).toUpperCase(),
      // Conservative defaults: users decide whether to expose personal data.
      privacyLastSeen:'contacts',privacyPhoto:'nobody',privacyAbout:'nobody',privacyCalls:'contacts',readReceipts:true
    };
    if(this.deviceOnly){
      profile.accountNumber=legacy?.number||BigInt('0x'+uid.slice(3)).toString();
      if(legacy)profile.paksapCode=legacy.code;
      this.db.prepare('INSERT INTO account_profiles(uid,code,profile) VALUES(?,?,?)').run(uid,profile.paksapCode,JSON.stringify(profile));
      return profile;
    }
    // Serial allocation and profile creation commit together. Store the integer
    // as decimal text, so it never wraps at JS/SQLite's integer limits.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const last=this.db.prepare('SELECT last_number FROM account_number_allocator WHERE id=1').get();
      if(!last||!/^\d+$/.test(String(last.last_number)))throw new Error('Account allocator is unavailable.');
      profile.accountNumber=(BigInt(String(last.last_number))+1n).toString();
      this.db.prepare('INSERT INTO account_profiles(uid,code,profile) VALUES(?,?,?)').run(uid,profile.paksapCode,JSON.stringify(profile));
      this.db.prepare('UPDATE account_number_allocator SET last_number=? WHERE id=1').run(profile.accountNumber);
      this.db.exec('COMMIT');return profile;
    } catch(error) {this.db.exec('ROLLBACK');throw error;}
  }

  update(uid:string,input:Record<string,unknown>):UserPublicProfile {
    const profile=this.own(uid);
    if(!profile) throw new AccountError(404,'Publish your device identity first.');
    const allowed=new Set(['displayName','about','privacyLastSeen','privacyPhoto','privacyAbout','privacyCalls','readReceipts']);
    if(Object.keys(input).some(k=>!allowed.has(k))) throw new AccountError(400,'Unsupported public profile field.');
    const next=validateMetadata(input,profile);
    this.db.prepare('UPDATE account_profiles SET profile=? WHERE uid=?').run(JSON.stringify(next),uid);
    return next;
  }

  rotate(uid:string,input:Record<string,unknown>):UserPublicProfile {
    const profile=this.own(uid);
    if(!profile) throw new AccountError(404,'Publish your device identity first.');
    const sign=input.identityKeyPub,exchange=input.ecdhKeyPub;
    if(typeof sign!=='string'||typeof exchange!=='string') throw new AccountError(400,'Public device keys are required.');
    checkProof(uid,sign,exchange,input.proof);
    // Replacing public keys requires the currently registered signing key.
    checkProof(uid,sign,exchange,input.previousProof,profile.identityKeyPub);
    const next={...profile,identityKeyPub:sign,ecdhKeyPub:exchange,
      keyFingerprint:createHash('sha256').update(sign+':'+exchange).digest('hex').slice(0,32).toUpperCase()};
    this.db.prepare('UPDATE account_profiles SET profile=? WHERE uid=?').run(JSON.stringify(next),uid);
    return next;
  }

  /** Only called by the authenticated, explicitly confirmed recovery transaction. */
  recover(uid:string,input:Record<string,unknown>):UserPublicProfile {
    const profile=this.own(uid);
    if(!profile)throw new AccountError(404,'No registered encryption identity.');
    if(input.expectedFingerprint!==profile.keyFingerprint)throw new AccountError(409,'The account identity changed. Reload and try again.');
    const sign=input.identityKeyPub,exchange=input.ecdhKeyPub;
    if(typeof sign!=='string'||typeof exchange!=='string')throw new AccountError(400,'New public device keys are required.');
    checkProof(uid,sign,exchange,input.proof);
    const next={...profile,identityKeyPub:sign,ecdhKeyPub:exchange,keyFingerprint:createHash('sha256').update(sign+':'+exchange).digest('hex').slice(0,32).toUpperCase()};
    this.db.prepare('UPDATE account_profiles SET profile=? WHERE uid=?').run(JSON.stringify(next),uid);
    return next;
  }

  byCode(code:string,viewer:string):UserPublicProfile|null {
    if (!(this.deviceOnly ? (/^PK-[0-9]{6,39}$/.test(code)||CODE.test(code)) : CODE.test(code))) return null;
    const row=this.db.prepare('SELECT profile FROM account_profiles WHERE code=?').get(code) || (this.deviceOnly&&/^PK-[0-9]{6,39}$/.test(code)?this.db.prepare("SELECT profile FROM account_profiles WHERE json_extract(profile,'$.accountNumber')=?").get(BigInt(code.slice(3)).toString()):undefined);
    return row ? this.mask(JSON.parse(String(row.profile)),viewer) : null;
  }

  byUid(uid:string,viewer:string):UserPublicProfile|null {
    const profile=this.own(uid);
    return profile ? this.mask(profile,viewer) : null;
  }

  private mask(profile:UserPublicProfile,viewer:string):UserPublicProfile {
    if (profile.uid===viewer) return profile;
    // Contact membership is deliberately device-only. Never disclose a
    // contacts-only field from the server without membership evidence.
    const {accountNumber:_privateAccountNumber,...publicFields}=profile;
    return {...publicFields,about:profile.privacyAbout==='everyone'?profile.about:'',photoUrl:''};
  }
}
