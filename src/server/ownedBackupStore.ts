/** Optional first-party recovery snapshots. The server sees only the sealed
 * backup envelope and cannot decrypt it without the owner's recovery phrase. */
import type {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {AccountError} from './ownedAccountStore.ts';
export const MAX_CLOUD_BACKUP_BYTES=64*1024*1024;
const MAX_SNAPSHOTS=5, MAGIC=Buffer.from('PAKSAP-BACKUP-V1\n');
export type CloudBackupInfo={id:string;createdAt:number;bytes:number};
export class OwnedBackupStore{
  constructor(private db:DatabaseSync,private now:()=>number=Date.now){
    db.exec(`CREATE TABLE IF NOT EXISTS account_recovery_backups(
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(uid) ON DELETE CASCADE,
      created_at INTEGER NOT NULL, bytes INTEGER NOT NULL, sealed BLOB NOT NULL
    ); CREATE INDEX IF NOT EXISTS account_recovery_backups_owner ON account_recovery_backups(owner,created_at DESC);`);
  }
  list(owner:string):CloudBackupInfo[]{return this.db.prepare('SELECT id,created_at,bytes FROM account_recovery_backups WHERE owner=? ORDER BY created_at DESC,id DESC').all(owner).map(row=>({id:String(row.id),createdAt:Number(row.created_at),bytes:Number(row.bytes)}));}
  add(owner:string,sealed:Buffer):CloudBackupInfo{
    if(!Buffer.isBuffer(sealed)||sealed.length<MAGIC.length+44||sealed.length>MAX_CLOUD_BACKUP_BYTES||!sealed.subarray(0,MAGIC.length).equals(MAGIC))throw new AccountError(400,'Choose a valid encrypted PAKSAP backup (up to 64 MiB).');
    this.db.exec('BEGIN IMMEDIATE');try{
      if(this.list(owner).length>=MAX_SNAPSHOTS)throw new AccountError(413,'Five encrypted backups already exist. Delete an unwanted backup first; no backup was overwritten.');
      const item={id:randomUUID(),createdAt:this.now(),bytes:sealed.length};this.db.prepare('INSERT INTO account_recovery_backups(id,owner,created_at,bytes,sealed) VALUES(?,?,?,?,?)').run(item.id,owner,item.createdAt,item.bytes,sealed);this.db.exec('COMMIT');return item;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  get(owner:string,id:string):Buffer{
    const row=this.db.prepare('SELECT sealed FROM account_recovery_backups WHERE owner=? AND id=?').get(owner,id);if(!row)throw new AccountError(404,'Encrypted backup not found.');return Buffer.from(row.sealed as Uint8Array);
  }
  remove(owner:string,id:string){if(!this.db.prepare('DELETE FROM account_recovery_backups WHERE owner=? AND id=?').run(owner,id).changes)throw new AccountError(404,'Encrypted backup not found.');}
}
