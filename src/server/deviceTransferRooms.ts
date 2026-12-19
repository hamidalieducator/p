// A short-lived rendezvous. Only SDP and ICE are forwarded; never backup bytes.
import type {WebSocket} from 'ws';
type Role='sender'|'receiver';
type Room={expires:number;sender?:WebSocket;receiver?:WebSocket};
export class DeviceTransferRooms{
  private rooms=new Map<string,Room>();
  private sockets=new Map<WebSocket,{code:string;role:Role}>();
  constructor(private send:(ws:WebSocket,payload:unknown)=>void,private now=()=>Date.now()){}
  leave(ws:WebSocket){
    const info=this.sockets.get(ws);if(!info)return;this.sockets.delete(ws);
    const room=this.rooms.get(info.code);if(!room)return;
    this.rooms.delete(info.code);
    for(const peer of [room.sender,room.receiver])if(peer&&peer!==ws){this.sockets.delete(peer);this.send(peer,{type:'transfer:closed'});}
  }
  handle(ws:WebSocket,msg:Record<string,unknown>):boolean{
    const type=msg.type;if(typeof type!=='string'||!type.startsWith('transfer:'))return false;
    for(const room of this.rooms.values())if(room.expires<=this.now()){if(room.receiver)this.leave(room.receiver);else if(room.sender)this.leave(room.sender);}
    if(type==='transfer:join'){
      if(this.sockets.has(ws))return true;
      const code=msg.code,role=msg.role;
      if(typeof code!=='string'||!/^[a-f0-9]{32}$/.test(code)||(role!=='sender'&&role!=='receiver'))return true;
      let room=this.rooms.get(code);
      if(!room){if(this.rooms.size>=2000||role!=='receiver'){this.send(ws,{type:'transfer:error',message:'No receiving device is waiting. Check its transfer code.'});return true;}room={expires:this.now()+600000};this.rooms.set(code,room);}
      if(room[role]){this.send(ws,{type:'transfer:error',message:'This transfer code is already in use.'});return true;}
      room[role]=ws;this.sockets.set(ws,{code,role});if(room.sender&&room.receiver){this.send(room.sender,{type:'transfer:ready'});this.send(room.receiver,{type:'transfer:ready'});}return true;
    }
    const info=this.sockets.get(ws);if(!info)return true;
    const room=this.rooms.get(info.code);if(!room)return true;
    const target=room[info.role==='sender'?'receiver':'sender'];if(!target)return true;
    if(type==='transfer:leave'){this.leave(ws);return true;}
    if(type==='transfer:sdp'){
      const s=msg.sdp as RTCSessionDescriptionInit|undefined;
      if(s&&typeof s.sdp==='string'&&s.sdp.length<=30000&&s.type===(info.role==='sender'?'offer':'answer'))this.send(target,{type,sdp:{type:s.type,sdp:s.sdp}});
    }else if(type==='transfer:ice'){
      const c=msg.candidate as RTCIceCandidateInit|undefined;
      if(c&&typeof c.candidate==='string'&&c.candidate.length<=2000&&(c.sdpMid===null||c.sdpMid===undefined||typeof c.sdpMid==='string'&&c.sdpMid.length<=64)&&(c.sdpMLineIndex===null||c.sdpMLineIndex===undefined||Number.isSafeInteger(c.sdpMLineIndex)))this.send(target,{type,candidate:{candidate:c.candidate,sdpMid:c.sdpMid,sdpMLineIndex:c.sdpMLineIndex}});
    }
    return true;
  }
}
