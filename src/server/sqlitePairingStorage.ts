import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { PairingRequestRecord, LinkedDeviceRecord, LinkedSessionRecord } from './pairingEngine.ts';
import type { PairingApprovalInput, PairingStorage, StorageResult } from './pairingStorage.ts';

function equal(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}
type Table = 'pairings' | 'devices' | 'sessions' | 'limits';

/** Private transactional store on a persistent volume. A single service replica
 * owns signaling and the SQLite database. No plaintext messages are stored. */
export class SqlitePairingStorage implements PairingStorage {
  private readonly db: DatabaseSync;
  private lastCleanup = 0;

  constructor(filename: string) {
    if (filename !== ':memory:') {
      if (!isAbsolute(filename)) throw new Error('PAKSAP_PAIRING_DB must be an absolute path.');
      mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(filename);
    if (filename !== ':memory:') chmodSync(filename, 0o600);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS pairings (id TEXT PRIMARY KEY, body TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, owner TEXT NOT NULL, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS device_owner ON devices(owner);
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, owner TEXT NOT NULL, device TEXT NOT NULL, body TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS session_owner_device ON sessions(owner,device);
      CREATE INDEX IF NOT EXISTS session_expiration ON sessions(expires);
      CREATE INDEX IF NOT EXISTS pairing_expiration ON pairings(expires);
      CREATE TABLE IF NOT EXISTS limits (id TEXT PRIMARY KEY, body TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS limit_expiration ON limits(expires);
    `);
  }
  close() { this.db.close(); }
  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private row<T>(table: Table, id: string): T | null {
    const row = this.db.prepare(`SELECT body FROM ${table} WHERE id = ?`).get(id);
    return row ? JSON.parse(String(row.body)) as T : null;
  }
  private ownerRows<T>(table: 'devices' | 'sessions', uid: string, device?: string): T[] {
    const rows = device === undefined
      ? this.db.prepare(`SELECT body FROM ${table} WHERE owner = ?`).all(uid)
      : this.db.prepare('SELECT body FROM sessions WHERE owner = ? AND device = ?').all(uid, device);
    return rows.map(r => JSON.parse(String(r.body)) as T);
  }
  private putPairing(p: PairingRequestRecord, insert = false) {
    const expiry = p.issuedSessionExpiresAt || p.expiresAt;
    if (insert) this.db.prepare('INSERT INTO pairings(id,body,expires) VALUES(?,?,?)').run(p.pairingId, JSON.stringify(p), expiry);
    else this.db.prepare('UPDATE pairings SET body=?, expires=? WHERE id=?').run(JSON.stringify(p), expiry, p.pairingId);
  }
  private putDevice(d: LinkedDeviceRecord) {
    this.db.prepare('INSERT INTO devices(id,owner,body) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
      .run(`${d.ownerId}:${d.deviceId}`, d.ownerId, JSON.stringify(d));
  }
  private putSession(s: LinkedSessionRecord) {
    this.db.prepare('INSERT INTO sessions(id,owner,device,body,expires) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
      .run(s.sessionId, s.uid, s.deviceId, JSON.stringify(s), s.expiresAt);
  }
  private cleanup(now: number) {
    if (now < this.lastCleanup + 60_000) return;
    this.db.prepare('DELETE FROM pairings WHERE expires < ?').run(now - 86_400_000);
    this.db.prepare('DELETE FROM sessions WHERE expires < ?').run(now - 86_400_000);
    this.db.prepare('DELETE FROM limits WHERE expires < ?').run(now);
    // Remove expired key envelopes promptly even when no browser tries to claim them.
    const expired = this.db.prepare('SELECT body FROM pairings WHERE expires <= ? AND expires >= ?').all(now, now - 86_400_000);
    for (const row of expired) {
      const p = JSON.parse(String(row.body)) as PairingRequestRecord;
      if (p.issuedPcToken) { p.consumed = true; this.scrub(p); this.putPairing(p); }
    }
    this.lastCleanup = now;
  }
  private scrub(p: PairingRequestRecord) {
    delete p.wrappedKeyBundle; delete p.encryptedSnapshot; delete p.mobileEcdhPub;
    delete p.mobileSignPub; delete p.mobileProfile; delete p.issuedPcToken;
  }
  async checkRateLimit(key: string, max: number, window: number, now: number) {
    return this.tx(() => {
      // Hash the IP or other rate key so the private DB does not retain raw IPs.
      const id = createHash('sha256').update(key).digest('hex');
      const recent = (this.row<number[]>('limits', id) || []).filter(t => now - t < window);
      const ok = recent.length < max;
      if (ok) recent.push(now);
      this.db.prepare('INSERT INTO limits(id,body,expires) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,expires=excluded.expires')
        .run(id, JSON.stringify(recent), now + window);
      this.cleanup(now);
      return ok;
    });
  }
  async createPairing(p: PairingRequestRecord) { this.tx(() => this.putPairing(p, true)); }
  async getPairing(id: string) { return this.row<PairingRequestRecord>('pairings', id); }
  async markPairingScanned(id: string, challenge: string, uid: string, now: number): Promise<StorageResult<PairingRequestRecord>> {
    return this.tx(() => {
      const p = this.row<PairingRequestRecord>('pairings', id);
      if (!p) return {status:'not_found'};
      if (now >= p.expiresAt) return {status:'expired'};
      if (p.consumed || p.status === 'approved' || p.status === 'rejected') return {status:'consumed'};
      if (!equal(p.challenge, challenge)) return {status:'invalid_challenge'};
      if (p.status === 'scanned' && p.scannedByUid && p.scannedByUid !== uid) return {status:'already_scanned'};
      p.status='scanned'; p.scannedByUid=uid; this.putPairing(p);
      return {status:'success',data:p};
    });
  }
  async approvePairing(i: PairingApprovalInput): Promise<StorageResult<LinkedDeviceRecord>> {
    return this.tx(() => {
      const p = this.row<PairingRequestRecord>('pairings',i.pairingId);
      if (!p) return {status:'not_found'};
      if (i.now >= p.expiresAt) return {status:'expired'};
      if (p.consumed || p.status==='approved' || p.status==='rejected') return {status:'consumed'};
      if (!equal(p.challenge,i.challenge)) return {status:'invalid_challenge'};
      if (p.status!=='scanned' || p.scannedByUid!==i.uid) return {status:'wrong_user'};
      if (p.pcDeviceId!==i.device.deviceId || i.device.ownerId!==i.uid || i.session.uid!==i.uid || i.session.deviceId!==p.pcDeviceId) return {status:'conflict'};
      const old=this.row<LinkedDeviceRecord>('devices',`${i.uid}:${i.device.deviceId}`);
      if (old?.status==='revoked') return {status:'revoked'};
      if (old?.isPrimary || this.row<LinkedSessionRecord>('sessions',i.session.sessionId)) return {status:'conflict'};
      for (const oldSession of this.ownerRows<LinkedSessionRecord>('sessions',i.uid,i.device.deviceId)) {
        oldSession.revoked=true; oldSession.lastActiveAt=i.now; this.putSession(oldSession);
      }
      this.putDevice(i.device); this.putSession(i.session);
      Object.assign(p,{status:'approved',approvedByUid:i.uid,wrappedKeyBundle:i.wrappedKeyBundle,encryptedSnapshot:i.encryptedSnapshot,
        mobileEcdhPub:i.mobileEcdhPub,mobileSignPub:i.mobileSignPub,mobileProfile:i.mobileProfile,issuedPcToken:i.pcSessionToken,
        issuedSessionExpiresAt:i.session.expiresAt,consumed:false,processing:false});
      this.putPairing(p); return {status:'success',data:i.device};
    });
  }
  async rejectPairing(id:string,challenge:string,uid:string,now:number): Promise<StorageResult<null>> {
    return this.tx(()=>{
      const p=this.row<PairingRequestRecord>('pairings',id);
      if(!p)return {status:'not_found'};
      if(now>=p.expiresAt)return {status:'expired'};
      if(p.consumed || p.status==='approved' || p.status==='rejected')return {status:'consumed'};
      if(!equal(p.challenge,challenge))return {status:'invalid_challenge'};
      if(p.status!=='scanned'||p.scannedByUid!==uid)return {status:'wrong_user'};
      p.status='rejected';p.consumed=true;this.scrub(p);this.putPairing(p);return {status:'success',data:null};
    });
  }
  async claimPairing(id:string,bind:string,now:number): Promise<StorageResult<Record<string,unknown>>> {
    return this.tx(()=>{
      const p=this.row<PairingRequestRecord>('pairings',id);
      if(!p)return {status:'not_found'};
      if(!equal(p.browserBindToken,bind))return {status:'invalid_bind'};
      if(now>p.expiresAt&&p.status!=='approved')return {status:'expired'};
      if(p.status!=='approved')return {status:p.status==='rejected'?'consumed':'conflict'};
      if(p.sessionClaimed||p.consumed)return {status:'already_claimed'};
      if(!p.issuedSessionExpiresAt||now>=p.issuedSessionExpiresAt){p.consumed=true;this.scrub(p);this.putPairing(p);return {status:'expired'};}
      const data={wrappedKeyBundle:p.wrappedKeyBundle||'',encryptedSnapshot:p.encryptedSnapshot||'',mobileEcdhPub:p.mobileEcdhPub||'',
        mobileSignPub:p.mobileSignPub||'',mobileProfile:p.mobileProfile||null,pcSessionToken:p.issuedPcToken||'',sessionExpiresAt:p.issuedSessionExpiresAt,
        uid:p.approvedByUid||'',deviceId:p.pcDeviceId};
      p.sessionClaimed=true;p.consumed=true;this.scrub(p);this.putPairing(p);return {status:'success',data};
    });
  }
  async validateAndTouchSession(id:string,expected:{uid:string;deviceId:string;expiresAt:number},now:number){
    return this.tx(()=>{
      const s=this.row<LinkedSessionRecord>('sessions',id),d=this.row<LinkedDeviceRecord>('devices',`${expected.uid}:${expected.deviceId}`);
      if(!s||!d||s.uid!==expected.uid||s.deviceId!==expected.deviceId||s.expiresAt!==expected.expiresAt||s.revoked||d.status!=='active'||now>=s.expiresAt)return null;
      s.lastActiveAt=now;d.lastActiveAt=now;this.putSession(s);this.putDevice(d);return s;
    });
  }
  async getSession(id:string){return this.row<LinkedSessionRecord>('sessions',id);}
  async listUserDevices(uid:string,now:number){
    const live=new Set(this.ownerRows<LinkedSessionRecord>('sessions',uid).filter(s=>!s.revoked&&s.expiresAt>now).map(s=>s.deviceId));
    return this.ownerRows<LinkedDeviceRecord>('devices',uid).map(d=>!d.isPrimary&&d.status==='active'&&!live.has(d.deviceId)?{...d,status:'expired' as const}:d);
  }
  async getDevice(uid:string,id:string){return this.row<LinkedDeviceRecord>('devices',`${uid}:${id}`);}
  async registerPrimaryDevice(device:LinkedDeviceRecord){
    this.tx(()=>{
      const old=this.row<LinkedDeviceRecord>('devices',`${device.ownerId}:${device.deviceId}`);
      if(old&&(!old.isPrimary||old.status!=='active'||old.ownerId!==device.ownerId||old.deviceId!==device.deviceId))throw new Error('PAKSAP_DEVICE_ID_CONFLICT');
      this.putDevice({...device,linkedAt:old?.linkedAt??device.linkedAt});
    });
  }
  async revokeDevice(uid:string,id:string,now:number){
    return this.tx(()=>{
      const d=this.row<LinkedDeviceRecord>('devices',`${uid}:${id}`);let found=Boolean(d);
      if(d){d.status='revoked';this.putDevice(d);}
      for(const s of this.ownerRows<LinkedSessionRecord>('sessions',uid,id)){s.revoked=true;s.lastActiveAt=now;this.putSession(s);found=true;}
      return found;
    });
  }
  async revokeSession(uid:string,id:string,now:number){
    return this.tx(()=>{const s=this.row<LinkedSessionRecord>('sessions',id);if(!s||s.uid!==uid)return false;s.revoked=true;s.lastActiveAt=now;this.putSession(s);return true;});
  }
  async isDeviceRevoked(uid:string,id:string){return this.row<LinkedDeviceRecord>('devices',`${uid}:${id}`)?.status==='revoked';}
  async isActiveDevice(uid:string,id:string){return this.row<LinkedDeviceRecord>('devices',`${uid}:${id}`)?.status==='active';}
}
