import {createHmac} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import * as webpush from 'web-push';
type Subscription={endpoint:string;keys:{p256dh:string;auth:string}};
const validId=/^[A-Za-z0-9_-]{1,128}$/;
const MAX_CONTACTS=5000;
export function validPushSubscription(value:unknown):value is Subscription {
  try{
    const p=value as Subscription,u=new URL(p.endpoint);
    // Only known browser push providers; never fetch a client-chosen arbitrary
    // URL (including redirects, IP addresses, private hosts or credentials).
    const host=u.hostname;
    if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash||p.endpoint.length>2048||
      !(host==='fcm.googleapis.com'||host==='updates.push.services.mozilla.com'||host==='web.push.apple.com'||host.endsWith('.web.push.apple.com')||host.endsWith('.notify.windows.com')))return false;
    return /^[A-Za-z0-9_-]{87}$/.test(p.keys.p256dh)&&/^[A-Za-z0-9_-]{22}$/.test(p.keys.auth)
      &&Buffer.from(p.keys.p256dh,'base64url')[0]===4;
  }catch{return false;}
}
/** Opt-in browser alarm routing, not a message mailbox. Only active account
 * sessions, salted contact identifiers and browser push capabilities are kept.
 * No caller identity, call SDP, message, file, or content is stored here. */
export class BackgroundCallPush {
  private keys:{publicKey:string;privateKey:string};
  private recent=new Map<string,number>();
  private inFlight=0;
  constructor(private db:DatabaseSync,private now=Date.now,private send=webpush.sendNotification.bind(webpush)){
    db.exec(`CREATE TABLE IF NOT EXISTS push_settings(id INTEGER PRIMARY KEY CHECK(id=1), keys TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS call_push(session_id TEXT PRIMARY KEY, uid TEXT NOT NULL, endpoint TEXT UNIQUE NOT NULL, subscription TEXT NOT NULL, allowed TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS call_push_uid ON call_push(uid);`);
    db.prepare('INSERT OR IGNORE INTO push_settings(id,keys) VALUES(1,?)').run(JSON.stringify(webpush.generateVAPIDKeys()));
    try{db.exec("ALTER TABLE call_push ADD COLUMN muted TEXT NOT NULL DEFAULT '[]'");}catch{/* Schema already includes mute preferences. */}
    this.keys=JSON.parse(String(db.prepare('SELECT keys FROM push_settings WHERE id=1').get()!.keys));
  }
  get publicKey(){return this.keys.publicKey;}
  private hash(uid:string){return createHmac('sha256',this.keys.privateKey).update(uid).digest('base64url');}
  private allowed(contacts:Iterable<string>,blocked:Iterable<string>){
    const denied=new Set(blocked);
    return JSON.stringify([...new Set([...contacts].filter(c=>validId.test(c)&&!denied.has(c)).slice(0,MAX_CONTACTS))].map(c=>this.hash(c)));
  }
  subscribe(uid:string,sessionId:string,subscription:unknown,contacts:Iterable<string>,blocked:Iterable<string>,muted:unknown=[]){
    if(!validPushSubscription(subscription)||!this.db.prepare('SELECT 1 FROM account_sessions WHERE owner=? AND session_id=? AND expires_at>?').get(uid,sessionId,this.now()))return false;
    this.db.prepare('DELETE FROM call_push WHERE endpoint=? OR session_id=?').run(subscription.endpoint,sessionId);
    this.db.prepare('INSERT INTO call_push(session_id,uid,endpoint,subscription,allowed) VALUES(?,?,?,?,?)').run(sessionId,uid,subscription.endpoint,JSON.stringify(subscription),this.allowed(contacts,blocked));this.preferences(uid,sessionId,muted);return true;
  }
  unregister(uid:string,sessionId:string){this.db.prepare('DELETE FROM call_push WHERE uid=? AND session_id=?').run(uid,sessionId);}
  sync(uid:string,contacts:Iterable<string>,blocked:Iterable<string>){this.db.prepare('UPDATE call_push SET allowed=? WHERE uid=?').run(this.allowed(contacts,blocked),uid);}
  preferences(uid:string,sessionId:string,muted:unknown){
    const values=Array.isArray(muted)?muted.filter((id):id is string=>typeof id==='string'&&validId.test(id)).slice(0,MAX_CONTACTS):[];
    this.db.prepare('UPDATE call_push SET muted=? WHERE uid=? AND session_id=?').run(JSON.stringify([...new Set(values)].map(id=>this.hash(id))),uid,sessionId);
  }
  private eligible(caller:string,target:string,kind:'call'|'file'|'message'){
    this.db.prepare('DELETE FROM call_push WHERE NOT EXISTS(SELECT 1 FROM account_sessions s WHERE s.session_id=call_push.session_id AND s.owner=call_push.uid AND s.expires_at>?)').run(this.now());
    const hash=this.hash(caller);
    return this.db.prepare('SELECT session_id,subscription,allowed,muted FROM call_push WHERE uid=? LIMIT 10').all(target)
      .filter(row=>(JSON.parse(String(row.allowed)) as string[]).includes(hash)&&(kind==='call'||!(JSON.parse(String(row.muted)) as string[]).includes(hash)));
  }
  wake(caller:string,target:string,callId:string,kind:'call'|'file'|'message'='call'):boolean{
    const now=this.now();const rateKey=kind+':'+caller+':'+target;
    for(const [key,value] of this.recent)if(now-value>600_000)this.recent.delete(key);
    if(this.recent.size>=10000||this.inFlight>=100||(this.recent.has(rateKey)&&now-this.recent.get(rateKey)!<(kind==='call'?20_000:kind==='message'?30_000:600_000)))return false;
    const rows=this.eligible(caller,target,kind);if(!rows.length)return false;
    this.recent.set(rateKey,now);
    for(const row of rows){
      if(this.inFlight>=100)break;
      this.inFlight++;
      const sub=JSON.parse(String(row.subscription)) as Subscription;
      // Revalidate even if a database was restored from an earlier version.
      if(!validPushSubscription(sub)){this.inFlight--;continue;}
      const payload=kind==='call'?{kind:'paksap-call',callId,expiresAt:now+30_000}:{kind:kind==='file'?'paksap-file':'paksap-message',expiresAt:now+120_000};
      void Promise.resolve().then(()=>this.send(sub,JSON.stringify(payload),{
        TTL:kind==='call'?30:120,urgency:kind==='call'?'high':'normal',timeout:8000,topic:kind==='call'?'paksap-call':kind==='file'?'paksap-file':'paksap-message',
        vapidDetails:{subject:'https://paksap-production.up.railway.app',...this.keys},
      })).catch(error=>{if([404,410].includes(error?.statusCode))this.unregister(target,String(row.session_id));}).finally(()=>this.inFlight--);
    }
    return true;
  }
}
