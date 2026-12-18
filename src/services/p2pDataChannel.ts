/**
 * PAKSAP ephemeral WebRTC data-channel transport.
 * Signalling is supplied by the caller and must be an authenticated,
 * online-only WebSocket relay. This module never persists messages.
 */

import { PSP_HELLO, PSP_VERSION, PSP_MAX_PACKET_BYTES, PSP_FRAME_BYTES, pspFragmentCount, PspEncoder, PspDecoder, encodePspPayload, validPspSessionId } from './psp/codec';

export type P2PSignal =
  | { type: 'rtc:offer' | 'rtc:answer'; targetUid: string; sessionId: string; sdp: string }
  | { type: 'rtc:ice'; targetUid: string; sessionId: string; candidate: RTCIceCandidateInit }
  | { type: 'rtc:hangup'; targetUid: string; sessionId: string };

export type P2PIncomingSignal =
  | { type: 'rtc:offer' | 'rtc:answer'; fromUid: string; sessionId: string; sdp: string }
  | { type: 'rtc:ice'; fromUid: string; sessionId: string; candidate: RTCIceCandidateInit }
  | { type: 'rtc:hangup'; fromUid: string; sessionId: string };

export interface P2PDataChannelOptions {
  iceServers: RTCIceServer[];
  sendSignal: (signal: P2PSignal) => void;
  onMessage: (peerUid: string, payload: unknown) => void;
  onState?: (peerUid: string, state: RTCPeerConnectionState | 'offline' | 'closed') => void;
  maxMessageBytes?: number;
  getLocalUid?: () => string | null;
  /** Rollback switch; both clients must negotiate PSP. */
  enablePsp?: boolean;
}

interface PendingFragments {
  count: number;
  parts: Array<Uint8Array | undefined>;
  received: number;
  totalBytes: number;
  timer: ReturnType<typeof setTimeout>;
}

interface PeerSession {
  sessionId: string;
  startedAt: number;
  pc: RTCPeerConnection;
  channel: RTCDataChannel | null;
  pendingCandidates: RTCIceCandidateInit[];
  pendingLocalCandidates: RTCIceCandidateInit[];
  descriptionSent: boolean;
  fragments: Map<string, PendingFragments>;
  pspEncoder: PspEncoder | null;
  pspDecoder: PspDecoder | null;
  pspSentBytes: number;
  pspReceivedBytes: number;
  pspSentFrames: number;
  pspReceivedFrames: number;
  disconnectTimer?: ReturnType<typeof setTimeout>;
}

const SESSION_ID = /^[A-Za-z0-9_-]{12,80}$/;
const DEFAULT_MAX_MESSAGE_BYTES = 256 * 1024;
const FRAGMENT_PAYLOAD_BYTES = 18 * 1024;
const FRAGMENT_KIND = '__paksap_fragment:v1';

function newSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export class P2PDataChannelTransport {
  private readonly peers = new Map<string, PeerSession>();
  private readonly maxMessageBytes: number;
  private readonly options: P2PDataChannelOptions;
  private readonly enablePsp: boolean;

  constructor(options: P2PDataChannelOptions) {
    this.options = options;
    this.maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
    this.enablePsp = options.enablePsp ?? import.meta.env?.VITE_PAKSAP_PSP !== '0';
  }

  setIceServers(iceServers: RTCIceServer[]): void {
    this.options.iceServers = iceServers;
  }

  isConnected(peerUid: string): boolean {
    const channel = this.peers.get(peerUid)?.channel;
    return channel?.readyState === 'open';
  }

  /** Local diagnostics only; no telemetry or address disclosure. */
  getPspStats(peerUid: string) {
    const s=this.peers.get(peerUid);
    return {negotiated:!!s?.pspEncoder&&!!s?.pspDecoder,sentBytes:s?.pspSentBytes??0,receivedBytes:s?.pspReceivedBytes??0,
      sentFrames:s?.pspSentFrames??0,receivedFrames:s?.pspReceivedFrames??0};
  }

  async getSelectedRoute(peerUid:string){
    const pc=this.peers.get(peerUid)?.pc;
    if(!pc)return null;
    const reports=await pc.getStats();
    const selected=[...reports.values()].find(r=>r.type==='transport'&&r.selectedCandidatePairId);
    const pair=selected?reports.get(selected.selectedCandidatePairId):[...reports.values()].find(r=>r.type==='candidate-pair'&&r.nominated&&r.state==='succeeded');
    if(!pair)return null;
    const local=reports.get(pair.localCandidateId),remote=reports.get(pair.remoteCandidateId);
    return {localType:local?.candidateType??null,remoteType:remote?.candidateType??null,protocol:local?.protocol??null,
      route:local?.candidateType==='relay'||remote?.candidateType==='relay'?'relay':'direct',
      rttMs:typeof pair.currentRoundTripTime==='number'?Math.round(pair.currentRoundTripTime*1000):null,
      availableKbps:typeof pair.availableOutgoingBitrate==='number'?Math.round(pair.availableOutgoingBitrate/1000):null};
  }

  async connect(peerUid: string): Promise<void> {
    if (!peerUid) throw new Error('A recipient is required.');
    const existing = this.peers.get(peerUid);
    if (existing && existing.pc.connectionState !== 'closed') {
      if (existing.channel?.readyState === 'open') return;
      if (Date.now() - existing.startedAt < 15000) return;
      this.closePeer(peerUid, false);
    }

    const sessionId = newSessionId();
    const session = this.createSession(peerUid, sessionId);
    const channel = session.pc.createDataChannel('paksap-chat-v1', { ordered: true });
    this.attachChannel(peerUid, session, channel);
    const offer = await session.pc.createOffer();
    await session.pc.setLocalDescription(offer);
    const sdp = session.pc.localDescription?.sdp;
    if (!sdp) throw new Error('WebRTC did not produce an offer.');
    this.options.sendSignal({ type: 'rtc:offer', targetUid: peerUid, sessionId, sdp });
    this.flushLocalCandidates(peerUid,session);
  }

  async handleSignal(signal: P2PIncomingSignal): Promise<void> {
    if (!signal.fromUid || !SESSION_ID.test(signal.sessionId)) return;
    if (signal.type === 'rtc:hangup') {
      if(this.peers.get(signal.fromUid)?.sessionId===signal.sessionId)this.closePeer(signal.fromUid, false);
      return;
    }

    let session = this.peers.get(signal.fromUid);
    if (signal.type === 'rtc:offer') {
      if (session && session.pc.signalingState === 'have-local-offer') {
        // Perfect-negotiation glare handling: the lexicographically larger UID
        // is polite and rolls back its offer; the smaller UID ignores the glare.
        const localUid = this.options.getLocalUid?.() || '';
        const polite = Boolean(localUid) && localUid > signal.fromUid;
        if (!polite) return;
        // Retire the locally-created channel belonging to the losing offer.
        // Otherwise both endpoints can choose opposite channels after glare.
        const losingChannel=session.channel;
        if(losingChannel){losingChannel.onclose=null;losingChannel.onmessage=null;losingChannel.onopen=null;losingChannel.close();}
        session.channel=null;session.pspDecoder?.clear();session.pspEncoder=null;session.pspDecoder=null;
        await session.pc.setLocalDescription({ type: 'rollback' });
        session.sessionId = signal.sessionId;
        session.descriptionSent=false;session.pendingLocalCandidates=[];session.pendingCandidates=[];
      } else if (session && session.sessionId !== signal.sessionId) {
        this.closePeer(signal.fromUid, false);
        session = undefined;
      }
      if (!session) session = this.createSession(signal.fromUid, signal.sessionId);
      await session.pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
      for (const candidate of session.pendingCandidates.splice(0)) {
        await session.pc.addIceCandidate(candidate);
      }
      const answer = await session.pc.createAnswer();
      await session.pc.setLocalDescription(answer);
      const sdp = session.pc.localDescription?.sdp;
      if (!sdp) throw new Error('WebRTC did not produce an answer.');
      this.options.sendSignal({ type: 'rtc:answer', targetUid: signal.fromUid, sessionId: session.sessionId, sdp });
      this.flushLocalCandidates(signal.fromUid,session);
      return;
    }

    if (!session || session.sessionId !== signal.sessionId) return;
    if (signal.type === 'rtc:answer') {
      await session.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      for (const candidate of session.pendingCandidates.splice(0)) {
        await session.pc.addIceCandidate(candidate);
      }
      return;
    }
    if (signal.type === 'rtc:ice') {
      if (session.pc.remoteDescription) await session.pc.addIceCandidate(signal.candidate);
      else session.pendingCandidates.push(signal.candidate);
    }
  }

  send(peerUid: string, payload: unknown): void {
    const channel = this.peers.get(peerUid)?.channel;
    if (!channel || channel.readyState !== 'open') {
      throw new Error('Recipient is not directly connected.');
    }
    const encoded = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(encoded);
    if (bytes.byteLength > this.maxMessageBytes) {
      throw new Error(`Message exceeds the ${this.maxMessageBytes}-byte transport limit.`);
    }
    const session=this.peers.get(peerUid)!;
    const psp=this.pspFrames(session,payload);
    if(psp){for(const frame of psp.frames)this.sendPspFrame(session,channel,frame);return;}
    this.sendFrames(channel, bytes);
  }

  async sendWithBackpressure(peerUid: string, payload: unknown, highWaterMark = 4 * 1024 * 1024): Promise<void> {
    const channel = this.peers.get(peerUid)?.channel;
    if (!channel || channel.readyState !== 'open') {
      throw new Error('Recipient is not directly connected.');
    }
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    if (bytes.byteLength > this.maxMessageBytes) {
      throw new Error(`Message exceeds the ${this.maxMessageBytes}-byte transport limit.`);
    }
    const session=this.peers.get(peerUid)!;
    const psp=this.pspFrames(session,payload);
    if(psp){
      // Allocate each sequence number only after the send buffer drains.
      const iterator=psp.frames[Symbol.iterator]();
      for(let i=0;i<psp.count;i++){
        await this.waitForBuffer(channel,highWaterMark);
        const next=iterator.next();if(next.done)throw Error('Incomplete PSP encoding.');
        this.sendPspFrame(session,channel,next.value);
      }
      return;
    }
    if (bytes.byteLength <= FRAGMENT_PAYLOAD_BYTES) {
      await this.waitForBuffer(channel,highWaterMark);
      channel.send(new TextDecoder().decode(bytes));
      return;
    }
    const fragmentId = newSessionId();
    const count = Math.ceil(bytes.byteLength / FRAGMENT_PAYLOAD_BYTES);
    for (let index = 0; index < count; index++) {
      if (channel.readyState !== 'open') throw new Error('The direct connection closed during file transfer.');
      await this.waitForBuffer(channel,highWaterMark);
      const part = bytes.slice(index * FRAGMENT_PAYLOAD_BYTES, Math.min(bytes.byteLength, (index + 1) * FRAGMENT_PAYLOAD_BYTES));
      channel.send(JSON.stringify({ kind: FRAGMENT_KIND, id: fragmentId, index, count, data: toBase64Url(part) }));
    }
  }

  private pspFrames(session:PeerSession,payload:unknown){
    if(!session.pspEncoder||!session.pspDecoder)return null;
    // Preserve legacy semantics if an extension cannot be represented in PSP.
    try{
      const encoded=encodePspPayload(payload);
      if(encoded.bytes.length>this.maxMessageBytes)return null;
      return {frames:session.pspEncoder.frames(encoded),count:pspFragmentCount(encoded.bytes.length)};
    }catch{return null;}
  }
  private sendPspFrame(session:PeerSession,channel:RTCDataChannel,frame:ArrayBuffer){
    if(channel.readyState!=='open'||session.channel!==channel)throw Error('The direct connection closed during PSP transfer.');
    channel.send(frame);session.pspSentFrames++;session.pspSentBytes+=frame.byteLength;
  }
  private async waitForBuffer(channel:RTCDataChannel,highWaterMark:number){
    if(!Number.isFinite(highWaterMark)||highWaterMark<PSP_FRAME_BYTES)highWaterMark=PSP_FRAME_BYTES;
    while(channel.bufferedAmount>highWaterMark){
      await new Promise<void>((resolve,reject)=>{
        const cleanup=()=>{clearTimeout(timer);channel.removeEventListener('bufferedamountlow',onLow);channel.removeEventListener('close',onClose);};
        const onLow=()=>{cleanup();resolve();};
        const onClose=()=>{cleanup();reject(Error('The direct connection closed during file transfer.'));};
        const timer=setTimeout(()=>{cleanup();reject(Error('Direct connection send buffer did not drain.'));},30_000);
        channel.bufferedAmountLowThreshold=Math.floor(highWaterMark/2);
        channel.addEventListener('bufferedamountlow',onLow,{once:true});channel.addEventListener('close',onClose,{once:true});
        if(channel.readyState!=='open')onClose();else if(channel.bufferedAmount<=highWaterMark)onLow();
      });
    }
    if(channel.readyState!=='open')throw Error('The direct connection closed during file transfer.');
  }

  private sendFrames(channel: RTCDataChannel, bytes: Uint8Array): void {
    if (bytes.byteLength <= FRAGMENT_PAYLOAD_BYTES) {
      channel.send(new TextDecoder().decode(bytes));
      return;
    }
    const fragmentId = newSessionId();
    const count = Math.ceil(bytes.byteLength / FRAGMENT_PAYLOAD_BYTES);
    for (let index = 0; index < count; index++) {
      const part = bytes.slice(index * FRAGMENT_PAYLOAD_BYTES, Math.min(bytes.byteLength, (index + 1) * FRAGMENT_PAYLOAD_BYTES));
      channel.send(JSON.stringify({ kind: FRAGMENT_KIND, id: fragmentId, index, count, data: toBase64Url(part) }));
    }
  }
  rejectAttempt(peerUid: string, sessionId?: string): void {
    const session = this.peers.get(peerUid);
    if (session && !this.isConnected(peerUid) && (!sessionId || sessionId === session.sessionId)) this.closePeer(peerUid, false);
  }

  closePeer(peerUid: string, notify = true): void {
    const session = this.peers.get(peerUid);
    if (!session) return;
    this.peers.delete(peerUid);
    clearTimeout(session.disconnectTimer);
    if (notify) this.options.sendSignal({ type: 'rtc:hangup', targetUid: peerUid, sessionId: session.sessionId });
    for (const pending of session.fragments.values()) clearTimeout(pending.timer);
    session.fragments.clear();
    session.pspDecoder?.clear();
    try { session.channel?.close(); } catch { /* already closed */ }
    try { session.pc.close(); } catch { /* already closed */ }
    this.options.onState?.(peerUid, 'closed');
  }

  closeAll(): void {
    for (const peerUid of [...this.peers.keys()]) this.closePeer(peerUid);
  }

  private flushLocalCandidates(peerUid:string,session:PeerSession){
    session.descriptionSent=true;
    for(const candidate of session.pendingLocalCandidates.splice(0))this.options.sendSignal({type:'rtc:ice',targetUid:peerUid,sessionId:session.sessionId,candidate});
  }

  private createSession(peerUid: string, sessionId: string): PeerSession {
    const pc = new RTCPeerConnection({ iceServers: this.options.iceServers });
    const session: PeerSession = { sessionId, startedAt: Date.now(), pc, channel: null, pendingCandidates: [], pendingLocalCandidates: [], descriptionSent:false, fragments: new Map(), pspEncoder:null, pspDecoder:null, pspSentBytes:0, pspReceivedBytes:0, pspSentFrames:0, pspReceivedFrames:0 };
    this.peers.set(peerUid, session);
    pc.onicecandidate = event => {
      if (event.candidate) {
        const candidate=event.candidate.toJSON();
        if(session.descriptionSent)this.options.sendSignal({type:'rtc:ice',targetUid:peerUid,sessionId:session.sessionId,candidate});
        else session.pendingLocalCandidates.push(candidate);
      }
    };
    pc.onconnectionstatechange = () => {
      if(this.peers.get(peerUid)!==session)return;
      this.options.onState?.(peerUid, pc.connectionState);
      clearTimeout(session.disconnectTimer);
      if(pc.connectionState==='disconnected'){
        // Permit ordinary ICE path recovery first; retire persistent dead
        // sessions so the existing encrypted outbox can reconnect and resume.
        session.disconnectTimer=setTimeout(()=>{
          if(this.peers.get(peerUid)===session&&pc.connectionState==='disconnected')this.closePeer(peerUid,true);
        },12000);
      }
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        if (this.peers.get(peerUid) === session) this.closePeer(peerUid, false);
      }
    };
    pc.ondatachannel = event => this.attachChannel(peerUid, session, event.channel);
    return session;
  }

  private attachChannel(peerUid: string, session: PeerSession, channel: RTCDataChannel): void {
    // Only the established ordered chat channel can carry these packets.
    if(channel.label!=='paksap-chat-v1'||!channel.ordered){channel.close();return;}
    if(session.channel&&session.channel!==channel){channel.close();return;}
    session.pspDecoder?.clear();
    session.pspEncoder=this.enablePsp?new PspEncoder():null;session.pspDecoder=null;
    session.channel = channel;
    channel.binaryType='arraybuffer';
    let announced=false;
    channel.onopen = () => {
      if(announced||session.channel!==channel||this.peers.get(peerUid)!==session)return;
      announced=true;
      if(session.pspEncoder)try{channel.send(JSON.stringify({kind:PSP_HELLO,version:PSP_VERSION,sessionId:session.pspEncoder.sessionId}));}catch{/* legacy fallback */}
      this.options.onState?.(peerUid, 'connected');
    };
    channel.onclose = () => { if (this.peers.get(peerUid) === session && session.channel === channel) this.closePeer(peerUid, false); };
    channel.onmessage = event => {
      if(this.peers.get(peerUid)!==session||session.channel!==channel)return;
      if(event.data instanceof ArrayBuffer){
        if(!session.pspEncoder||!session.pspDecoder)return;
        try{
          const packet=session.pspDecoder.accept(event.data);
          session.pspReceivedFrames++;session.pspReceivedBytes+=event.data.byteLength;
          if(packet)this.options.onMessage(peerUid,packet);
        }catch{/* invalid, replayed, oversized or unsupported frame */}
        return;
      }
      if (typeof event.data !== 'string' || byteLength(event.data) > this.maxMessageBytes) return;
      try {
        const parsed = JSON.parse(event.data) as Record<string, unknown>;
        if(parsed.kind===PSP_HELLO){
          if(this.enablePsp&&session.pspEncoder&&!session.pspDecoder&&parsed.version===PSP_VERSION&&validPspSessionId(parsed.sessionId)){
            session.pspDecoder=new PspDecoder(parsed.sessionId,Math.min(this.maxMessageBytes,PSP_MAX_PACKET_BYTES));
          }
          return;
        }
        if (parsed.kind !== FRAGMENT_KIND) {
          this.options.onMessage(peerUid, parsed);
          return;
        }
        const id = typeof parsed.id === 'string' ? parsed.id : '';
        const index = Number(parsed.index);
        const count = Number(parsed.count);
        const data = typeof parsed.data === 'string' ? parsed.data : '';
        if (!/^[a-f0-9]{36}$/.test(id) || !Number.isSafeInteger(index) || !Number.isSafeInteger(count) ||
            count < 2 || count > Math.ceil(this.maxMessageBytes / FRAGMENT_PAYLOAD_BYTES) || index < 0 || index >= count || data.length > 25_000) return;
        let pending = session.fragments.get(id);
        if (!pending) {
          if (session.fragments.size >= 8) return;
          pending = {
            count, parts: new Array<Uint8Array | undefined>(count), received: 0, totalBytes: 0,
            timer: setTimeout(() => session.fragments.delete(id), 60_000),
          };
          session.fragments.set(id, pending);
        }
        if (pending.count !== count || pending.parts[index]) return;
        const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
        const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
        const binary = atob(padded);
        const part = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) part[i] = binary.charCodeAt(i);
        pending.totalBytes += part.byteLength;
        if (pending.totalBytes > this.maxMessageBytes) {
          clearTimeout(pending.timer);
          session.fragments.delete(id);
          return;
        }
        pending.parts[index] = part;
        pending.received++;
        if (pending.received === pending.count) {
          clearTimeout(pending.timer);
          session.fragments.delete(id);
          const joined = new Uint8Array(pending.totalBytes);
          let offset = 0;
          for (const fragment of pending.parts) {
            if (!fragment) return;
            joined.set(fragment, offset);
            offset += fragment.byteLength;
          }
          const decoded = new TextDecoder().decode(joined);
          if (byteLength(decoded) > this.maxMessageBytes) return;
          this.options.onMessage(peerUid, JSON.parse(decoded));
        }
      } catch { /* malformed fragment or non-JSON application message */ }
    };
    if(channel.readyState==='open')queueMicrotask(()=>channel.onopen?.(new Event('open')));
  }
}
