import {toggleFloatingVideo,backgroundNativeCall} from '../services/ongoingCall';
import {MonogramAvatar} from './MonogramAvatar';
import {useAppBackLayer} from '../hooks/useAppBackLayer';
import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  PhoneOff,
  PhoneCall,
  MonitorUp,
  Volume2,
  VolumeX,
  Lock,
  ShieldCheck,
  PictureInPicture2,
  Minimize2,
  Maximize2,
  LayoutGrid,
  Focus,
  Signal,
  MessageSquare, Move, SwitchCamera,
} from './PaksapIcons';
import { ActiveCallSession } from '../types/paksap';
import { formatCallRate, type CallStats } from '../services/callQuality';
import {cameraFacingOf,type CameraFacing} from '../services/cameraSwitch';
import {screenCaptureKind,screenCaptureHelp} from '../services/screenCapture';

interface CallOverlayProps {
  call: ActiveCallSession | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  callStats: CallStats;
  onAcceptCall: (asVideo: boolean) => void;
  onDeclineCall: () => void;
  onHangup: () => void;
  onToggleMic: () => void;
  onToggleCamera: () => void;
  onSwitchCamera?:()=>void;
  cameraFacing?:CameraFacing;
  cameraSwitching?:boolean;
  cameraNotice?:string;
  onToggleSpeaker: () => void;
  onToggleScreenShare: () => void;
  screenSharePending?:boolean;
  screenShareFeedback?:string;
  onUpgradeToVideo: () => void;
  onOpenChat?: () => void;
  reconnectNotice?:string;

}

export const CallOverlay: React.FC<CallOverlayProps> = ({
  call,
  localStream,
  remoteStream,
  callStats,
  onAcceptCall,
  onDeclineCall,
  onHangup,
  onToggleMic,
  onToggleCamera,onSwitchCamera,cameraFacing='user',cameraSwitching=false,cameraNotice='',
  onToggleSpeaker,
  onToggleScreenShare,screenSharePending=false,screenShareFeedback='',
  onUpgradeToVideo,
  onOpenChat,reconnectNotice='',
}) => {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const [expandedVideo,setExpandedVideo]=useState(false);
  const miniRef=useRef<HTMLDivElement>(null);
  const [miniPosition,setMiniPosition]=useState<{left:number;top:number}|null>(null);
  const dragRef=useRef<{pointer:number;x:number;y:number;left:number;top:number}|null>(null);
  const clampMini=(left:number,top:number)=>({left:Math.max(4,Math.min(window.innerWidth-(miniRef.current?.offsetWidth||144)-4,left)),top:Math.max(8,Math.min(window.innerHeight-(miniRef.current?.offsetHeight||160)-8,top))});
  useEffect(()=>{const resize=()=>setMiniPosition(pos=>pos?clampMini(pos.left,pos.top):null);window.addEventListener('resize',resize);return()=>window.removeEventListener('resize',resize);},[]);

  const [audioLevels, setAudioLevels] = useState<number[]>([12, 16, 22, 14, 24, 18, 12]);
  const [showSasInfo, setShowSasInfo] = useState(false);
  const [videoLayout, setVideoLayout] = useState<'focus'|'split'>('focus');
  const [focusedVideo, setFocusedVideo] = useState<'remote'|'local'>('remote');
  const [showNetworkDetails, setShowNetworkDetails] = useState(false);
  const [screenShareNotice,setScreenShareNotice]=useState('');
  const [floatingNotice,setFloatingNotice]=useState('');
  useAppBackLayer(Boolean(call&&!minimized),50,()=>{
    if(expandedVideo){setExpandedVideo(false);return true;}
    if(showSasInfo){setShowSasInfo(false);return true;}
    if(showNetworkDetails){setShowNetworkDetails(false);return true;}
    // Do not turn the system Back action into a decline/hangup.
    if(call?.status==='ringing'&&call.direction==='incoming')return true;
    setMinimized(true);return true;
  });
  const screenCaptureAvailable=screenCaptureKind()!=='unavailable';
  const [trackState,setTrackState]=useState(0);
  useEffect(()=>{const tracks=remoteStream?.getVideoTracks()||[];const update=()=>setTrackState(n=>n+1);tracks.forEach(t=>{t.addEventListener('mute',update);t.addEventListener('unmute',update);t.addEventListener('ended',update);});return()=>tracks.forEach(t=>{t.removeEventListener('mute',update);t.removeEventListener('unmute',update);t.removeEventListener('ended',update);});},[remoteStream]);
  useEffect(()=>{
    setVideoLayout('focus');setFocusedVideo('remote');setMinimized(false);setExpandedVideo(false);setMiniPosition(null);
    setShowSasInfo(false);setShowNetworkDetails(false);setScreenShareNotice('');
  },[call?.callId]);
  const connectionQuality=callStats.quality;
  const networkLabel=connectionQuality==='good'?'Good connection':connectionQuality==='weak'?'Weak connection':'Measuring connection';
  const selectVideo=(tile:'local'|'remote')=>{
    setFocusedVideo(current=>videoLayout==='focus'&&current===tile?(tile==='local'?'remote':'local'):tile);
    setVideoLayout('focus');
  };

  // Elapsed duration timer
  useEffect(() => {
    if (!call || call.status !== 'connected' || !call.startedAtMs) {
      setElapsedSeconds(0);
      return;
    }
    const update = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - call.startedAtMs!) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [call?.status, call?.startedAtMs]);

  // Video is always muted; the separate audio element owns speaker output.
  // Explicit play on mount / track arrival handles WebView autoplay policies.
  const attachMedia=(element:HTMLMediaElement|null,stream:MediaStream|null,muted:boolean)=>{
    if(!element)return;
    element.muted=muted;
    if(element.srcObject!==stream)element.srcObject=stream;
    if(stream)void element.play().catch(()=>{});
  };
  useEffect(()=>{
    attachMedia(localVideoRef.current,localStream,true);
    attachMedia(remoteVideoRef.current,remoteStream,true);
    attachMedia(remoteAudioRef.current,remoteStream,Boolean(call?.isSpeakerMuted||call?.isLoopbackEcho));
  },[localStream,remoteStream,call?.mediaType,call?.isCameraOff,call?.isSpeakerMuted,call?.isLoopbackEcho,call?.status,minimized,trackState]);

  // Real WebAudio AnalyserNode for live microphone waveform visualization
  useEffect(() => {
    if (!localStream || call?.isMicMuted || call?.status !== 'connected' || call?.mediaType==='video' || call?.isScreenSharing) {
      setAudioLevels([8, 8, 8, 8, 8, 8, 8]);
      return;
    }
    const audioTracks = localStream.getAudioTracks();
    if (audioTracks.length === 0) return;

    let meterTimer: number | undefined;
    let ctx: AudioContext | null = null;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(localStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 32;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const tick = () => {
        analyser.getByteFrequencyData(data);
        const bars: number[] = [];
        for (let i = 0; i < 7; i++) {
          const val = data[i + 1] ?? 0;
          bars.push(Math.max(8, Math.min(48, Math.round((val / 255) * 48))));
        }
        setAudioLevels(bars);
      };
      tick();
      meterTimer=window.setInterval(tick,125);
    } catch {
      // AudioContext unavailable
    }

    return () => {
      if (meterTimer!==undefined) window.clearInterval(meterTimer);
      if (ctx) {
        void ctx.close().catch(() => {});
      }
    };
  }, [localStream, call?.isMicMuted, call?.status, call?.mediaType, call?.isScreenSharing]);

  useEffect(()=>{
    if(!call)return;
    const end=()=>onHangup();
    const chat=()=>{setMinimized(true);onOpenChat?.();};
    const background=()=>{if(backgroundNativeCall())return;if(remoteVideoRef.current)void toggleFloatingVideo(remoteVideoRef.current).then(mode=>{if(mode==='in-app'){setMinimized(true);setFloatingNotice('Keep this tab open to continue the call.');}});else setMinimized(true);};
    window.addEventListener('paksap:call-end',end);window.addEventListener('paksap:call-chat',chat);window.addEventListener('paksap:call-background',background);
    return()=>{window.removeEventListener('paksap:call-end',end);window.removeEventListener('paksap:call-chat',chat);window.removeEventListener('paksap:call-background',background);};
  },[call?.callId,onHangup,onOpenChat]);
  if (!call || call.status === 'idle') return null;

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60).toString().padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const handlePictureInPicture = async () => {
    const mode=await toggleFloatingVideo(remoteVideoRef.current);
    if(mode==='in-app'){setMinimized(true);setFloatingNotice('Floating video is available inside PAKSAP. Keep this tab open.');}
    else setFloatingNotice('');
  };
  const isVideo = call.mediaType === 'video';
  const hasRemoteVideoTrack = Boolean(remoteStream?.getVideoTracks().some(t=>t.readyState==='live'&&!t.muted));
  const videoStage=isVideo||hasRemoteVideoTrack||call.isScreenSharing;

  // Minimized floating compact call bar
  if (minimized) {
    return (
      <><audio ref={remoteAudioRef} autoPlay playsInline className="hidden" /><div ref={miniRef} style={miniPosition?{left:miniPosition.left,top:miniPosition.top,right:'auto'}:undefined} className="paksap-call-mini fixed right-2 z-50 bg-[#111B21] border border-[#2A3942] rounded-xl shadow-2xl overflow-hidden" aria-label="Ongoing call preview">
        <button type="button" aria-label="Move call preview" title="Drag to move call preview" className="w-full min-h-7 grid place-items-center touch-none cursor-move bg-[#202C33]" onPointerDown={e=>{const rect=miniRef.current?.getBoundingClientRect();if(!rect)return;e.currentTarget.setPointerCapture(e.pointerId);dragRef.current={pointer:e.pointerId,left:rect.left,top:rect.top,x:e.clientX,y:e.clientY};}} onPointerMove={e=>{const d=dragRef.current;if(d?.pointer===e.pointerId)setMiniPosition(clampMini(d.left+e.clientX-d.x,d.top+e.clientY-d.y));}} onPointerUp={()=>{dragRef.current=null;}} onPointerCancel={()=>{dragRef.current=null;}} onKeyDown={e=>{const delta:Record<string,[number,number]>={ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]};const v=delta[e.key];if(!v)return;e.preventDefault();const r=miniRef.current?.getBoundingClientRect();if(r)setMiniPosition(clampMini(r.left+v[0],r.top+v[1]));}}><Move size={15}/></button>
        {videoStage&&<button type="button" aria-label="Return to full video call" onClick={()=>setMinimized(false)} className="paksap-call-mini-video relative block w-full bg-[#0B141A]"><video ref={remoteVideoRef} autoPlay muted playsInline className="w-full h-full object-contain"/><span className="absolute bottom-1 right-1 bg-black/60 p-1 rounded-lg"><Maximize2 size={16}/></span></button>}
        <div className="p-2 space-y-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-9 shrink-0 h-9 rounded-full bg-[#202C33] overflow-hidden flex items-center justify-center text-sm font-semibold text-[#E9EDEF]">
            {call.peerPhoto ? (
              <img
                src={call.peerPhoto}
                alt={call.peerName}
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              <MonogramAvatar name={call.peerName}/>
            )}
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#E9EDEF] leading-tight truncate">{call.peerName}</p>
            <p className="text-xs text-[#00A884] font-mono tabular-nums">
              {reconnectNotice?'Reconnecting…':call.status === 'connected' ? formatTimer(elapsedSeconds) : call.status}
            </p>
          </div>
        </div>
        {floatingNotice&&<p role="status" className="text-[10px] leading-tight text-[var(--ps-muted)]">{floatingNotice}</p>}
        <div className="flex flex-wrap items-center gap-1">
          {onOpenChat&&call.status==='connected'&&<button type="button" aria-label="Open chat from floating call" title="Open chat" onClick={()=>{onOpenChat();}} className="p-2 rounded-lg bg-[#202C33] text-[var(--ps-accent)]"><MessageSquare size={16}/></button>}
          <button
            onClick={onToggleMic}
            aria-label={call.isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
            className={`p-2 rounded-lg transition-colors ${
              call.isMicMuted ? 'bg-[#EA4335]/20 text-[#EA4335]' : 'bg-[#202C33] text-[#E9EDEF]'
            }`}
          >
            {call.isMicMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>
          <button
            onClick={() => setMinimized(false)}
            aria-label="Expand call"
            className="p-2 rounded-lg bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942] transition-colors"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          <button
            onClick={onHangup}
            data-paksap-action="end-call" aria-label="End call"
            className="p-2 rounded-lg bg-[#EA4335] text-white hover:bg-red-600 transition-colors"
          >
            <PhoneOff className="w-4 h-4" />
          </button>
        </div>
        </div>
      </div></>
    );
  }

  // Incoming Ringing Modal
  if (call.status === 'ringing' && call.direction === 'incoming') {
    return (
      <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-3 overflow-y-auto">
        <div className="w-full max-w-sm bg-[#111B21] border border-[#2A3942] rounded-2xl p-3 sm:p-6 text-center space-y-6 shadow-2xl">
          <div className="flex items-center justify-center gap-1.5 text-xs text-[#00A884] font-medium">
            <Lock className="w-3.5 h-3.5" />
            <span>End-to-end encrypted {call.mediaType} call</span>
          </div>

          <div className="flex flex-col items-center space-y-3">
            <div className="w-24 h-24 rounded-full bg-[#202C33] border border-[#2A3942] overflow-hidden flex items-center justify-center text-2xl font-semibold text-[#E9EDEF]">
              {call.peerPhoto ? (
                <img
                  src={call.peerPhoto}
                  alt={call.peerName}
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <MonogramAvatar name={call.peerName}/>
              )}
            </div>
            <div>
              <h2 className="text-xl font-semibold text-[#E9EDEF]">{call.peerName}</h2>
              <p className="text-sm text-[#8696A0] mt-0.5">
                Incoming Paksap {call.mediaType === 'video' ? 'video' : 'voice'} call...
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5 sm:gap-3 pt-2">
            <button
              data-paksap-action="end-call" onClick={onDeclineCall}
              className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl bg-[#EA4335] text-white hover:bg-red-600 transition-colors"
            >
              <PhoneOff className="w-5 h-5" />
              <span className="text-xs font-medium">Decline</span>
            </button>

            <button
              data-paksap-action="call" onClick={() => onAcceptCall(false)}
              className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl bg-[#202C33] border border-[#2A3942] text-[#E9EDEF] hover:bg-[#2A3942] transition-colors"
            >
              <PhoneCall className="w-5 h-5 text-[#00A884]" />
              <span className="text-xs font-medium">Audio</span>
            </button>

            <button
              onClick={() => onAcceptCall(true)}
              className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl bg-[#00A884] text-[#0B141A] hover:bg-[#06CF9C] transition-colors"
            >
              <Video className="w-5 h-5" />
              <span className="text-xs font-semibold">Video</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const hasLocalVideoTrack = Boolean(localStream?.getVideoTracks().length && (!call.isCameraOff || call.isScreenSharing));
  const currentFacing=cameraFacingOf(localStream?.getVideoTracks()[0])||cameraFacing;
  const cameraTarget=currentFacing==='user'?'back':'front';

  return (
    <><audio ref={remoteAudioRef} autoPlay playsInline className="hidden" /><div data-expanded-video={videoStage&&expandedVideo} className="paksap-call-overlay fixed inset-0 z-50 bg-[#0B141A] flex flex-col min-w-0 overflow-hidden">

      {/* Top Scrim Header */}
      <header className="relative z-20 flex items-center justify-between gap-2 px-2 sm:px-5 py-3 bg-gradient-to-b from-black/80 to-transparent">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <button
            onClick={() => setMinimized(true)}
            aria-label="Minimize call"
            className="p-2 rounded-lg bg-[#202C33]/80 text-[#E9EDEF] hover:bg-[#2A3942] transition-colors"
          >
            <Minimize2 className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-[#E9EDEF] truncate">{call.peerName}</h2>
              {call.isLoopbackEcho && (
                <span className="hidden sm:inline text-xs text-[#00A884] font-medium whitespace-nowrap">
                  · WebRTC Echo Test
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1 text-xs text-[#8696A0]">
              <Lock className="w-3 h-3 text-[#00A884] shrink-0" />
              <span>Encrypted</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-[#E9EDEF]">
                {call.status === 'connected' ? formatTimer(elapsedSeconds) : call.status}
              </span>

            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {onOpenChat&&call.status==='connected'&&<button type="button" aria-label="Chat during call" title="Chat during call" onClick={()=>{setMinimized(true);onOpenChat();}} className="inline-flex items-center justify-center gap-1 min-h-9 px-2 rounded-lg bg-[#202C33]/90 border border-[#2A3942] text-[#E9EDEF]"><MessageSquare size={17}/><span className="hidden sm:inline text-xs">Chat</span></button>}
          <button
            onClick={() => setShowSasInfo((prev) => !prev)}
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-[#202C33]/90 border border-[#2A3942] text-xs font-mono text-[#E9EDEF] hover:bg-[#2A3942] transition-colors whitespace-nowrap"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#00A884]" />
            <span className="hidden sm:inline">SAS: {call.sasCode || 'DERIVING'}</span><span className="sm:hidden">Keys</span>
          </button>

          {videoStage && (
            <button type="button" onClick={()=>setVideoLayout(v=>v==='focus'?'split':'focus')}
              aria-label={videoLayout==='focus'?'Show both videos in split view':'Show focused video'}
              aria-pressed={videoLayout==='split'} title={videoLayout==='focus'?'Split view':'Focus view'}
              className="p-2 rounded-lg bg-[#202C33]/90 border border-[#2A3942] text-[#E9EDEF] hover:bg-[#2A3942]">
              {videoLayout==='focus'?<LayoutGrid className="w-4 h-4"/>:<Focus className="w-4 h-4"/>}
            </button>
          )}
          {videoStage && hasRemoteVideoTrack && (
            <button
              onClick={() => void handlePictureInPicture()}
              aria-label="Picture in picture"
              className="inline-flex p-2 rounded-lg bg-[#202C33]/90 border border-[#2A3942] text-[#E9EDEF] hover:bg-[#2A3942] transition-colors"
            >
              <PictureInPicture2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Optional SAS & Cipher Verification Popover */}
      {showSasInfo && (
        <div className="absolute top-16 right-2 sm:right-5 z-30 w-[min(20rem,calc(100%-1rem))] max-w-[calc(100%-1rem)] bg-[#111B21] border border-[#2A3942] rounded-xl p-4 shadow-2xl space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#E9EDEF]">Call Security Verification</span>
            <span className="text-xs font-mono text-[#00A884]">{call.sasCode}</span>
          </div>
          <p className="text-xs text-[#8696A0] leading-relaxed">
            Compare this 8-character Short Authentication String with {call.peerName} verbally to
            confirm there is no man-in-the-middle interception.
          </p>
          <div className="pt-2 border-t border-[#2A3942] text-xs space-y-1 text-[#8696A0]">
            <div className="flex flex-wrap justify-between gap-1">
              <span>Media Cipher</span>
              <span className="font-mono text-[#E9EDEF]">{call.frameCipherMode}</span>
            </div>
            {callStats.bitrateKbps !== null && (
              <div className="flex justify-between">
                <span>Stream Bitrate</span>
                <span className="font-mono tabular-nums text-[#E9EDEF]">
                  {callStats.bitrateKbps} kbps
                </span>
              </div>
            )}
            {callStats.resolution && (
              <div className="flex justify-between">
                <span>Video Resolution</span>
                <span className="font-mono tabular-nums text-[#E9EDEF]">{callStats.resolution}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {call.status==='connected' && (
        <div className="relative z-10 px-2 sm:px-5 pb-2">
          <button type="button" className="paksap-call-network" data-quality={connectionQuality}
            onClick={()=>setShowNetworkDetails(v=>!v)} aria-expanded={showNetworkDetails} aria-label={networkLabel+'; show connection details'}>
            <span className="paksap-call-network-status"><Signal className="w-4 h-4 shrink-0" />{networkLabel}</span>
            <span className="paksap-call-network-rates"><span>↑ {formatCallRate(callStats.bitrateKbps)}</span><span>↓ {formatCallRate(callStats.receiveKbps)}</span></span>
          </button>
          {showNetworkDetails&&(
            <div className="paksap-call-network-details">
              <span>Estimated upload capacity <b>{formatCallRate(callStats.availableKbps)}</b></span>
              <span>Latency <b>{callStats.rttMs===null?'—':callStats.rttMs+' ms'}</b></span>
              <span>Packet loss <b>{callStats.lossPercent===null?'—':callStats.lossPercent+'%'}</b></span>
              {videoStage&&<><span>Your video <b>{callStats.resolution||'—'}</b></span><span>Incoming video <b>{callStats.remoteResolution||'—'}</b></span></>}
              <p>Live call traffic and estimated capacity, not a full internet speed test.</p>
            </div>
          )}
        </div>
      )}

      {reconnectNotice&&<p role="status" className="paksap-reconnect-notice text-center text-xs py-2 px-3 bg-[var(--ps-control)] text-[var(--ps-warning)]">{reconnectNotice} Your call is still open.</p>}
      {/* Main Stage: Video Stream or Acoustic Voice Stage */}
      <div className="paksap-call-main-stage relative flex-1 min-h-0 flex items-center justify-center overflow-hidden">
        {videoStage&&<button type="button" aria-label={expandedVideo?'Exit full screen video':'Full screen video'} title={expandedVideo?'Exit full screen':'Full screen'} className="paksap-call-expand" onClick={()=>setExpandedVideo(v=>!v)}>{expandedVideo?<Minimize2 size={18}/>:<Maximize2 size={18}/>}</button>}
        {videoStage ? (
          <div className="paksap-video-stage" data-layout={videoLayout} data-focus={focusedVideo}>
            <button type="button" className="paksap-video-tile" data-video-tile="remote"
              aria-label={videoLayout==='focus'&&focusedVideo==='remote'?'Swap to your video':'Enlarge other participant'} onClick={()=>selectVideo('remote')}>
              {hasRemoteVideoTrack?<video ref={remoteVideoRef} autoPlay playsInline muted
                className="paksap-call-video" />:(
                <div className="paksap-video-placeholder">
                  <div className="paksap-video-avatar">{call.peerPhoto?<img src={call.peerPhoto} alt="" referrerPolicy="no-referrer"/>:<MonogramAvatar name={call.peerName}/>}</div>
                  <span>{call.status==='connected'?'Waiting for video':call.status==='calling'?'Ringing…':'Connecting…'}</span>
                </div>
              )}
              <span className="paksap-video-label">{call.peerName}</span>
            </button>
            <button type="button" className="paksap-video-tile" data-video-tile="local"
              aria-label={videoLayout==='focus'&&focusedVideo==='local'?'Swap to other participant':'Enlarge your video'} onClick={()=>selectVideo('local')}>
              {hasLocalVideoTrack?<video ref={localVideoRef} autoPlay playsInline muted
                className={`paksap-call-video ${call.isScreenSharing||currentFacing==='environment'?'':'-scale-x-100'}`} />:(
                <div className="paksap-video-placeholder"><VideoOff className="w-7 h-7"/><span>Camera off</span></div>
              )}
              <span className="paksap-video-label">You</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center text-center space-y-4 px-4 max-w-full min-w-0">
            <div className="relative">
              <div className="w-32 h-32 rounded-full bg-[#202C33] border border-[#2A3942] overflow-hidden flex items-center justify-center text-4xl font-semibold text-[#E9EDEF]">
                {call.peerPhoto ? (
                  <img
                    src={call.peerPhoto}
                    alt={call.peerName}
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <MonogramAvatar name={call.peerName}/>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <h3 className="text-xl sm:text-2xl font-semibold text-[#E9EDEF] break-words [overflow-wrap:anywhere]">{call.peerName}</h3>
              <p className="text-sm text-[#8696A0]">
                {call.status === 'calling'
                  ? 'Ringing…'
                  : call.status === 'connecting'
                  ? 'Connecting…'
                  : isVideo
                  ? 'Waiting for video…'
                  : 'End-to-end encrypted voice channel'}
              </p>
            </div>

            {/* Real-time Audio Waveform Bars */}
            <div className="flex items-end justify-center gap-1.5 h-12" aria-label="Voice signal meter">
              {audioLevels.map((h, i) => (
                <div
                  key={i}
                  style={{ height: `${h}px` }}
                  className="w-1.5 rounded-full bg-[#00A884] transition-[height] duration-75"
                />
              ))}
            </div>

            <div className="text-xs text-[#8696A0] font-mono">
              {call.frameCipherMode}
            </div>
          </div>
        )}


      </div>

      {/* Bottom Call Controls Bar */}
      <footer className="relative z-20 px-2 sm:px-6 py-3 bg-gradient-to-t from-black/90 via-black/70 to-transparent flex flex-col items-center justify-center gap-2">
        {cameraNotice&&<p role="status" className="max-w-sm text-center text-xs text-[#E9EDEF] rounded-xl bg-[#202C33] px-3 py-2">{cameraNotice}</p>}
        {(screenShareFeedback||screenShareNotice)&&<p role="status" className="max-w-sm text-center text-xs text-[#E9EDEF] rounded-xl bg-[#202C33] px-3 py-2">{screenShareFeedback||screenShareNotice} {!screenCaptureAvailable&&<a href="/downloads.html" className="underline text-[var(--ps-accent)]"> Installation options</a>}</p>}
        <div className="flex flex-wrap justify-center max-w-full items-center gap-1 sm:gap-4 bg-[#111B21]/95 border border-[#2A3942] rounded-2xl px-2 sm:px-4 py-3">
          <button
            onClick={onToggleSpeaker}
            aria-label={call.isSpeakerMuted ? 'Unmute speaker' : 'Mute speaker'}
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${
              call.isSpeakerMuted
                ? 'bg-[#2A3942] text-[#EA4335]'
                : 'bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942]'
            }`}
          >
            {call.isSpeakerMuted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
          </button>

          {isVideo ? (
            <button
              onClick={onToggleCamera}
              disabled={call.isScreenSharing||screenSharePending||cameraSwitching}
              title={call.isScreenSharing?'Stop screen sharing to change camera':''}
              aria-label={call.isCameraOff ? 'Turn camera on' : 'Turn camera off'}
              className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${
                call.isCameraOff
                  ? 'bg-[#2A3942] text-[#EA4335]'
                  : 'bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942]'
              }`}
            >
              {call.isCameraOff ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
            </button>
          ) : (
            <button
              onClick={onUpgradeToVideo}
              aria-label="Switch to video call"
              className="min-w-[44px] min-h-[44px] px-3 flex items-center justify-center gap-1.5 rounded-xl bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942] transition-colors text-xs font-medium whitespace-nowrap"
            >
              <Video className="w-4 h-4 text-[#00A884]" />
              <span className="hidden sm:inline">Video</span>
            </button>
          )}

          {isVideo&&onSwitchCamera&&<button type="button" onClick={onSwitchCamera}
            aria-label={'Switch to '+cameraTarget+' camera'} title={call.isScreenSharing?'Stop screen sharing before switching camera':call.isCameraOff?'Turn the camera on first':'Switch to '+cameraTarget+' camera'}
            disabled={cameraSwitching||screenSharePending||call.isScreenSharing||call.isCameraOff||!hasLocalVideoTrack||call.status!=='connected'}
            className="min-w-[44px] min-h-[44px] px-2 flex items-center justify-center gap-1 rounded-xl bg-[var(--ps-control)] text-[var(--ps-accent)] hover:bg-[var(--ps-raised)] disabled:opacity-40">
            <SwitchCamera size={21}/><span className="text-[11px] font-semibold">{cameraSwitching?'Switching…':cameraTarget==='back'?'Back':'Front'}</span>
          </button>}

          <button
            onClick={()=>{
              if(cameraSwitching||screenSharePending)return;
              if(screenCaptureKind()==='unavailable'&&!call.isScreenSharing){setScreenShareNotice(screenCaptureHelp());return;}
              if(call.status!=='connected'){setScreenShareNotice('Wait for the call to connect first.');return;}
              setScreenShareNotice('');onToggleScreenShare();
            }}
            disabled={screenSharePending||cameraSwitching}
            title={screenCaptureAvailable?'Share screen':'See screen-sharing options for this device'}
            aria-label={call.isScreenSharing ? 'Stop screen sharing' : screenSharePending?'Requesting screen sharing':'Share screen'}
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${
              call.isScreenSharing
                ? 'bg-[#00A884] text-[#0B141A]'
                : 'bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942]'
            }`}
          >
            <MonitorUp className="w-5 h-5" />
          </button>

          <button
            onClick={onToggleMic}
            aria-label={call.isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${
              call.isMicMuted
                ? 'bg-[#EA4335]/20 text-[#EA4335]'
                : 'bg-[#202C33] text-[#E9EDEF] hover:bg-[#2A3942]'
            }`}
          >
            {call.isMicMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>

          <button
            onClick={onHangup}
            data-paksap-action="end-call" aria-label="End call"
            className="min-w-[56px] min-h-[44px] px-5 flex items-center justify-center rounded-xl bg-[#EA4335] text-white hover:bg-red-600 transition-colors"
          >
            <PhoneOff className="w-5 h-5" />
          </button>
        </div>
      </footer>
    </div></>
  );
};
