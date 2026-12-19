import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
const env='.env';
const existing=existsSync(env)?readFileSync(env,'utf8'):'NODE_ENV=development\nPORT=3000\n';
if(/^[ \t]*PAKSAP_ID_ISSUER_SECRET[ \t]*=[ \t]*[^\s#]+/m.test(existing)){
 console.log('Existing issuer secret preserved. No counter or account data changed.');
}else{
 const next=existing.replace(/^[ \t]*PAKSAP_ID_ISSUER_SECRET[ \t]*=[ \t]*$/m,'').trimEnd()+'\nPAKSAP_ID_ISSUER_SECRET='+randomBytes(48).toString('hex')+'\n';
 writeFileSync(env,next,{mode:0o600});
 console.log('Created a stable local issuer secret in .env. Keep it private and never regenerate it for existing IDs.');
}
