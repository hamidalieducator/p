// Direct encrypted archive transfer over an ordered WebRTC data channel.
// WebSocket only brokers SDP/ICE. The archive remains protected by its backup passphrase.
import {MAX_BACKUP_BYTES} from './deviceBackup';
export function newTransferCode(){return Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');}
export function transferCode(value:string){return value.trim().replace(/[\s-]/g,'').toLowerCase();}
export function transferBackup({code,file,signal,progress}:{code:string;file?:File;signal:AbortSignal;progress:(s:string)=>void}):Promise<File|undefined>{
  code=transferCode(code);
  if(!/^[a-f0-9]{32}$/.test(code))return Promise.reject(Error('Enter the full transfer code shown on the receiving device.'));
  if(file&&(!file.size||file.size>MAX_BACKUP_BYTES))return Promise.reject(Error('Invalid backup size.'));
  return new Promise((resolve,reject)=>{
    const role=file?'sender':'receiver',pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]}),ws=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/ws');
    let channel:RTCDataChannel|undefined,finished=false,remoteReady=false,bytes=0,expected=0,name='paksap-transfer.paksap',chunks:ArrayBuffer[]=[],ice:RTCIceCandidateInit[]=[];
    let timer:ReturnType<typeof setTimeout>;
    const cleanup=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);ws.close();pc.close();chunks=[];};
    const finish=(error?:Error,result?:File)=>{if(finished)return;finished=true;cleanup();if(error)reject(error);else resolve(result);};
    const reset=()=>{clearTimeout(timer);timer=setTimeout(()=>finish(Error('Transfer timed out. Check that the other device is online and connected, or restore a backup file.')),120000);};
    const abort=()=>finish(Error('Transfer cancelled.'));
    const send=(payload:unknown)=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(payload));};
    const wire=(dc:RTCDataChannel)=>{
      channel=dc;dc.binaryType='arraybuffer';dc.bufferedAmountLowThreshold=128*1024;
      dc.onopen=()=>{reset();progress('Direct device connection established.');if(!file)return;void (async()=>{
        dc.send(JSON.stringify({kind:'start',size:file.size,name:file.name}));
        for(let at=0;at<file.size;at+=32768){
          while(dc.bufferedAmount>256*1024){if(finished||dc.readyState!=='open')throw Error('Device disconnected.');await new Promise(r=>setTimeout(r,25));}
          if(finished||dc.readyState!=='open')throw Error('Device disconnected.');
          dc.send(await file.slice(at,at+32768).arrayBuffer());reset();progress('Sending encrypted backup… '+Math.min(100,Math.round((at+32768)/file.size*100))+'%');
        }
        dc.send(JSON.stringify({kind:'end'}));progress('Waiting for receiving device…');
      })().catch(e=>finish(e instanceof Error?e:Error('Transfer failed.')));};
      dc.onmessage=e=>{try{
        reset();
        if(typeof e.data==='string'){
          const m=JSON.parse(e.data);
          if(file){if(m.kind==='received')finish();return;}
          if(m.kind==='start'&&!expected&&Number.isSafeInteger(m.size)&&m.size>0&&m.size<=MAX_BACKUP_BYTES){expected=m.size;name=typeof m.name==='string'&&/^[\w.-]{1,128}\.paksap$/.test(m.name)?m.name:name;return;}
          if(m.kind==='end'&&expected&&bytes===expected){const result=new File(chunks,name,{type:'application/octet-stream'});dc.send(JSON.stringify({kind:'received'}));progress('Encrypted backup received. Enter its recovery passphrase.');setTimeout(()=>finish(undefined,result),350);return;}
          throw Error('Unexpected transfer data.');
        }
        if(file||!expected||!(e.data instanceof ArrayBuffer)||e.data.byteLength>32768||bytes+e.data.byteLength>expected)throw Error('Invalid backup chunk.');
        bytes+=e.data.byteLength;chunks.push(e.data);progress('Receiving encrypted backup… '+Math.round(bytes/expected*100)+'%');
      }catch(e){finish(e instanceof Error?e:Error('Invalid transfer.'));}};
      dc.onclose=()=>{if(!finished&&!(role==='receiver'&&expected&&bytes===expected))finish(Error('Other device disconnected. Try again or use a backup file.'));};
      dc.onerror=()=>finish(Error('Direct transfer failed. Try another network or restore a backup file.'));
    };
    if(file)wire(pc.createDataChannel('paksap-device-backup',{ordered:true}));
    else pc.ondatachannel=e=>{if(channel||e.channel.label!=='paksap-device-backup'){e.channel.close();return;}wire(e.channel);};
    pc.onicecandidate=e=>{if(e.candidate)send({type:'transfer:ice',candidate:e.candidate.toJSON()});};
    pc.onconnectionstatechange=()=>{if(pc.connectionState==='failed')finish(Error('A direct connection could not be made. Try the same Wi-Fi network or use a backup file.'));};
    ws.onopen=()=>{progress(file?'Connecting to receiving device…':'Waiting for your other device. Keep this screen open.');send({type:'transfer:join',code,role});};
    let queue=Promise.resolve();
    ws.onmessage=e=>{queue=queue.then(async()=>{
      const m=JSON.parse(String(e.data));
      if(m.type==='transfer:error')throw Error(String(m.message||'Transfer unavailable.'));
      if(m.type==='transfer:closed'){if(!(role==='receiver'&&bytes===expected&&expected))throw Error('Other device disconnected. Make sure it is online.');return;}
      if(m.type==='transfer:ready'&&file){await pc.setLocalDescription(await pc.createOffer());send({type:'transfer:sdp',sdp:pc.localDescription?.toJSON()});}
      if(m.type==='transfer:sdp'){await pc.setRemoteDescription(m.sdp);remoteReady=true;for(const c of ice)await pc.addIceCandidate(c);ice=[];if(!file){await pc.setLocalDescription(await pc.createAnswer());send({type:'transfer:sdp',sdp:pc.localDescription?.toJSON()});}}
      if(m.type==='transfer:ice'){if(remoteReady)await pc.addIceCandidate(m.candidate);else if(ice.length<100)ice.push(m.candidate);}
    }).catch(e=>finish(e instanceof Error?e:Error('Connection failed.')));};
    ws.onerror=()=>finish(Error('Connection service unavailable. Check your internet connection.'));
    ws.onclose=()=>{if(!finished&&channel?.readyState!=='open'&&!(role==='receiver'&&bytes===expected&&expected))finish(Error('Connection closed. Make sure the other device is online.'));};
    signal.addEventListener('abort',abort,{once:true});reset();if(signal.aborted)abort();
  });
}
