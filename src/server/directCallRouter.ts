// Transient signaling only. A call belongs to the initiating socket and the
// first device that accepts it, never every session of an account.
type Signal=Record<string,unknown>;
interface Call<S>{id:string;callerUid:string;targetUid:string;caller:S;ringing:Set<S>;callee?:S;expires:number}
export class DirectCallRouter<S>{
  private calls=new Map<string,Call<S>>();
  constructor(private send:(socket:S,signal:Signal)=>void,private isOpen:(socket:S)=>boolean,private now=()=>Date.now()){}
  private end(c:Call<S>){this.calls.delete(c.id);}
  private sweep(){const now=this.now();for(const c of this.calls.values())if(c.expires<=now)this.end(c);}
  offer(caller:S,callerUid:string,targetUid:string,targets:Iterable<S>,signal:Signal){
    this.sweep();const id=typeof signal.callId==='string'?signal.callId:'';
    const sdp=signal.sdp as {type?:unknown;sdp?:unknown}|undefined;
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(id)||this.calls.has(id)||this.calls.size>=5000||!sdp||sdp.type!=='offer'||typeof sdp.sdp!=='string')return false;
    const ringing=new Set([...targets].filter(socket=>socket!==caller&&this.isOpen(socket)));
    if(!ringing.size)return false;
    const call={id,callerUid,targetUid,caller,ringing,expires:this.now()+120_000};
    this.calls.set(id,call);
    for(const socket of ringing)this.send(socket,signal);
    return true;
  }
  route(socket:S,uid:string,targetUid:string,signal:Signal){
    this.sweep();const id=typeof signal.callId==='string'?signal.callId:'',c=this.calls.get(id);
    if(!c)return;
    const fromCaller=socket===c.caller&&uid===c.callerUid&&targetUid===c.targetUid;
    const fromTarget=uid===c.targetUid&&targetUid===c.callerUid&&(c.callee===socket||c.ringing.has(socket));
    if(!fromCaller&&!fromTarget)return;
    const type=signal.type;
    const payload={...signal,fromUid:uid};
    if(type==='call:answer'){
      if(!fromTarget||c.callee||!c.ringing.has(socket))return;
      const sdp=signal.sdp as {type?:unknown;sdp?:unknown}|undefined;
      if(!sdp||sdp.type!=='answer'||typeof sdp.sdp!=='string'||!sdp.sdp)return;
      c.callee=socket;c.expires=this.now()+24*60*60_000;
      for(const other of c.ringing)if(other!==socket)this.send(other,{type:'call:hangup',fromUid:c.callerUid,callId:id});
      c.ringing.clear();this.send(c.caller,payload);return;
    }
    if(type==='call:decline'||type==='call:busy'||type==='call:hangup'){
      if(fromCaller){for(const target of c.callee?[c.callee]:c.ringing)this.send(target,payload);this.end(c);return;}
      if(c.callee===socket){this.send(c.caller,payload);this.end(c);return;}
      if(c.callee)return;
      c.ringing.delete(socket);
      if(!c.ringing.size){this.send(c.caller,payload);this.end(c);}
      return;
    }
    if(type==='call:ice'||type==='call:media_state'||type==='call:upgrade_video'){
      if(fromCaller)for(const target of c.callee?[c.callee]:c.ringing)this.send(target,payload);
      else if(c.callee===socket)this.send(c.caller,payload);
    }
  }
  disconnect(socket:S){
    for(const c of this.calls.values()){
      if(c.caller===socket){for(const target of c.callee?[c.callee]:c.ringing)this.send(target,{type:'call:hangup',fromUid:c.callerUid,callId:c.id});this.end(c);}
      else if(c.callee===socket){this.send(c.caller,{type:'call:hangup',fromUid:c.targetUid,callId:c.id});this.end(c);}
      else if(c.ringing.delete(socket)&&!c.ringing.size&&!c.callee){this.send(c.caller,{type:'call:unavailable',fromUid:c.targetUid,callId:c.id});this.end(c);}
    }
  }
}
