// Copy ONLY a verified high-water mark from an old allocator. Run with all
// registration services stopped. Never overwrite or reset an existing counter.
import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdirSync,openSync,closeSync,chmodSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
const [legacy,target]=process.argv.slice(2);
if(!legacy||!target)throw Error('Usage: npm run migrate:counter -- <legacy-account-db> <new-counter-db>');
const from=resolve(legacy),to=resolve(target);
if(from===to||!existsSync(from)||existsSync(to))throw Error('Use an existing legacy database and a brand-new counter path.');
const old=new DatabaseSync(from,{readOnly:true});let last;
try{last=String(old.prepare('SELECT last_number FROM account_number_allocator WHERE id=1').get()?.last_number);}
finally{old.close();}
if(!/^(0|[1-9][0-9]{0,38})$/.test(last)||BigInt(last)>=(1n<<128n))throw Error('Legacy high-water mark is invalid; do not create or reset a counter.');
mkdirSync(dirname(to),{recursive:true,mode:0o700});const fd=openSync(to,'wx',0o600);closeSync(fd);
const db=new DatabaseSync(to);
try{db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE; CREATE TABLE id_counter(singleton INTEGER PRIMARY KEY CHECK(singleton=1), first TEXT NOT NULL,last TEXT NOT NULL);");db.prepare('INSERT INTO id_counter VALUES(1,?,?)').run(last==='0'?'0':'1',last);db.exec('COMMIT');}
catch(e){db.exec('ROLLBACK');throw e;}finally{db.close();}
chmodSync(to,0o600);
console.log('Counter initialized to the verified old high-water mark '+last+'. No accounts, profiles, sessions or credentials were copied. Next ID: '+(BigInt(last)+1n));
