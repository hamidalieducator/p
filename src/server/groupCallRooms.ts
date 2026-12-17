import {GROUP_CALL_MAX_PARTICIPANTS,GROUP_ROOM_ID,validGroupSignal} from '../services/groupCallProtocol.ts';
type Member<S>={uid:string;name:string;socket:S};
/** Memory-only authenticated invite rooms. Empty rooms are discarded. */
export class GroupCallRooms<S>{
  private rooms=new Map<string,Map<string,Member<S>>>();
  private membership=new Map<S,string>();
  private accounts=new Map<string,S>();
  constructor(private send:(socket:S,payload:unknown)=>void,private blocked:(left:string,right:string)=>boolean,private maxRooms=500){}
  leave(socket:S){
    const id=this.membership.get(socket);if(!id)return;
    this.membership.delete(socket);
    const room=this.rooms.get(id);if(!room)return;
    const member=[...room.values()].find(m=>m.socket===socket);if(!member)return;
    room.delete(member.uid);if(this.accounts.get(member.uid)===socket)this.accounts.delete(member.uid);
    for(const peer of room.values())this.send(peer.socket,{type:'group:left',roomId:id,uid:member.uid});
    if(!room.size)this.rooms.delete(id);
  }
  join(socket:S,uid:string,name:string,id:unknown){
    const error=(reason:string)=>this.send(socket,{type:'group:error',reason});
    if(typeof id!=='string'||!GROUP_ROOM_ID.test(id)){error('Invalid group invite.');return false;}
    const existing=this.accounts.get(uid);
    if(existing&&existing!==socket){error('This account is already in a group call on another device.');return false;}
    let room=this.rooms.get(id);
    if(room&&[...room.values()].some(m=>m.uid!==uid&&this.blocked(uid,m.uid))){error('This group call is unavailable due to member privacy settings.');return false;}
    if(room&&room.size>=GROUP_CALL_MAX_PARTICIPANTS&&!room.has(uid)){error('This direct group call is full.');return false;}
    if(!room&&this.rooms.size>=this.maxRooms){error('Group call capacity reached. Try again shortly.');return false;}
    if(this.membership.get(socket)===id&&room?.has(uid)){this.send(socket,{type:'group:joined',roomId:id,peers:[...room.values()].filter(m=>m.uid!==uid).map(({uid,name})=>({uid,name}))});return true;}
    this.leave(socket);room=this.rooms.get(id)||new Map();this.rooms.set(id,room);
    const peers=[...room.values()].map(({uid,name})=>({uid,name}));
    room.set(uid,{uid,name:name.slice(0,64),socket});this.membership.set(socket,id);this.accounts.set(uid,socket);
    this.send(socket,{type:'group:joined',roomId:id,peers});
    for(const peer of room.values())if(peer.socket!==socket)this.send(peer.socket,{type:'group:peer',roomId:id,peer:{uid,name:name.slice(0,64)}});
    return true;
  }
  signal(socket:S,uid:string,id:unknown,target:unknown,signal:unknown){
    if(typeof id!=='string'||this.membership.get(socket)!==id||typeof target!=='string'||target===uid||!validGroupSignal(signal))return;
    const room=this.rooms.get(id),from=room?.get(uid),to=room?.get(target);
    if(!from||from.socket!==socket||!to||this.blocked(uid,target))return;
    // Strip unrecognized properties, including any alleged sender identity.
    const clean=signal.kind==='ice'?{kind:'ice',candidate:{candidate:signal.candidate.candidate,sdpMid:signal.candidate.sdpMid,sdpMLineIndex:signal.candidate.sdpMLineIndex,usernameFragment:signal.candidate.usernameFragment}}:{kind:signal.kind,sdp:{type:signal.sdp.type,sdp:signal.sdp.sdp}};
    this.send(to.socket,{type:'group:signal',roomId:id,fromUid:uid,signal:clean});
  }
  enforcePrivacy(socket:S,uid:string){
    const id=this.membership.get(socket),room=id?this.rooms.get(id):undefined;
    if(room&&[...room.values()].some(m=>m.uid!==uid&&this.blocked(uid,m.uid))){
      this.leave(socket);this.send(socket,{type:'group:error',reason:'Group call ended because member privacy settings changed.'});
    }
  }
}
