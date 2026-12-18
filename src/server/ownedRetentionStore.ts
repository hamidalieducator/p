import type { DatabaseSync } from 'node:sqlite';
import { AccountError } from './ownedAccountStore.ts';
import { OWNED_UID } from './ownedProfileStore.ts';
import { validRetentionSeconds } from '../services/messageRetention.ts';

const idPattern=/^[a-zA-Z0-9_-]{1,128}$/;
const signaturePattern=/^[A-Za-z0-9_-]{86}$/;
export type BurnNotice={messageId:string;signature:string;senderUid:string;recipientUid:string};

/** Only retention settings and irreversible deletion markers; no chat content,
 * ciphertext, media, or keys. All methods are called with an authenticated UID. */
export class OwnedRetentionStore {
  constructor(private db:DatabaseSync,private now=Date.now){
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_retention(
      a TEXT NOT NULL,b TEXT NOT NULL,seconds INTEGER NOT NULL,changed_at INTEGER NOT NULL,
      PRIMARY KEY(a,b));
      CREATE TABLE IF NOT EXISTS conversation_burns(
        sender TEXT NOT NULL,recipient TEXT NOT NULL,message_id TEXT NOT NULL,
        signature TEXT NOT NULL,PRIMARY KEY(sender,recipient,message_id,signature));`);
  }
  private peer(uid:string,peer:unknown):string{
    if(typeof peer!=='string'||!OWNED_UID.test(peer)||peer===uid||!this.db.prepare('SELECT 1 FROM accounts WHERE uid=?').get(peer))
      throw new AccountError(400,'Select another PAKSAP account.');
    return peer;
  }
  policy(uid:string,other:unknown){
    const [a,b]=[uid,this.peer(uid,other)].sort();
    const row=this.db.prepare('SELECT seconds FROM conversation_retention WHERE a=? AND b=?').get(a,b);
    return row?Number(row.seconds):null;
  }
  setPolicy(uid:string,other:unknown,seconds:unknown){
    const [a,b]=[uid,this.peer(uid,other)].sort();
    if(!validRetentionSeconds(seconds))throw new AccountError(400,'Invalid message retention option.');
    this.db.prepare('INSERT INTO conversation_retention(a,b,seconds,changed_at) VALUES(?,?,?,?) ON CONFLICT(a,b) DO UPDATE SET seconds=excluded.seconds,changed_at=excluded.changed_at').run(a,b,seconds,this.now());
    return seconds;
  }
  burn(recipient:string,other:unknown,messageId:unknown,signature:unknown){
    const sender=this.peer(recipient,other);
    if(typeof messageId!=='string'||!idPattern.test(messageId)||typeof signature!=='string'||!signaturePattern.test(signature))
      throw new AccountError(400,'Invalid deletion marker.');
    this.db.prepare('INSERT OR IGNORE INTO conversation_burns(sender,recipient,message_id,signature) VALUES(?,?,?,?)').run(sender,recipient,messageId,signature);
  }
  check(uid:string,other:unknown,ids:unknown):BurnNotice[]{
    const peer=this.peer(uid,other);
    if(!Array.isArray(ids)||ids.length>100||ids.some(id=>typeof id!=='string'||!idPattern.test(id)))throw new AccountError(400,'Invalid message identifiers.');
    if(!ids.length)return [];
    const placeholders=ids.map(()=>'?').join(',');
    const rows=this.db.prepare(`SELECT sender,recipient,message_id,signature FROM conversation_burns WHERE ((sender=? AND recipient=?) OR (sender=? AND recipient=?)) AND message_id IN (${placeholders})`)
      .all(uid,peer,peer,uid,...ids);
    return rows.map(row=>({senderUid:String(row.sender),recipientUid:String(row.recipient),messageId:String(row.message_id),signature:String(row.signature)}));
  }
}
