/**
 * First-party PAKSAP accounts. SQLite stores salted password hashes and
 * SHA-256 hashes of random session tokens, never passwords or session secrets.
 * No message, file, encryption private key, email or phone number is stored.
 */
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { BackgroundCallPush } from './backgroundCallPush.ts';
import { OwnedRetentionStore } from './ownedRetentionStore.ts';
import {OwnedPromotionStore} from './ownedPromotionStore.ts';
import { OwnedProfileStore } from './ownedProfileStore.ts';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';

const USERNAME = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
const TOKEN = /^paksap_account\.[A-Za-z0-9_-]{43}$/;
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const RENEW_WITHIN = 29 * 24 * 60 * 60 * 1000;
const FAILED_LOGIN_WINDOW = 15 * 60_000;
const DUMMY_SALT = Buffer.alloc(24, 81);
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

export class AccountError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export type OwnedAccount = { uid: string; username: string; displayName: string; createdAt: number; signInMethod?:'google'|'password' };
export type OwnedSession = { account: OwnedAccount; token: string; expiresAt: number };
export type AccountLogin = { id: string; label: string; createdAt: number; expiresAt: number; current: boolean };
const SESSION_ID = /^[a-f0-9]{32}$/;
function deviceLabel(ua: string): string {
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iPhone / iPad' : /Windows/i.test(ua) ? 'Windows' : /Macintosh|Mac OS/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'Device';
  const browser = /PAKSAPAndroid|PAKSAPDesktop/i.test(ua) ? 'PAKSAP app' : /Edg|EdgiOS|EdgA/i.test(ua) ? 'Edge' : /Firefox|FxiOS/i.test(ua) ? 'Firefox' : /Chrome|CriOS/i.test(ua) ? 'Chrome' : /Safari/i.test(ua) ? 'Safari' : 'Browser';
  return os + ' · ' + browser;
}
type AccountRow = { uid: string; username: string; display_name: string; created_at: number; salt: Uint8Array; password_hash: Uint8Array };

function canonicalUsername(value: unknown): string {
  if (typeof value !== 'string' || !USERNAME.test(value.trim().toLowerCase())) {
    throw new AccountError(400, 'Use a username of 3–32 letters, numbers, dots, underscores or hyphens.');
  }
  return value.trim().toLowerCase();
}

function validPassword(value: unknown, registration: boolean): string {
  // No composition tricks, forced trimming, or silent password truncation.
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 256 ||
      (registration && [...value].length < 15) || !value.length) {
    throw new AccountError(400, registration ? 'Choose a passphrase of at least 15 characters (maximum 256 UTF-8 bytes).' : 'Invalid username or passphrase.');
  }
  return value;
}

function publicAccount(row: AccountRow): OwnedAccount {
  return { uid: row.uid, username: row.username, displayName: row.display_name, createdAt: row.created_at };
}

function tokenHash(token: string) { return createHash('sha256').update(token).digest('hex'); }

export class OwnedAccountStore {
  protected readonly db: DatabaseSync;
  readonly profiles: OwnedProfileStore;
  readonly promotions:OwnedPromotionStore;
  readonly retention: OwnedRetentionStore;
  private callPush?:BackgroundCallPush;
  backgroundCallPush(){return this.callPush??=new BackgroundCallPush(this.db,this.now);}
  private kdfInFlight = 0;
  private readonly kdfWaiters: (()=>void)[] = [];
  private lastCleanup = 0;
  constructor(filename: string, protected readonly now: () => number = Date.now, private readonly deviceOnly = false) {
    if (filename !== ':memory:') {
      if(process.env.NODE_ENV==='production')throw Error('Legacy account databases are disabled in production.');
      if (!isAbsolute(filename)) throw new Error('Account database requires an absolute path.');
      mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(filename);
    if (filename !== ':memory:') chmodSync(filename, 0o600);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA temp_store=MEMORY;
      PRAGMA busy_timeout = 5000;
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS accounts(
        uid TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL,
        salt BLOB NOT NULL, password_hash BLOB NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS google_identities(
        provider_uid TEXT PRIMARY KEY, owner TEXT UNIQUE NOT NULL REFERENCES accounts(uid) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS account_sessions(
        token_hash TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(uid) ON DELETE CASCADE,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS account_sessions_owner ON account_sessions(owner,created_at);
      CREATE INDEX IF NOT EXISTS account_sessions_expiry ON account_sessions(expires_at);
      CREATE TABLE IF NOT EXISTS account_recovery_epochs(owner TEXT PRIMARY KEY REFERENCES accounts(uid) ON DELETE CASCADE, recovered_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS account_limits(
        bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS account_limits_expiry ON account_limits(expires_at);
    `);
    // Upgrade existing databases without dropping a session or changing its token.
    this.tx(() => {
      const cols = this.db.prepare('PRAGMA table_info(account_sessions)').all().map(row => String(row.name));
      if (!cols.includes('session_id')) this.db.exec('ALTER TABLE account_sessions ADD COLUMN session_id TEXT');
      if (!cols.includes('device_label')) this.db.exec("ALTER TABLE account_sessions ADD COLUMN device_label TEXT NOT NULL DEFAULT 'Existing device'");
      this.db.exec("UPDATE account_sessions SET session_id=lower(hex(randomblob(16))) WHERE session_id IS NULL; CREATE UNIQUE INDEX IF NOT EXISTS account_sessions_public_id ON account_sessions(session_id);");
    });
    this.profiles = new OwnedProfileStore(this.db, deviceOnly);
    this.promotions = new OwnedPromotionStore(this.db,deviceOnly);
    this.retention = new OwnedRetentionStore(this.db,this.now);
  }

  close() { this.db.close(); }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  rateLimit(scope: string, key: string, max: number, window: number): boolean {
    const now = this.now();
    const bucket = tokenHash(scope + '\0' + key);
    return this.tx(() => {
      if (now >= this.lastCleanup + 60000) {
        this.db.prepare('DELETE FROM account_limits WHERE expires_at <= ?').run(now);
        this.db.prepare('DELETE FROM account_sessions WHERE expires_at <= ?').run(now);
        this.lastCleanup = now;
      }
      const row = this.db.prepare('SELECT attempts, expires_at FROM account_limits WHERE bucket = ?').get(bucket);
      if (row && Number(row.expires_at) > now && Number(row.attempts) >= max) return false;
      if (row && Number(row.expires_at) > now) this.db.prepare('UPDATE account_limits SET attempts=attempts+1 WHERE bucket=?').run(bucket);
      else this.db.prepare('INSERT INTO account_limits(bucket,attempts,expires_at) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=1,expires_at=excluded.expires_at').run(bucket, now + window);
      return true;
    });
  }

  private async hashPassword(password: string, salt: Uint8Array): Promise<Buffer> {
    // Bound memory use and queue short bursts instead of rejecting the fourth
    // simultaneous visitor. These are throughput safeguards, not account quotas.
    if (this.kdfInFlight >= 3) {
      if (this.kdfWaiters.length >= 12) throw new AccountError(429, 'Sign-in is busy. Please retry shortly.');
      await new Promise<void>((resolve,reject)=>{
        const grant=()=>{clearTimeout(timer);resolve();};
        const timer=setTimeout(()=>{
          const index=this.kdfWaiters.indexOf(grant);
          if(index>=0)this.kdfWaiters.splice(index,1);
          reject(new AccountError(429,'Sign-in is busy. Please retry shortly.'));
        },10_000);
        this.kdfWaiters.push(grant);
      });
    } else this.kdfInFlight++;
    try {
      return await new Promise<Buffer>((resolve, reject) => scrypt(password, salt, 64, SCRYPT_OPTIONS,
        (error, key) => error ? reject(error) : resolve(key)));
    } finally { const next=this.kdfWaiters.shift();if(next)next();else this.kdfInFlight--; }
  }

  private findUsername(username: string): AccountRow | undefined {
    return this.db.prepare('SELECT * FROM accounts WHERE username=?').get(username) as AccountRow | undefined;
  }

  protected mintSession(account: OwnedAccount, ua = ''): OwnedSession {
    const token = 'paksap_account.' + randomBytes(32).toString('base64url');
    const now = this.now();
    const expiresAt = now + (this.deviceOnly?15*60_000:SESSION_TTL);
    this.tx(() => {
      this.db.prepare('DELETE FROM account_sessions WHERE owner=? AND expires_at<=?').run(account.uid, now);
      this.db.prepare('INSERT INTO account_sessions(token_hash,owner,created_at,expires_at,session_id,device_label) VALUES(?,?,?,?,?,?)')
        .run(tokenHash(token), account.uid, now, expiresAt, randomBytes(16).toString('hex'), deviceLabel(ua));
    });
    return { account:{...account,signInMethod:this.db.prepare('SELECT 1 FROM google_identities WHERE owner=?').get(account.uid)?'google':'password'}, token, expiresAt };
  }

  async register(input: {username?: unknown; password?: unknown; displayName?: unknown}, ua = ''): Promise<OwnedSession> {
    const username = canonicalUsername(input.username);
    const password = validPassword(input.password, true);
    const displayName = typeof input.displayName === 'string' ? input.displayName.trim() : '';
    if (!displayName || [...displayName].length > 64 || /[\u0000-\u001f\u007f]/.test(displayName)) {
      throw new AccountError(400, 'Enter a display name of 1–64 characters.');
    }
    const salt = randomBytes(24);
    const passwordHash = await this.hashPassword(password, salt);
    const account = {uid: 'pk_' + randomUUID().replace(/-/g, ''), username, displayName, createdAt: this.now()};
    // The caller cannot choose a UID, overwrite an account, or claim another
    // user's Firebase identity. Legacy migration requires a separate verified flow.
    try {
      this.db.prepare('INSERT INTO accounts(uid,username,display_name,salt,password_hash,created_at) VALUES(?,?,?,?,?,?)')
        .run(account.uid, username, displayName, salt, passwordHash, account.createdAt);
    } catch (error) {
      if (this.findUsername(username)) throw new AccountError(409, 'This username is unavailable.');
      throw error;
    }
    return this.mintSession(account,ua);
  }

  // Only called after the backend validates a Google-provider Firebase token.
  // No email-based account linking: provider subject is the stable identifier.
  loginGoogle(providerUid:string,displayName:string,ua=''):OwnedSession {
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(providerUid))throw new AccountError(401,'Invalid Google account identity.');
    const account=this.tx(()=>{
      const existing=this.db.prepare('SELECT a.* FROM google_identities g JOIN accounts a ON a.uid=g.owner WHERE g.provider_uid=?').get(providerUid) as AccountRow|undefined;
      if(existing)return publicAccount(existing);
      const uid='pk_'+randomUUID().replace(/-/g,'');
      const username='google_'+randomBytes(10).toString('hex');
      const clean=[...displayName.replace(/[\u0000-\u001f\u007f]/g,'').trim()].slice(0,64).join('')||'Paksap User';
      const createdAt=this.now();
      // Google-only accounts have no usable password. Store a random
      // unreachable verifier rather than a generated password or provider token.
      this.db.prepare('INSERT INTO accounts(uid,username,display_name,salt,password_hash,created_at) VALUES(?,?,?,?,?,?)').run(uid,username,clean,randomBytes(24),randomBytes(64),createdAt);
      this.db.prepare('INSERT INTO google_identities(provider_uid,owner) VALUES(?,?)').run(providerUid,uid);
      return {uid,username,displayName:clean,createdAt};
    });
    return this.mintSession(account,ua);
  }

  async login(input: {username?: unknown; password?: unknown}, ua = ''): Promise<OwnedSession> {
    const username = canonicalUsername(input.username);
    const password = validPassword(input.password, false);
    // Limit by normalized username as well as the request IP (at router level).
    // Both existing/non-existing accounts take the same KDF path.
    const bucket=tokenHash('login-failed-user\0'+username);
    const failures=this.db.prepare('SELECT attempts,expires_at FROM account_limits WHERE bucket=?').get(bucket);
    if(failures&&Number(failures.expires_at)>this.now()&&Number(failures.attempts)>=8)throw new AccountError(429,'Too many unsuccessful sign-in attempts. Try again later.');
    const row = this.findUsername(username);
    const actual = await this.hashPassword(password, row?.salt || DUMMY_SALT);
    const expected = row ? Buffer.from(row.password_hash) : Buffer.alloc(64);
    if (!timingSafeEqual(actual, expected) || !row) {
      this.rateLimit('login-failed-user',username,8,FAILED_LOGIN_WINDOW);
      throw new AccountError(401, 'Invalid username or passphrase.');
    }
    this.db.prepare('DELETE FROM account_limits WHERE bucket=?').run(bucket);
    return this.mintSession(publicAccount(row),ua);
  }

  verify(token: string): OwnedSession | null {
    if (!TOKEN.test(token)) return null;
    const row = this.db.prepare(`SELECT a.*, s.expires_at FROM account_sessions s JOIN accounts a ON a.uid=s.owner
      WHERE s.token_hash=? AND s.expires_at>?`).get(tokenHash(token), this.now()) as (AccountRow & {expires_at: number}) | undefined;
    return row ? { account: {...publicAccount(row),signInMethod:this.db.prepare('SELECT 1 FROM google_identities WHERE owner=?').get(row.uid)?'google':'password'}, token, expiresAt: row.expires_at } : null;
  }

  // Renew only a still-valid, explicitly presented session. Revoked or expired
  // tokens can never be recreated here; no password is retained by the browser.
  refresh(token:string):OwnedSession|null {
    const current=this.verify(token);
    if(!current||current.expiresAt-this.now()>(this.deviceOnly?10*60_000:RENEW_WITHIN))return current;
    const expiresAt=this.now()+(this.deviceOnly?15*60_000:SESSION_TTL);
    const updated=this.db.prepare('UPDATE account_sessions SET expires_at=? WHERE token_hash=? AND expires_at>?').run(expiresAt,tokenHash(token),this.now());
    return updated.changes?{...current,expiresAt}:null;
  }

  listSessions(token: string): AccountLogin[] {
    const session=this.verify(token);
    if(!session)throw new AccountError(401,'Sign in required.');
    return this.db.prepare('SELECT session_id,device_label,created_at,expires_at,token_hash FROM account_sessions WHERE owner=? AND expires_at>? ORDER BY created_at DESC,rowid DESC')
      .all(session.account.uid,this.now()).map(row=>({id:String(row.session_id),label:String(row.device_label),createdAt:Number(row.created_at),expiresAt:Number(row.expires_at),current:row.token_hash===tokenHash(token)}))
      .sort((a,b)=>Number(b.current)-Number(a.current));
  }

  revokeOtherSessions(token:string, target?:string): number {
    return this.tx(()=>{
      const session=this.verify(token);
      if(!session)throw new AccountError(401,'Sign in required.');
      const current=tokenHash(token);
      if(target!==undefined){
        if(!SESSION_ID.test(target))throw new AccountError(400,'Invalid session.');
        const result=this.db.prepare('DELETE FROM account_sessions WHERE owner=? AND session_id=? AND token_hash<>? AND expires_at>?').run(session.account.uid,target,current,this.now());
        if(!result.changes)throw new AccountError(404,'Other active session not found.');
        return Number(result.changes);
      }
      const result=this.db.prepare('DELETE FROM account_sessions WHERE owner=? AND token_hash<>?').run(session.account.uid,current);
      return Number(result.changes);
    });
  }

  isGoogleIdentity(uid:string,providerUid:string):boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM google_identities WHERE owner=? AND provider_uid=?').get(uid,providerUid));
  }

  async verifyRecoveryPassword(uid:string,password:unknown):Promise<boolean>{
    if(!this.rateLimit('recovery-password',uid,5,15*60_000))throw new AccountError(429,'Too many recovery attempts. Try again later.');
    if(this.db.prepare('SELECT 1 FROM google_identities WHERE owner=?').get(uid))return false;
    const row=this.db.prepare('SELECT * FROM accounts WHERE uid=?').get(uid) as AccountRow|undefined;
    const actual=await this.hashPassword(validPassword(password,false),row?.salt||DUMMY_SALT);
    return Boolean(row&&timingSafeEqual(actual,Buffer.from(row.password_hash)));
  }

  /** Fresh credential has already been verified by the recovery route. */
  recoverPrimaryIdentity(token:string,input:Record<string,unknown>){
    return this.tx(()=>{
      const session=this.verify(token);
      if(!session)throw new AccountError(401,'Sign in again before recovering your identity.');
      const uid=session.account.uid;
      const profile=this.profiles.recover(uid,input);
      this.db.prepare('INSERT INTO account_recovery_epochs(owner,recovered_at) VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET recovered_at=excluded.recovered_at').run(uid,this.now());
      this.db.prepare('DELETE FROM account_sessions WHERE owner=? AND token_hash<>?').run(uid,tokenHash(token));
      return profile;
    });
  }

  linkedSessionAllowed(uid:string,issuedAt:number):boolean {
    const row=this.db.prepare('SELECT recovered_at FROM account_recovery_epochs WHERE owner=?').get(uid);
    return !row||issuedAt>Number(row.recovered_at);
  }

  revoke(token: string): void {
    if (TOKEN.test(token)) this.db.prepare('DELETE FROM account_sessions WHERE token_hash=?').run(tokenHash(token));
  }

  revokeAll(uid: string): void {
    this.db.prepare('DELETE FROM account_sessions WHERE owner=?').run(uid);
  }
}

/** Legacy regression/migration utility; never used by the production app. */
export function openConfiguredAccountStore(): OwnedAccountStore | undefined {
  if(process.env.NODE_ENV==='production')throw Error('Legacy persistent account storage is disabled.');
  const filename = process.env.PAKSAP_ACCOUNT_DB;
  if (!filename) return undefined;
  const production = process.env.NODE_ENV === 'production';
  if (production && (!isAbsolute(filename) || filename === ':memory:')) throw new Error('Set PAKSAP_ACCOUNT_DB to an absolute persistent database path.');
  if (production && process.env.RAILWAY_ENVIRONMENT_ID && (
      !process.env.RAILWAY_VOLUME_MOUNT_PATH ||
      !resolve(filename).startsWith(resolve(process.env.RAILWAY_VOLUME_MOUNT_PATH) + sep))) {
    throw new Error('The production account database must reside inside the Railway volume.');
  }
  return new OwnedAccountStore(filename);
}
