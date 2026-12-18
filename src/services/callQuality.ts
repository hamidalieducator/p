// Camera capture and WebRTC transport statistics. All samples stay on-device.
export const HD_CAMERA: MediaTrackConstraints = {
  width: { ideal: 1920 }, height: { ideal: 1080 },
  frameRate: { ideal: 30, max: 30 }, facingMode: { ideal: 'user' },
};

export type CallStats = {
  rttMs: number | null; bitrateKbps: number | null; resolution: string | null;
  receiveKbps: number | null; availableKbps: number | null; lossPercent: number | null;
  remoteResolution: string | null;
  quality: 'measuring' | 'good' | 'weak';
};
export const EMPTY_CALL_STATS: CallStats = {
  rttMs: null, bitrateKbps: null, resolution: null, receiveKbps: null, availableKbps: null,
  lossPercent: null, remoteResolution: null, quality: 'measuring',
};

// Let the browser's congestion control adjust the actual bitrate and resolution.
// Prefer crisp frames on healthy links, but switch to balanced adaptation on
// weak links. The ceiling is never a minimum; congestion control remains active.
export async function configureVideoQuality(pc: RTCPeerConnection, preferResolution=true, screenSharing=false): Promise<void> {
  await Promise.all(pc.getSenders().filter(sender=>sender.track?.kind==='video').map(async sender=>{
    try {
      const track=sender.track!;
      track.contentHint=preferResolution||screenSharing?'detail':'motion';
      const parameters=sender.getParameters();
      if (!parameters.encodings?.length) return;
      for (const encoding of parameters.encodings) {
        // On congested links cap video, reserve capacity for audio, and
        // reduce encoder work. A healthy link restores the original ceiling.
        encoding.maxBitrate=preferResolution?(screenSharing?3_000_000:4_000_000):(screenSharing?650_000:450_000);
        encoding.maxFramerate=preferResolution?30:15;
        encoding.scaleResolutionDownBy=preferResolution||screenSharing?1:2;
      }
      parameters.degradationPreference=preferResolution?'maintain-resolution':'balanced';
      await sender.setParameters(parameters);
    } catch {
      // Older WebViews may not support one or more parameters. Native WebRTC
      // defaults still negotiate and adapt; don't fail the call.
    }
  }));
}

type Sample = { bytes: number; received: number; lost: number; time: number };
export type CallStatsHistory = Map<string, Sample>;
type Stat = { id: string; type: string; timestamp: number; [key: string]: unknown };
const numeric = (value: unknown): number | null => typeof value==='number' && Number.isFinite(value) ? value : null;
const dimensions = (r: Stat): string | null => {
  const w=numeric(r.frameWidth), h=numeric(r.frameHeight);
  return w && h && w>0 && h>0 ? `${w}×${h}` : null;
};
export function summarizeCallStats(
  reports: Iterable<Stat>, previous: CallStatsHistory, connectionState: string,
  isVideo: boolean,
): { stats: CallStats; history: CallStatsHistory } {
  const rows=[...reports], byId=new Map(rows.map(r=>[r.id,r]));
  const next:CallStatsHistory=new Map();
  const result:CallStats={...EMPTY_CALL_STATS};
  // Do not accidentally pick an old successful but unselected candidate pair.
  const selected=rows.filter(r=>r.type==='transport').map(r=>byId.get(String(r.selectedCandidatePairId))).find(r=>r?.type==='candidate-pair'&&r.state==='succeeded')
    || rows.find(r=>r.type==='candidate-pair'&&r.state==='succeeded'&&r.nominated===true);
  if(selected){
    const rtt=numeric(selected.currentRoundTripTime);
    const available=numeric(selected.availableOutgoingBitrate);
    result.rttMs=rtt!==null&&rtt>=0?Math.round(rtt*1000):null;
    result.availableKbps=available!==null&&available>=0?Math.round(available/1000):null;
  }
  let sent=0, recv=0, sentKnown=false, recvKnown=false, loss=0, received=0;
  for(const row of rows){
    const outgoing=row.type==='outbound-rtp', incoming=row.type==='inbound-rtp';
    if(!outgoing&&!incoming)continue;
    const kind=row.kind??row.mediaType;
    if(kind!=='audio'&&kind!=='video')continue;
    const byteCount=numeric(outgoing?row.bytesSent:row.bytesReceived);
    if(byteCount===null||!Number.isFinite(row.timestamp))continue;
    const sample:Sample={bytes:byteCount,received:numeric(row.packetsReceived)??0,lost:numeric(row.packetsLost)??0,time:row.timestamp};
    next.set(row.id,sample);
    const old=previous.get(row.id);
    if(old&&sample.time>old.time&&sample.bytes>=old.bytes){
      // 8 * bytes / milliseconds is kilobits per second.
      const rate=(sample.bytes-old.bytes)*8/(sample.time-old.time);
      if(outgoing){sent+=rate;sentKnown=true;}else{
        recv+=rate;recvKnown=true;
        received+=Math.max(0,sample.received-old.received);
        loss+=Math.max(0,sample.lost-old.lost);
      }
    }
    if(kind==='video'){
      const resolution=dimensions(row);
      if(resolution){if(outgoing)result.resolution=resolution;else result.remoteResolution=resolution;}
    }
  }
  result.bitrateKbps=sentKnown?Math.round(sent):null;
  result.receiveKbps=recvKnown?Math.round(recv):null;
  result.lossPercent=received+loss>0?Math.round(loss/(received+loss)*1000)/10:null;
  const weak=connectionState==='disconnected'||connectionState==='failed'||connectionState==='closed'||
    (result.rttMs!==null&&result.rttMs>300)||(result.lossPercent!==null&&result.lossPercent>5)||
    (result.availableKbps!==null&&result.availableKbps<(isVideo?650:80));
  const measured=result.rttMs!==null||result.lossPercent!==null||result.availableKbps!==null;
  result.quality=weak?'weak':connectionState==='connected'&&measured?'good':'measuring';
  return {stats:result,history:next};
}
export function formatCallRate(kbps:number|null):string {
  return kbps===null?'—':kbps>=1000?`${(kbps/1000).toFixed(1)} Mbps`:`${kbps} kbps`;
}
