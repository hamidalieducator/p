// Temporary, read-only bridge for installations predating device certificates.
// It never creates or modifies an account in the old database. Only the
// original passphrase AND original device signing key can obtain a certificate.
import {DatabaseSync} from 'node:sqlite';
import {scrypt,timingSafeEqual,randomBytes,createPublicKey} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {existsSync} from 'node:fs';
import {AccountError} from './ownedAccountStore.ts';
import type {UserPublicProfile} from '../types/paksap.ts';
const UID=/^pk_[a-f0-9]{32}$/;
const CODE=/^PK-[A-F0-9]{24}$/;
const MAX=(1n<<128n)-1n;
const integer=(v:unknown)=>typeof v==='string'&&/^(0|[1-9][0-9]{0,38})$/.test(v)&&BigInt(v)<=MAX;
const key=(v:unknown)=>{
  if(typeof v!=='string'||v.length>512||! /^[A-Za-z0-9_-]+$/.test(v))return false;
  try{const k=createPublicKey({key:Buffer.from(v,'base64url'),format:'der',type:'spki'});return k.asymmetricKeyType==='ec'&&k.asymmetricKeyDetails?.namedCurve==='prime256v1';}catch{return false;}
};
interface Grant {uid:string;number:string;profile:UserPublicProfile;expires:number}
export class LegacyAccountMigration {
  private readonly db:DatabaseSync;
  private readonly numbers=new Map<string,string>();
  private readonly grants=new Map<string,Grant>();
  private hashing=0;
  readonly highWater:string;
  constructor(path:string,private now=Date.now){
    if(!isAbsolute(path)||!existsSync(path))throw Error('Legacy migration database must exist on the original volume.');
    this.db=new DatabaseSync(path,{readOnly:true});
    try{
      const last=String(this.db.prepare('SELECT last_number FROM account_number_allocator WHERE id=1').get()?.last_number);
      if(!integer(last))throw Error('Legacy ID counter is invalid.');
      let next=BigInt(last);
      const seen=new Set<string>(),unnumbered:string[]=[];
      // A stable order reserves numbers for pre-counter profiles, without
      // modifying the legacy file or retaining an additional persistent map.
      for(const row of this.db.prepare('SELECT uid,code,profile FROM account_profiles ORDER BY uid').iterate()){
        const uid=String(row.uid),p=JSON.parse(String(row.profile)) as UserPublicProfile;
        if(!UID.test(uid)||p.uid!==uid||!CODE.test(String(row.code))||p.paksapCode!==row.code||!key(p.identityKeyPub)||!key(p.ecdhKeyPub))
          throw Error('A legacy profile cannot be safely migrated. Keep the original installation.');
        if(p.accountNumber===undefined||p.accountNumber===null||p.accountNumber===''){unnumbered.push(uid);continue;}
        if(!integer(p.accountNumber)||BigInt(p.accountNumber)===0n||BigInt(p.accountNumber)>next||seen.has(p.accountNumber))throw Error('Duplicate or invalid legacy ID; migration stopped.');
        seen.add(p.accountNumber);this.numbers.set(uid,p.accountNumber);
      }
      for(const uid of unnumbered){if(next===MAX)throw Error('ID counter exhausted.');this.numbers.set(uid,(++next).toString());}
      this.highWater=next.toString();
    }catch(e){this.db.close();throw e;}
  }
  close(){this.grants.clear();this.db.close();}
  private prune(){for(const [id,g] of this.grants)if(g.expires<=this.now())this.grants.delete(id);}
  async start(input:Record<string,unknown>){
    if(Object.keys(input).some(k=>!['username','password'].includes(k)))throw new AccountError(400,'Only existing account credentials are accepted for migration.');
    const username=typeof input.username==='string'?input.username.trim().toLowerCase():'';
    const password=typeof input.password==='string'?input.password:'';
    if(!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username)||[...password].length<15||Buffer.byteLength(password)>256)throw new AccountError(400,'Enter the original username and passphrase (15–256 characters).');
    if(this.hashing>=2)throw new AccountError(429,'Migration is busy. Retry shortly.');
    this.prune();if(this.grants.size>=1000)throw new AccountError(429,'Migration is busy. Retry shortly.');
    const row=this.db.prepare('SELECT uid,salt,password_hash FROM accounts WHERE username=?').get(username);
    this.hashing++;
    let actual:Buffer;
    try{actual=await new Promise<Buffer>((resolve,reject)=>scrypt(password,row?.salt instanceof Uint8Array?row.salt:Buffer.alloc(24,81),64,{N:32768,r:8,p:3,maxmem:64*1024*1024},(error,hash)=>error?reject(error):resolve(hash)));}finally{this.hashing--;}
    if(!row||!(row.password_hash instanceof Uint8Array)||row.password_hash.length!==64||!timingSafeEqual(actual,row.password_hash))throw new AccountError(401,'Incorrect legacy username or passphrase.');
    const uid=String(row.uid),number=this.numbers.get(uid);
    if(!number)throw new AccountError(409,'This legacy account has no registered encryption identity. Existing encrypted accounts require the original device or backup; unactivated accounts must create a new ID.');
    const entry=this.db.prepare('SELECT profile FROM account_profiles WHERE uid=?').get(uid);
    const profile=JSON.parse(String(entry?.profile)) as UserPublicProfile;
    const nonce=randomBytes(32).toString('base64url');
    this.grants.set(nonce,{uid,number,profile,expires:this.now()+120000});
    return {nonce,uid,number,profile};
  }
  consume(nonce:unknown):Grant{
    this.prune();const g=typeof nonce==='string'?this.grants.get(nonce):undefined;if(typeof nonce==='string')this.grants.delete(nonce);
    if(!g)throw new AccountError(403,'Migration request expired. Retry on the original device.');
    return g;
  }
}
