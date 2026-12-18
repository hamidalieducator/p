/** Stream explicitly requested plaintext directly into the browser's download
 * manager. The one-time URL is intercepted locally; no file bytes reach a server. */
import {fileDownloadStream,isValidFileManifest,type PaksapFileManifest} from './paksapFileTransfer';

export async function prepareLocalFileDownload(manifest:PaksapFileManifest,onProgress?:(percent:number)=>void):Promise<string>{
  if(!isValidFileManifest(manifest))throw new Error('Invalid attachment manifest.');
  const worker=navigator.serviceWorker?.controller;
  if(!worker)throw new Error('Large files need streaming downloads. Open PAKSAP in Chrome or Edge, refresh, and save the attachment.');
  const token=crypto.randomUUID().replace(/-/g,'');
  const stream=fileDownloadStream(manifest,onProgress);
  const channel=new MessageChannel();
  try{
    await new Promise<void>((resolve,reject)=>{
      const timer=window.setTimeout(()=>{channel.port1.close();reject(new Error('Streaming download is unavailable. Refresh the browser and try again.'));},5000);
      channel.port1.onmessage=e=>{
        window.clearTimeout(timer);channel.port1.close();
        if(e.data?.ok===true)resolve();else reject(new Error('The browser could not start a local streaming download.'));
      };
      try{worker.postMessage({type:'paksap:local-download',token,name:manifest.name,size:manifest.size,stream},[stream,channel.port2]);}
      catch{window.clearTimeout(timer);channel.port1.close();reject(new Error('This browser does not support streaming downloads. Open PAKSAP in an updated Chrome or Edge.'));}
    });
  }catch(error){if(!stream.locked)await stream.cancel().catch(()=>{});throw error;}
  return '/__paksap_download/'+token;
}
