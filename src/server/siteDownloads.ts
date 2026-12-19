import type {Express,Request} from 'express';
import {createHash,createPublicKey,verify,randomUUID} from 'node:crypto';
import {createReadStream,createWriteStream,existsSync} from 'node:fs';
import {mkdir,rename,rm,stat,readFile,writeFile} from 'node:fs/promises';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';

const names=['paksap-android.apk','paksap-android-preview.apk','paksap-windows.zip'] as const;
const validName=(s:string)=>names.includes(s as typeof names[number]);
const maxBytes=160*1024*1024;
const audience='paksap-production-download-publisher';
const issuer='https://token.actions.githubusercontent.com';
const repo='hamidalieducator/p';
const seeds=[{"name":"paksap-android-preview.apk","digest":"sha256:00d371f08c40f5b16030fd7a0b191054c7a89ce9b611c908e3ac62546471d2b1","size":3716358,"url":"https://github.com/hamidalieducator/p/releases/download/downloads/paksap-android-preview-74a7e0ba938e.apk"},{"name":"paksap-android.apk","digest":"sha256:f177c82ee0a91cdb83896610279ab90c51662d9d90454f02a4d3ac122d727780","size":4296355,"url":"https://github.com/hamidalieducator/p/releases/download/downloads/paksap-android.apk"},{"name":"paksap-windows.zip","digest":"sha256:d25872b971104a3395c4aa7283f885e7da0699f78c56a8c3e2248e465b7b45ca","size":68350500,"url":"https://github.com/hamidalieducator/p/releases/download/downloads/paksap-windows.zip"}];

type Key={kid:string;kty:string;n:string;e:string;alg?:string};
let keys:Key[]=[];let keyExpiry=0;
export async function authorizePublisher(token:string,now=Date.now(),request=fetch){
  try{
    if(token.length>16000)return false;
    const parts=token.split('.');if(parts.length!==3||parts.some(p=>! /^[A-Za-z0-9_-]+$/.test(p)))return false;
    const h=JSON.parse(Buffer.from(parts[0],'base64url').toString()),p=JSON.parse(Buffer.from(parts[1],'base64url').toString());
    if(h.alg!=='RS256'||typeof h.kid!=='string'||p.iss!==issuer||p.aud!==audience||p.repository!==repo||String(p.repository_id)!=='1499777370'||p.ref!=='refs/heads/free'||p.workflow_ref!==repo+'/.github/workflows/ci.yml@refs/heads/free'||!['push','workflow_dispatch'].includes(p.event_name)||!Number.isFinite(p.exp)||!Number.isFinite(p.nbf)||p.exp*1000<=now||p.nbf*1000>now+30000)return false;
    if(now>=keyExpiry||!keys.some(k=>k.kid===h.kid)){
      const reply=await request(issuer+'/.well-known/jwks',{signal:AbortSignal.timeout(5000)});
      if(!reply.ok)return false;
      const data=await reply.json();keys=Array.isArray(data.keys)?data.keys:[];keyExpiry=now+3600000;
    }
    const jwk=keys.find(k=>k.kid===h.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256'));if(!jwk)return false;
    return verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),createPublicKey({key:{kty:'RSA',n:jwk.n,e:jwk.e},format:'jwk'}),Buffer.from(parts[2],'base64url'));
  }catch{return false;}
}
async function storeVerified(dir:string,name:string,source:Readable,expected:string,length:number,replace:boolean){
  if(!validName(name)||! /^[a-f0-9]{64}$/.test(expected)||!Number.isSafeInteger(length)||length<=0||length>maxBytes)throw Error('Invalid package properties.');
  await mkdir(dir,{recursive:true,mode:0o700});
  const file=path.join(dir,name),temp=path.join(dir,'.'+randomUUID()+'.part');
  let size=0;const hash=createHash('sha256');
  try{
    await pipeline(source,new Transform({transform(chunk,_enc,callback){size+=chunk.length;if(size>length||size>maxBytes)return callback(Error('Package too large.'));hash.update(chunk);callback(null,chunk);}}),createWriteStream(temp,{flags:'wx',mode:0o600}));
    if(size!==length||hash.digest('hex')!==expected)throw Error('Package verification failed.');
    if(!replace&&existsSync(file))return;
    await rename(temp,file);
    await writeFile(file+'.sha256',expected+'  '+name+'\n',{mode:0o600});
  }finally{await rm(temp,{force:true}).catch(()=>{});}
}

export function installSiteDownloads(app:Express,volume=process.env.RAILWAY_VOLUME_MOUNT_PATH){
  if(!volume)return;
  const dir=path.resolve(volume,'website-downloads');
  const inFlight=new Set<string>();
  // One-time migration from the existing verified public releases. Once on disk,
  // the website no longer relies on access to the source repository.
  async function migrate(){
    for(const seed of seeds){
      if(existsSync(path.join(dir,seed.name))||inFlight.has(seed.name))continue;
      inFlight.add(seed.name);
      try{
        const response=await fetch(seed.url,{signal:AbortSignal.timeout(120000)});
        if(!response.ok||!response.body)throw Error('Package not reachable');
        await storeVerified(dir,seed.name,Readable.fromWeb(response.body as any),seed.digest.slice(7),seed.size,false);
        console.info('Verified website download stored:',seed.name);
      }catch{console.warn('Website download migration pending:',seed.name);}
      finally{inFlight.delete(seed.name);}
    }
  }
  void migrate();
  const timer=setInterval(()=>void migrate(),60000);timer.unref();
  app.get('/downloads/files/:file',async(req,res)=>{
    const file=req.params.file;
    if(file==='SHA256SUMS.txt'){
      const lines=await Promise.all(names.map(async n=>readFile(path.join(dir,n+'.sha256'),'utf8').catch(()=>'')));
      res.type('text/plain').attachment(file).send(lines.join(''));return;
    }
    if(!validName(file)){res.sendStatus(404);return;}
    const full=path.join(dir,file);
    try{const info=await stat(full);if(!info.isFile())throw Error();}catch{res.status(503).type('text/plain').send('This installation package is being prepared. Please try again shortly, or install the web app.');return;}
    res.setHeader('Cache-Control','public, max-age=60');
    res.download(full,file,error=>{if(error&&!res.headersSent)res.sendStatus(404);});
  });
  app.get('/api/downloads/availability',async(_req,res)=>{
    const available=await Promise.all(names.map(async n=>{try{const info=await stat(path.join(dir,n));return [n,info.isFile()&&info.size>0] as const;}catch{return [n,false] as const;}}));
    res.json(Object.fromEntries(available));
  });
  app.put('/api/downloads/publish/:file',async(req:Request,res)=>{
    const file=req.params.file,token=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]||'';
    if(!validName(file)){res.sendStatus(404);return;}
    if(!await authorizePublisher(token)){res.sendStatus(403);return;}
    if(inFlight.has(file)){res.sendStatus(409);return;}
    const sha=req.header('x-package-sha256')||'',length=Number(req.header('content-length'));
    inFlight.add(file);
    try{await storeVerified(dir,file,req,sha,length,true);res.status(200).json({stored:file,sha256:sha});}
    catch{if(!res.headersSent)res.status(400).json({error:'Package validation failed.'});}
    finally{inFlight.delete(file);}
  });
}
