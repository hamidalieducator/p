/** Durable first-party Reel library. Encrypted media and wrapped manifests,
 * authenticated audience checks on every read; no chat or status content. */
import type {DatabaseSync,SQLInputValue} from 'node:sqlite';
import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes} from 'node:crypto';
import {AccountError} from './ownedAccountStore.ts';
import {MAX_ACTIVE_REELS,REEL_MAX_BYTES,isStatusCategory,validReelDescriptor,type ReelDescriptor,type ReelPrivacy,type ReelListing,type ReelPage,type ReelSearch,type ReelAudience,type ReelViewPolicy} from '../services/reels.ts';
import {encodeEncryptedChunk,verifyEncryptedFileChunk} from '../services/paksapFileTransfer.ts';
import {evaluateMessageSafety} from '../services/messageSafety.ts';
const ID=/^[A-Za-z0-9_-]{20,32}$/,UID=/^pk_[a-f0-9]{32}$/;
const QUOTA=1024*1024*1024, PAGE=24, PENDING_TTL=6*60*60_000;
type Row={id:string;owner:string;owner_tag:string;creator:string;category:string;caption:string;duration:number;size:number;created_at:number;wrapped:string;published:number;search_key:string};
type PrefRow={audience:ReelAudience;view:ReelViewPolicy;contacts:string;blocked:string;selected:string};
const normalize=(v:string)=>v.normalize('NFKC').toLocaleLowerCase().trim();
const defaultPref:PrefRow={audience:'contacts',view:'everyone',contacts:'[]',blocked:'[]',selected:''};
function validId(id:unknown):asserts id is string{if(typeof id!=='string'||!ID.test(id))throw new AccountError(404,'Reel not found.');}
export class OwnedReelStore{
  private key:Buffer;
  constructor(private db:DatabaseSync,private now:()=>number=Date.now){
    const secret=process.env.PAKSAP_REEL_STORAGE_SECRET||process.env.PAKSAP_SESSION_SECRET;
    if(process.env.NODE_ENV==='production'&&!secret)throw Error('Set a stable PAKSAP_SESSION_SECRET before enabling reel storage.');
    this.key=createHash('sha256').update('PAKSAP-reels-storage-v1\0'+(secret||'development-only-local-storage')).digest();
    db.exec(`CREATE TABLE IF NOT EXISTS reel_preferences(
      owner TEXT PRIMARY KEY REFERENCES accounts(uid) ON DELETE CASCADE,
      audience TEXT NOT NULL, view TEXT NOT NULL, contacts TEXT NOT NULL, blocked TEXT NOT NULL, selected TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_reels(
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(uid) ON DELETE CASCADE, owner_tag TEXT NOT NULL,
      creator TEXT NOT NULL, category TEXT NOT NULL, caption TEXT NOT NULL, duration REAL NOT NULL, size INTEGER NOT NULL,
      created_at INTEGER NOT NULL, wrapped TEXT NOT NULL, published INTEGER NOT NULL DEFAULT 0, search_key TEXT NOT NULL, media BLOB
    );
    CREATE INDEX IF NOT EXISTS account_reels_owner ON account_reels(owner,created_at);
    CREATE INDEX IF NOT EXISTS account_reels_feed ON account_reels(published,created_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS account_reels_category ON account_reels(published,category,created_at DESC,id DESC);`);
  }
  private tag(uid:string){return createHmac('sha256',this.key).update('reel-acl\0'+uid).digest('hex');}
  private wrap(owner:string,id:string,descriptor:ReelDescriptor){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,iv);cipher.setAAD(Buffer.from(owner+':'+id));const encrypted=Buffer.concat([cipher.update(JSON.stringify(descriptor),'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64url');}
  private unwrap(row:Row):ReelDescriptor{const bytes=Buffer.from(row.wrapped,'base64url'),decipher=createDecipheriv('aes-256-gcm',this.key,bytes.subarray(0,12));decipher.setAAD(Buffer.from(row.owner+':'+row.id));decipher.setAuthTag(bytes.subarray(12,28));const r=JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8'));if(!validReelDescriptor(r,row.owner))throw new AccountError(503,'Reel manifest unavailable.');return r;}
  private pref(owner:string):PrefRow{return this.db.prepare('SELECT audience,view,contacts,blocked,selected FROM reel_preferences WHERE owner=?').get(owner) as PrefRow|undefined||defaultPref;}
  private ensurePref(owner:string){this.db.prepare('INSERT OR IGNORE INTO reel_preferences(owner,audience,view,contacts,blocked,selected) VALUES(?,?,?,?,?,?)').run(owner,defaultPref.audience,defaultPref.view,defaultPref.contacts,defaultPref.blocked,defaultPref.selected);}
  hasPrivacy(owner:string):boolean{return !!this.db.prepare('SELECT 1 FROM reel_preferences WHERE owner=?').get(owner);}
  privacy(owner:string):ReelPrivacy{const p=this.pref(owner);return {audience:p.audience,view:p.view};}
  savePrivacy(owner:string,input:unknown):ReelPrivacy{
    const v=input as {audience?:unknown;view?:unknown;contacts?:unknown;blocked?:unknown;selectedUid?:unknown};
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(key=>!['audience','view','contacts','blocked'].includes(key)))throw new AccountError(400,'Invalid Reel privacy settings.');
    const prev=this.pref(owner),audience=v.audience===undefined?prev.audience:v.audience,view=v.view===undefined?prev.view:v.view;
    if(!['everyone','contacts','nobody'].includes(String(audience))||!['everyone','contacts','nobody'].includes(String(view)))throw new AccountError(400,'Invalid Reel audience.');
    const tags=(value:unknown,old:string)=>{if(value===undefined)return old;if(!Array.isArray(value)||value.length>4000||value.some(uid=>typeof uid!=='string'||!UID.test(uid)))throw new AccountError(400,'Invalid Reel contact selection.');return JSON.stringify([...new Set(value.filter(id=>id!==owner).map(uid=>this.tag(uid)))]);};
    const contacts=tags(v.contacts,prev.contacts),blocked=tags(v.blocked,prev.blocked);
    this.db.prepare(`INSERT INTO reel_preferences(owner,audience,view,contacts,blocked,selected) VALUES(?,?,?,?,?,'')
      ON CONFLICT(owner) DO UPDATE SET audience=excluded.audience, view=excluded.view, contacts=excluded.contacts, blocked=excluded.blocked, selected=''`).run(owner,String(audience),String(view),contacts,blocked);
    return this.privacy(owner);
  }
  private allowed(viewer:string,row:Row){
    if(row.owner===viewer)return true;
    if(!row.published)return false;const owner=this.pref(row.owner),own=this.pref(viewer),viewerTag=this.tag(viewer);
    if(own.view==='nobody'||owner.audience==='nobody'||JSON.parse(owner.blocked).includes(viewerTag)||JSON.parse(own.blocked).includes(row.owner_tag))return false;
    if(own.view==='contacts'&&!JSON.parse(own.contacts).includes(row.owner_tag))return false;
    return owner.audience==='everyone'||owner.audience==='contacts'&&JSON.parse(owner.contacts).includes(viewerTag);
  }
  private row(id:string):Row|undefined{return this.db.prepare('SELECT id,owner,owner_tag,creator,category,caption,duration,size,created_at,wrapped,published,search_key FROM account_reels WHERE id=?').get(id) as Row|undefined;}
  private listing(row:Row):ReelListing{return {id:row.id,uid:row.owner,displayName:row.creator,category:row.category as ReelListing['category'],caption:row.caption,duration:row.duration,bytes:row.size,createdAt:row.created_at,poster:this.unwrap(row).poster};}
  own(owner:string):ReelListing[]{return (this.db.prepare('SELECT id,owner,owner_tag,creator,category,caption,duration,size,created_at,wrapped,published,search_key FROM account_reels WHERE owner=? AND published=1 ORDER BY created_at DESC,id DESC').all(owner) as Row[]).map(r=>this.listing(r));}
  begin(owner:string,descriptor:unknown){
    if(!validReelDescriptor(descriptor,owner)||descriptor.caption&&evaluateMessageSafety(descriptor.caption)!=='allow')throw new AccountError(400,'Choose a valid video and caption (maximum one minute and 20 MB).');
    const r=descriptor,id=r.attachment.fileId;validId(id);
    const profile=this.db.prepare('SELECT profile FROM account_profiles WHERE uid=?').get(owner);if(!profile)throw new AccountError(409,'Set up your PAKSAP profile first.');
    const creator=String(JSON.parse(String(profile.profile)).displayName||'Paksap user').slice(0,64);
    const now=this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('DELETE FROM account_reels WHERE published=0 AND created_at<?').run(now-PENDING_TTL);
      const existing=this.row(id);
      if(existing){
        if(existing.owner!==owner||JSON.stringify(this.unwrap(existing))!==JSON.stringify(r))throw new AccountError(409,'This Reel ID is already in use.');
        this.db.exec('COMMIT');return {id,published:existing.published===1};
      }
      const usage=this.db.prepare('SELECT count(*) AS n,coalesce(sum(size),0) AS bytes FROM account_reels WHERE owner=?').get(owner)!;
      if(Number(usage.n)>=MAX_ACTIVE_REELS||Number(usage.bytes)+r.attachment.size>QUOTA)throw new AccountError(413,'Reel library limit reached (100 reels or 1 GiB). Remove unwanted reels first.');
      this.ensurePref(owner);
      this.db.prepare('INSERT INTO account_reels(id,owner,owner_tag,creator,category,caption,duration,size,created_at,wrapped,search_key) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(id,owner,this.tag(owner),creator,r.category,r.caption,r.duration,r.attachment.size,now,this.wrap(owner,id,r),normalize([creator,r.caption,r.category].join(' ')));
      this.db.exec('COMMIT');return {id,published:false};
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  async publish(owner:string,id:string,bytes:Buffer){
    validId(id);const row=this.row(id);if(!row||row.owner!==owner)throw new AccountError(404,'Reel not found.');
    if(row.published)return this.listing(row);
    const m=this.unwrap(row).attachment;
    if(bytes.length!==m.size+16*m.chunkCount||bytes.length>REEL_MAX_BYTES+16*256)throw new AccountError(400,'Incomplete or invalid encrypted video.');
    for(let index=0,offset=0;index<m.chunkCount;index++){const length=Math.min(m.chunkSize,m.size-index*m.chunkSize)+16;
      try{await verifyEncryptedFileChunk(m,index,encodeEncryptedChunk(bytes.subarray(offset,offset+length)));}catch{throw new AccountError(400,'Encrypted video could not be authenticated.');}offset+=length;}
    const updated=this.db.prepare('UPDATE account_reels SET media=?, published=1 WHERE id=? AND owner=? AND published=0').run(bytes,id,owner);
    if(!updated.changes){const current=this.row(id);if(!current?.published||current.owner!==owner)throw new AccountError(409,'Reel upload was cancelled.');return this.listing(current);}
    return this.listing({...row,published:1});
  }
  remove(owner:string,id:string){validId(id);if(!this.db.prepare('DELETE FROM account_reels WHERE id=? AND owner=?').run(id,owner).changes)throw new AccountError(404,'Reel not found.');}
  get(viewer:string,id:string){validId(id);const row=this.row(id);if(!row||!row.published||!this.allowed(viewer,row))throw new AccountError(404,'Reel unavailable.');return {listing:this.listing(row),descriptor:this.unwrap(row)};}
  media(viewer:string,id:string){this.get(viewer,id);const row=this.db.prepare('SELECT media FROM account_reels WHERE id=? AND published=1').get(id);if(!row?.media)throw new AccountError(404,'Reel unavailable.');return Buffer.from(row.media as Uint8Array);}
  search(viewer:string,request:ReelSearch):ReelPage{
    const p=this.pref(viewer);if(p.view==='nobody')return {items:[],next:null};
    const q=typeof request.query==='string'?normalize(request.query).slice(0,100):'',category=isStatusCategory(request.category)?request.category:'',cursor=request.cursor;
    if(cursor&&(typeof cursor!=='object'||!Number.isSafeInteger(cursor.at)||cursor.at<0||!ID.test(String(cursor.id))))throw new AccountError(400,'Invalid Reel page.');
    const tag=this.tag(viewer),rules=["r.published=1","r.owner<>?","(a.audience='everyone' OR (a.audience='contacts' AND EXISTS (SELECT 1 FROM json_each(a.contacts) WHERE value=?)))","NOT EXISTS (SELECT 1 FROM json_each(a.blocked) WHERE value=?)","NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value=r.owner_tag)"];
    const args:SQLInputValue[]=[viewer,tag,tag,p.blocked];
    if(p.view==='contacts'){rules.push('EXISTS (SELECT 1 FROM json_each(?) WHERE value=r.owner_tag)');args.push(p.contacts);}
    if(category){rules.push('r.category=?');args.push(category);}
    for(const term of q.split(/\s+/).filter(Boolean).slice(0,12)){rules.push('instr(r.search_key,?)>0');args.push(term);}
    if(cursor){rules.push('(r.created_at<? OR (r.created_at=? AND r.id<?))');args.push(cursor.at,cursor.at,cursor.id);}
    const rows=this.db.prepare(`SELECT r.id,r.owner,r.owner_tag,r.creator,r.category,r.caption,r.duration,r.size,r.created_at,r.wrapped,r.published,r.search_key FROM account_reels r JOIN reel_preferences a ON a.owner=r.owner WHERE ${rules.join(' AND ')} ORDER BY r.created_at DESC,r.id DESC LIMIT ?`).all(...args,PAGE+1) as Row[];
    const page=rows.slice(0,PAGE),last=page[page.length-1];return {items:page.map(row=>this.listing(row)),next:rows.length>PAGE&&last?{at:last.created_at,id:last.id}:null};
  }
}
