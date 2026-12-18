/**
 * PSP/1 ASER payload encoding. No custom cryptography: frames travel only in
 * the encrypted, authenticated WebRTC SCTP/DTLS channel. Existing signed
 * AES-GCM envelopes and authenticated file ciphertext are preserved verbatim.
 * The inverse recreates the existing application packet, including its signature.
 */
export const PSP_VERSION = 1;
export const PSP_HELLO = '__paksap_psp:v1';
export const PSP_HEADER_BYTES = 56;
export const PSP_FRAME_BYTES = 16 * 1024;
export const PSP_FRAGMENT_BYTES = PSP_FRAME_BYTES - PSP_HEADER_BYTES;
export const PSP_MAX_PACKET_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal:true});
const MAGIC = 0x50535031; // PSP1
export type PspFrameType = 1 | 2 | 3; // control, envelope, encrypted chunk
export type PspPayload = { type: PspFrameType; bytes: Uint8Array<ArrayBuffer> };
type Obj = Record<string,unknown>;
function object(value:unknown): value is Obj {return !!value && typeof value==='object' && !Array.isArray(value);}
function b64(bytes:Uint8Array):string {
  let binary='';
  for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function unb64(value:unknown):Uint8Array<ArrayBuffer>|null {
  if(typeof value!=='string'||!value.length||value.length>PSP_MAX_PACKET_BYTES*2||!/^[A-Za-z0-9_-]+$/.test(value)||value.length%4===1)return null;
  try{
    const s=atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4));
    const bytes=new Uint8Array(s.length);
    for(let i=0;i<s.length;i++)bytes[i]=s.charCodeAt(i);
    return b64(bytes)===value?bytes:null;
  }catch{return null;}
}
const ENVELOPE_FIELDS=['ciphertext','iv','ephemeralPub','signature'] as const;
function packed(type:PspFrameType,metadata:Obj,parts:Uint8Array[]):PspPayload {
  const meta=encoder.encode(JSON.stringify(metadata));
  const length=4+meta.length+parts.reduce((n,p)=>n+4+p.length,0);
  if(length>PSP_MAX_PACKET_BYTES)throw Error('PSP packet exceeds its byte limit.');
  const bytes=new Uint8Array(length);
  const view=new DataView(bytes.buffer);
  view.setUint32(0,meta.length);bytes.set(meta,4);
  let offset=4+meta.length;
  for(const p of parts){view.setUint32(offset,p.length);offset+=4;bytes.set(p,offset);offset+=p.length;}
  return {type,bytes};
}
export function encodePspPayload(payload:unknown):PspPayload {
  if(!object(payload))throw Error('Invalid PSP application packet.');
  if(payload.kind==='paksap:file-chunk:v1'){
    const raw=unb64(payload.data);
    if(raw){const {data,...meta}=payload;return packed(3,meta,[raw]);}
  }
  if(payload.kind==='paksap:message:v1'&&object(payload.envelope)){
    const env=payload.envelope;
    const parts=ENVELOPE_FIELDS.map(k=>unb64(env[k]));
    if(parts.every((p):p is Uint8Array<ArrayBuffer>=>!!p)){
      const meta={...env};for(const field of ENVELOPE_FIELDS)delete meta[field];
      return packed(2,{...payload,envelope:meta},parts);
    }
  }
  return packed(1,payload,[]);
}
export function decodePspPayload(type:PspFrameType,bytes:Uint8Array,max=PSP_MAX_PACKET_BYTES):Obj {
  if(bytes.length<4||bytes.length>max)throw Error('Invalid PSP body length.');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const m=view.getUint32(0);
  if(m<2||m>bytes.length-4)throw Error('Invalid PSP metadata length.');
  const parsed:unknown=JSON.parse(decoder.decode(bytes.subarray(4,4+m)));
  if(!object(parsed))throw Error('Invalid PSP metadata.');
  let offset=4+m;
  const read=()=>{
    if(offset+4>bytes.length)throw Error('Missing PSP binary field.');
    const size=view.getUint32(offset);offset+=4;
    if(!size||size>bytes.length-offset)throw Error('Invalid PSP binary field.');
    const value=b64(bytes.subarray(offset,offset+size));offset+=size;return value;
  };
  if(type===3){
    if(parsed.kind!=='paksap:file-chunk:v1'||'data' in parsed)throw Error('Invalid PSP file packet.');
    parsed.data=read();
  }else if(type===2){
    if(parsed.kind!=='paksap:message:v1'||!object(parsed.envelope))throw Error('Invalid PSP envelope.');
    for(const key of ENVELOPE_FIELDS){
      if(key in parsed.envelope)throw Error('Duplicate PSP field.');
      parsed.envelope[key]=read();
    }
  }else if(type!==1)throw Error('Unknown PSP frame type.');
  if(offset!==bytes.length)throw Error('Trailing PSP bytes.');
  // Preserve the pre-existing post-decoding application size budget.
  if(encoder.encode(JSON.stringify(parsed)).length>max)throw Error('Expanded PSP message exceeds transport limit.');
  return parsed;
}
export function newPspSessionId():string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
}
export function validPspSessionId(value:unknown):value is string {return typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);}
function idBytes(id:string):Uint8Array {
  if(!validPspSessionId(id))throw Error('Invalid PSP session.');
  return Uint8Array.from(id.match(/../g)!,s=>parseInt(s,16));
}
export function pspFragmentCount(length:number){return Math.ceil(length/PSP_FRAGMENT_BYTES);}
export function pspWireBytes(length:number){return length+PSP_HEADER_BYTES*pspFragmentCount(length);}
export class PspEncoder {
  private sequence=0;
  private nextId=0;
  private readonly id:Uint8Array;
  constructor(readonly sessionId=newPspSessionId()){this.id=idBytes(sessionId);}
  // Frames are created lazily, in actual send order, so control messages can
  // interleave with backpressured file frames without sequence collisions.
  *frames(payload:PspPayload):Generator<ArrayBuffer> {
    const {type,bytes}=payload;
    if(bytes.length<4||bytes.length>PSP_MAX_PACKET_BYTES||![1,2,3].includes(type))throw Error('Invalid PSP payload.');
    if(this.nextId===0xffffffff)throw Error('PSP session exhausted; reconnect.');
    const packetId=++this.nextId;
    const count=pspFragmentCount(bytes.length);
    const timestamp=BigInt(Date.now());
    for(let index=0;index<count;index++){
      if(this.sequence===0xffffffff)throw Error('PSP sequence exhausted; reconnect.');
      const part=bytes.subarray(index*PSP_FRAGMENT_BYTES,(index+1)*PSP_FRAGMENT_BYTES);
      const frame=new ArrayBuffer(PSP_HEADER_BYTES+part.length);
      const v=new DataView(frame);
      v.setUint32(0,MAGIC);v.setUint8(4,PSP_VERSION);v.setUint8(5,type);
      v.setUint8(6,type===1?2:type===2?1:0); // local priority indication
      v.setUint8(7,0); // encryption context 0: negotiated DTLS channel
      new Uint8Array(frame,8,16).set(this.id);
      v.setUint32(24,packetId);v.setUint32(28,type); // stream class
      v.setUint32(32,++this.sequence);v.setBigUint64(36,timestamp);
      v.setUint16(44,index);v.setUint16(46,count);v.setUint32(48,part.length);v.setUint32(52,bytes.length);
      new Uint8Array(frame,PSP_HEADER_BYTES).set(part);
      yield frame;
    }
  }
}
type Pending={type:PspFrameType;total:number;count:number;timestamp:bigint;received:number;expires:number;bytes:Uint8Array<ArrayBuffer>};
export class PspDecoder {
  private sequence=0;
  private lastPacketId=0;
  private readonly id:Uint8Array;
  private readonly pending=new Map<number,Pending>();
  private allocated=0;
  constructor(readonly sessionId:string,readonly maxBytes=PSP_MAX_PACKET_BYTES,private readonly now=Date.now){
    if(!Number.isSafeInteger(maxBytes)||maxBytes<4||maxBytes>PSP_MAX_PACKET_BYTES)throw Error('Invalid PSP limit.');
    this.id=idBytes(sessionId);
  }
  private erase(id:number){const p=this.pending.get(id);if(p)this.allocated-=p.total;this.pending.delete(id);}
  accept(frame:ArrayBuffer):Obj|null {
    if(frame.byteLength<PSP_HEADER_BYTES+1||frame.byteLength>PSP_FRAME_BYTES)throw Error('Invalid PSP frame length.');
    const v=new DataView(frame);
    if(v.getUint32(0)!==MAGIC||v.getUint8(4)!==PSP_VERSION||v.getUint8(7)!==0)throw Error('Unsupported PSP version or encryption context.');
    if(!this.id.every((x,i)=>v.getUint8(8+i)===x))throw Error('Wrong PSP session.');
    const type=v.getUint8(5) as PspFrameType;
    if(![1,2,3].includes(type)||v.getUint32(28)!==type||v.getUint8(6)!==(type===1?2:type===2?1:0))throw Error('Invalid PSP stream or flags.');
    const packetId=v.getUint32(24),seq=v.getUint32(32),timestamp=v.getBigUint64(36);
    const index=v.getUint16(44),count=v.getUint16(46),len=v.getUint32(48),total=v.getUint32(52);
    if(!packetId||seq<=this.sequence||total<4||total>this.maxBytes||count!==pspFragmentCount(total)||index>=count||
      len!==Math.min(PSP_FRAGMENT_BYTES,total-index*PSP_FRAGMENT_BYTES)||len!==frame.byteLength-PSP_HEADER_BYTES)throw Error('Invalid or replayed PSP fragment.');
    const now=this.now();
    for(const [id,p] of this.pending)if(p.expires<=now)this.erase(id);
    let p=this.pending.get(packetId);
    if(!p){
      if(packetId<=this.lastPacketId||index!==0||this.pending.size>=8||this.allocated+total>2*this.maxBytes)throw Error('PSP reassembly rejected.');
      p={type,total,count,timestamp,received:0,expires:now+60_000,bytes:new Uint8Array(total)};
      this.pending.set(packetId,p);this.lastPacketId=packetId;this.allocated+=total;
    }
    if(p.type!==type||p.total!==total||p.count!==count||p.timestamp!==timestamp||index!==p.received)throw Error('Mismatched PSP fragment.');
    this.sequence=seq;p.bytes.set(new Uint8Array(frame,PSP_HEADER_BYTES),index*PSP_FRAGMENT_BYTES);p.received++;
    if(p.received!==count)return null;
    this.erase(packetId);return decodePspPayload(type,p.bytes,this.maxBytes);
  }
  clear(){this.pending.clear();this.allocated=0;}
}
