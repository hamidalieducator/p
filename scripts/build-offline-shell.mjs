// Include every public build asset, including lazy-loaded chunks, in one
// immutable release. Do not include API responses, downloads or user data.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
const dist=resolve('dist');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const pages=['index.html','offline.html','downloads.html','exit.html','install-app.js','manifest.webmanifest','apple-touch-icon.png','apple-touch-icon-167x167.png','apple-touch-icon-152x152.png','paksap-icon-192.png','paksap-icon-512.png','paksap-maskable-512.png'];
function files(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?files(join(dir,entry.name)):[join(dir,entry.name)]);}
const paths=[...pages,...['assets','src/assets'].flatMap(dir=>files(join(dist,dir)).map(file=>relative(dist,file).split('\\').join('/')))].sort();
const assets=paths.map(path=>['/'+path,hash(readFileSync(join(dist,path)))]);
const worker=readFileSync(join(dist,'sw.js'),'utf8');
const version=hash(worker+JSON.stringify(assets)).slice(0,24);
const marker='/*__PAKSAP_OFFLINE_MANIFEST__*/';
if(!worker.includes(marker))throw Error('Offline worker manifest marker missing');
writeFileSync(join(dist,'sw.js'),worker.replace(marker, 'const RELEASE='+JSON.stringify({version,assets})+';'));
console.log('Offline shell '+version+': '+assets.length+' verified public assets');
