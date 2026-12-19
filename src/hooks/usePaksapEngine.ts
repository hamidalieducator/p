import { forgetOfflineLinked, rememberOfflineLinked, restoreOfflineLinked } from '../services/offlineLinkedSession';
import {isReelAuthorReady,reelKey,isStatusCategory,validReelDuration,type ReelDescriptor,type ReelAuthor,type ReelTransferTarget} from '../services/reels';
import {isStatusSourceManifest,statusSourceConversation} from '../services/statusFiles';
import {SOCIAL_PREFIX,SOCIAL_ENVELOPE_TTL,parseSocialPacket,socialBinding,isStatusPacket,type PublicStatusAuthor,type SocialPacket,type StatusPolicy} from '../services/socialProtocol';
import {startOngoingCall,stopOngoingCall} from '../services/ongoingCall';
import {contactPicturePatch,type ContactPictureMode} from '../services/contactPictures';
import {evaluateMessageSafety,safetyNotice,isPendingContact,acceptsUntrustedPacket,changeContactInbox} from '../services/messageSafety';
import {MessageSendQueue} from '../services/messageSendQueue';
import {validRetentionSeconds,retentionMetadata,retentionBinding,validRetention,shouldBurn,burnMatches,burnedMessage} from '../services/messageRetention';
import {MESSAGE_CONTROL_PREFIX,parseMessageControl,matchesTextTarget,mayAcceptEdit,validMessageReaction,applyMessageReaction,type MessageControl} from '../services/messageActions';
import {
  generateEphemeralCallKey,
  signCallPayload,
  deriveCallSessionSecrets
} from '../crypto/paksapCallCrypto';
import {PROFILE_MEDIA_PREFIX,parseProfileMedia,validProfilePicture,type ProfileMedia} from '../services/profileMedia';
import { notifyDevice, clearCallNotification, configureBackgroundCalls, backgroundPushStatus, disableBackgroundCalls, deviceNotificationsEnabled, updateNotificationMutes } from '../services/deviceNotifications';
import { HD_CAMERA, EMPTY_CALL_STATS, configureVideoQuality, summarizeCallStats, type CallStats, type CallStatsHistory } from '../services/callQuality';
import {changeCamera,cameraFacingOf,oppositeFacing,type CameraFacing} from '../services/cameraSwitch';
import {requestScreenCapture,stopScreenCapture,screenCaptureKind,screenCaptureHelp} from '../services/screenCapture';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActiveCallSession,
  BlockedEntry,
  CallPrivacyScope,
  CallRecord,
  ContactEntry,
  DecryptedMessage,
  EncryptedMessageEnvelope,
  LinkedDeviceInfo,
  LinkedPcSessionState,
  PairingInspectPayload,
  PresenceState,
  PrivacyScope,
  UserPrivateSettings,
  UserPublicProfile,
} from '../types/paksap';
import {
  computeSafetyNumber,
  decryptLinkedWorkspaceSnapshot,
  decryptMessageEnvelope,
  detectClientDeviceInfo,
  DeviceIdentityBundle,
  encryptLinkedWorkspaceSnapshot,
  encryptMessageForPeer,
  getOrCreateIdentityBundle,
  generateIdentityBundle,
  getOrCreatePrimaryDeviceId,
  StoredIdentityBundle,
  unwrapDeviceKeyBundleOnPc,
  wrapDeviceKeyBundleForPc,
} from '../crypto/paksapCrypto';
import {
  generateDeterministicPaksapCode,
  getDeterministicConvId,
} from '../services/paksapPrivacy';
import type { PcPairedPollPayload } from '../components/AuthGate';
import { createEncryptedFileManifest, encryptFileChunk, encodeEncryptedChunk, storeEncryptedFileChunk, readEncryptedFileChunk, receivedFilePrefix, downloadEncryptedFile, clearLocalFiles, deleteEncryptedFile, isValidFileManifest, verifyEncryptedFileChunk, freezeFileManifest, fileChunkSize, MAX_FILE_CHUNKS, LEGACY_MAX_FILE_BYTES, type PaksapFileManifest } from '../services/paksapFileTransfer';
import {prepareLocalFileDownload} from '../services/localFileDownload';
import { P2PDataChannelTransport, type P2PIncomingSignal } from '../services/p2pDataChannel';
import { readLocalMessages, saveLocalMessage, clearLocalHistory, deleteLocalMessage, mutateLocalMessage } from '../services/localEncryptedHistory';

import {isVoiceRecallPacket,signVoiceRecall,verifyVoiceRecall} from '../services/voiceRecall';
import { canRelayDeviceMessage, canRelayEnvelope, LIVE_MAX_FILE_CHUNKS, LIVE_SOCKET_BUFFER_BYTES } from '../services/liveDelivery';

const ECHO_BOT_UID = 'echo_vault_bot';
const ECHO_BOT_CODE = 'PK-ECH001';
const ECHO_BOT_PHOTO = '/src/assets/images/avatar_echo_verify_1797318818043.jpg';

import { OwnedUser, isOwnedUser, restoreOwnedUser, authenticateOwned, logoutOwned, checkOwnedSession, getOwnedProfile, AccountHttpError, readOfflineAccount, rememberOfflineAccount, forgetOfflineAccount, isAccountConnectivityError, getOwnedDeviceAvailability, publishOwnedProfile,
  updateOwnedProfile, syncDeviceRouting, signOwnedSocketChallenge, lookupOwnedPeer, loadOwnedIdentity, saveOwnedIdentity, recoverOwnedIdentity, loadPendingRecovery, savePendingRecovery, clearPendingRecovery, loadOwnedWorkspace, mutateOwnedWorkspace, type OwnedWorkspace, type WorkspaceOwner } from '../services/ownedAccountClient';
import {getConversationRetention,setConversationRetention,publishBurnNotice,getBurnNotices} from '../services/ownedAccountClient';
import {GROUP_UPDATE_PREFIX,groupTicketPayload,receiveGroupUpdate,type ManagedGroup,type GroupUpdate} from '../services/managedGroups';
import { isPendingDelivery, applyDeliveryReceipt, completeQueuedFile, type PaksapLocalMessage } from '../services/deviceOutbox';

type PaksapP2PPacket =
  | { kind: 'paksap:message:v1'; envelope: EncryptedMessageEnvelope }
  | { kind: 'paksap:receipt:v1'; messageId: string; status: 'delivered' | 'read' }
  | { kind: 'paksap:file-chunk:v1'; conversationId: string; senderUid: string; recipientUid: string; fileId: string; index: number; chunkCount: number; data: string }
  | { kind: 'paksap:file-ack:v1'; fileId: string; index: number }
  | {kind:'paksap:file-resume:v1';fileId:string;requestId:string;chunkCount:number}
  | {kind:'paksap:file-resume-state:v1';fileId:string;requestId:string;next:number};

function isP2PEnvelope(value: unknown): value is EncryptedMessageEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && v.id.length > 0 && v.id.length <= 160 &&
    typeof v.senderUid === 'string' && v.senderUid.length > 0 &&
    typeof v.recipientUid === 'string' && v.recipientUid.length > 0 &&
    typeof v.ciphertext === 'string' && v.ciphertext.length > 0 &&
    typeof v.iv === 'string' && typeof v.ephemeralPub === 'string' &&
    typeof v.signature === 'string' && Number.isSafeInteger(v.ratchetCounter) &&
    Number.isFinite(v.createdAtMs) && Number.isFinite(v.expiresAtMs) &&
    validRetention(v as unknown as EncryptedMessageEnvelope) &&
    ['text', 'voice_note', 'file', 'call_event', 'key_notice', 'group_update', 'profile_media', 'message_control', 'social_update', 'status_update'].includes(String(v.msgType)) &&
    ['sent', 'delivered', 'read'].includes(String(v.status));
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export function usePaksapEngine() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<OwnedUser | null>(null);
  const ownedUserRef = useRef<OwnedUser | null>(null);
  const authAttemptRef=useRef(0);
  const ownedWorkspaceRef = useRef<OwnedWorkspace | null>(null);
  const [authError, setAuthError] = useState('');
  const [recoveryOwnerId,setRecoveryOwnerId]=useState<string|undefined>();
  const [recoveryFingerprint,setRecoveryFingerprint]=useState<string|undefined>();
  const [signingIn, setSigningIn] = useState(false);

  const [identityBundle, setIdentityBundle] = useState<StoredIdentityBundle | null>(null);
  const [echoBundle, setEchoBundle] = useState<StoredIdentityBundle | null>(null);

  // Linked Devices & QR PC Session State (PC session tokens stay strictly in JS memory)
  const [primaryDeviceId, setPrimaryDeviceId] = useState<string | null>(null);
  const [linkedDevices, setLinkedDevices] = useState<LinkedDeviceInfo[]>([]);
  const [linkedPcSession, setLinkedPcSession] = useState<LinkedPcSessionState | null>(null);
  const [pcDeviceIdentity, setPcDeviceIdentity] = useState<DeviceIdentityBundle | null>(null);

  const [profile, setProfile] = useState<UserPublicProfile | null>(null);
  const [statusConnectionEpoch,setStatusConnectionEpoch]=useState(0);
  const [statusDiscovery,setStatusDiscovery]=useState<{authors:PublicStatusAuthor[];nextOffset:number|null;serial:number}>({authors:[],nextOffset:null,serial:0});
  const [reelDiscovery,setReelDiscovery]=useState<{authors:ReelAuthor[];nextOffset:number|null;serial:number}>({authors:[],nextOffset:null,serial:0});
  const reelSearch=useRef({query:'',category:''});
  const reelConnectedAt=useRef(0),reelWatching=useRef(false);
  const reelIncomingRef=useRef<((owner:string,peer:string,fileId:string)=>ReelTransferTarget|undefined)|null>(null);
  const registerIncomingReelFile=useCallback((resolve:(owner:string,peer:string,fileId:string)=>ReelTransferTarget|undefined)=>{reelIncomingRef.current=resolve;return()=>{if(reelIncomingRef.current===resolve)reelIncomingRef.current=null;};},[]);
  const statusDirectory=useRef(new Map<string,Pick<UserPublicProfile,'uid'|'displayName'|'identityKeyPub'|'ecdhKeyPub'|'keyFingerprint'>>());
  const socialListeners=useRef(new Set<(owner:string,peer:string,packet:SocialPacket,name?:string)=>void>());
  const subscribeSocial=useCallback((listener:(owner:string,peer:string,packet:SocialPacket,name?:string)=>void)=>{socialListeners.current.add(listener);return ()=>{socialListeners.current.delete(listener);};},[]);
  const incomingStatusFileRef=useRef<((owner:string,peer:string,fileId:string)=>PaksapFileManifest|undefined)|null>(null);
  const registerIncomingStatusFile=useCallback((resolve:(owner:string,peer:string,fileId:string)=>PaksapFileManifest|undefined)=>{incomingStatusFileRef.current=resolve;return ()=>{if(incomingStatusFileRef.current===resolve)incomingStatusFileRef.current=null;};},[]);
  const [privateSettings, setPrivateSettings] = useState<UserPrivateSettings | null>(null);
  const [isAppLocked, setIsAppLocked] = useState(false);

  const [contacts, setContacts] = useState<ContactEntry[]>([]);
  const [localProfileMedia,setLocalProfileMedia]=useState<{uid:string;media:ProfileMedia}|null>(null);
  const [peerProfiles, setPeerProfiles] = useState<Record<string, UserPublicProfile>>({});
  const [blockedList, setBlockedList] = useState<BlockedEntry[]>([]);
  const [callHistory, setCallHistory] = useState<CallRecord[]>([]);
  const [presenceMap, setPresenceMap] = useState<Record<string, PresenceState>>({});
  const [p2pConnectionMap, setP2pConnectionMap] = useState<Record<string, string>>({});

  const [activePeerUid, setActivePeerUid] = useState<string>(ECHO_BOT_UID);
  const [disappearingSeconds, setDisappearingSeconds] = useState<number>(0);
  const [messages, setMessages] = useState<DecryptedMessage[]>([]);
  const [unreadByPeer,setUnreadByPeer]=useState<Record<string,number>>({});
  const [lastAlert,setLastAlert]=useState<{peerUid:string;id:string}|null>(null);
  const viewedPeerRef=useRef('');
  const viewSessionRef=useRef(crypto.randomUUID());
  const burnViewedRef=useRef<(peer:string, staleOnly?:boolean)=>void>(()=>{});
  const sendControlRef=useRef<(control:MessageControl,peer:string)=>Promise<{ok:boolean;error?:string}>>(async()=>({ok:false,error:'Chat not ready.'}));
  const markViewedRef=useRef<(peer:string)=>void>(()=>{});
  const settingsRef=useRef<UserPrivateSettings|null>(null);
  settingsRef.current=privateSettings;
  const setViewedPeer=useCallback((peer:string)=>{
    const previous=viewedPeerRef.current;
    viewedPeerRef.current=peer;
    if(previous&&previous!==peer)burnViewedRef.current(previous);
    if(peer)markViewedRef.current(peer);
    if(peer)setUnreadByPeer(previous=>{if(!previous[peer])return previous;const next={...previous};delete next[peer];return next;});
  },[]);
  const dismissAlert=useCallback(()=>setLastAlert(null),[]);

  const [echoMessages, setEchoMessagesState] = useState<DecryptedMessage[]>([]);
  const echoMessagesRef=useRef<DecryptedMessage[]>([]);
  const setEchoMessages=(next:DecryptedMessage[])=>{echoMessagesRef.current=next;setEchoMessagesState(next);};
  const echoLoadRef=useRef<{owner:string;ready:Promise<void>}|null>(null);
  const sendQueueRef=useRef(new MessageSendQueue());
  const ratchetCounterRef=useRef(1);
  const messageTimeRef=useRef(0);
  const nextMessageTime=()=>{messageTimeRef.current=Math.max(Date.now(),messageTimeRef.current+1);return messageTimeRef.current;};
  const reserveRatchet=(count=1)=>{const next=ratchetCounterRef.current+1;ratchetCounterRef.current+=count;return next;};
  const sendSessionRef=useRef<{owner:string|null;identity:StoredIdentityBundle|null;locked:boolean;generation:number}>({owner:null,identity:null,locked:false,generation:0});
  const [safetyNumber, setSafetyNumber] = useState<string>('');

  const activeUid = firebaseUser?.uid || linkedPcSession?.uid || null;
  const activeIdentity: StoredIdentityBundle | null = identityBundle || pcDeviceIdentity;
  const isLinkedPcSession = Boolean(!firebaseUser && linkedPcSession);
  if(sendSessionRef.current.owner!==activeUid||sendSessionRef.current.identity!==activeIdentity||sendSessionRef.current.locked!==isAppLocked){
    sendSessionRef.current={owner:activeUid,identity:activeIdentity,locked:isAppLocked,generation:sendSessionRef.current.generation+1};
  }

  useEffect(() => { activeUidRef.current = activeUid; setRecoveryOwnerId(undefined);setRecoveryFingerprint(undefined); deletedPeerRef.current.clear(); outboxAttemptRef.current.clear();setUnreadByPeer({});setLastAlert(null); }, [activeUid]);
  useEffect(() => { activeIdentityRef.current = activeIdentity; }, [activeIdentity]);
  useEffect(() => { peerProfilesRef.current = peerProfiles; }, [peerProfiles]);
  useEffect(() => { profileRef.current = profile; }, [profile]);
  useEffect(() => { contactsRef.current = contacts;updateNotificationMutes(contacts.filter(c=>c.isMuted||c.inbox==='spam').map(c=>c.contactUid)); }, [contacts]);
  useEffect(() => { activePeerUidRef.current = activePeerUid; }, [activePeerUid]);
  useEffect(() => { blockedUidSetRef.current = new Set([...blockedList.map((item) => item.blockedUid),...(ownedWorkspaceRef.current?.ignoredContacts||[])]); }, [blockedList]);

  // WebRTC & Call State
  const [activeCall, setActiveCall] = useState<ActiveCallSession | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [cameraFacing,setCameraFacing]=useState<CameraFacing>('user');
  const [cameraSwitching,setCameraSwitching]=useState(false);
  const [cameraNotice,setCameraNotice]=useState('');
  const cameraOperation=useRef<symbol|null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [callStats, setCallStats] = useState<CallStats>(EMPTY_CALL_STATS);
  const nativeCallId=activeCall&&activeCall.status!=='ringing'&&activeCall.status!=='idle'&&localStream?activeCall.callId:'';
  const nativeCallVideo=!!activeCall&&(activeCall.mediaType==='video'||activeCall.isScreenSharing);
  const nativeCallCamera=!!localStream?.getVideoTracks().length&&!activeCall?.isScreenSharing;
  const nativeCallMic=!!localStream?.getAudioTracks().length;
  useEffect(()=>{
    if(!nativeCallId)return;
    return()=>stopOngoingCall(nativeCallId);
  },[nativeCallId]);
  useEffect(()=>{
    if(!nativeCallId)return;
    const keep=()=>{if(document.visibilityState==='visible')startOngoingCall(nativeCallId,nativeCallVideo,nativeCallCamera,nativeCallMic);};
    keep();window.addEventListener('focus',keep);document.addEventListener('visibilitychange',keep);
    return()=>{window.removeEventListener('focus',keep);document.removeEventListener('visibilitychange',keep);};
  },[nativeCallId,nativeCallVideo,nativeCallCamera,nativeCallMic]);


  useEffect(()=>{
    if(activeCall?.direction==='incoming'&&activeCall.status==='ringing'){void notifyDevice('call');return ()=>{void clearCallNotification();};}
  },[activeCall?.callId,activeCall?.direction,activeCall?.status]);
  const wsRef = useRef<WebSocket | null>(null);
  const p2pTransportRef = useRef<P2PDataChannelTransport | null>(null);
  const p2pInboundQueueRef = useRef<Promise<void>>(Promise.resolve());
  const onlinePeersRef=useRef(new Set<string>());
  const outboxBusyRef = useRef(new Set<string>());
  const outboxAttemptRef = useRef(new Map<string, number>());
  const groupListenersRef=useRef(new Set<(message:Record<string,unknown>)=>void>());
  const subscribeGroupEvents=useCallback((listener:(message:Record<string,unknown>)=>void)=>{
    groupListenersRef.current.add(listener);
    return ()=>{groupListenersRef.current.delete(listener);};
  },[]);
  const sendGroupSignal=useCallback((message:Record<string,unknown>)=>{
    const socket=wsRef.current;
    if(!socket||socket.readyState!==WebSocket.OPEN||registeredWsRef.current!==socket)return false;
    socket.send(JSON.stringify(message));return true;
  },[]);
  const groupIceServers=useCallback(()=>iceServersRef.current,[]);
  const registeredWsRef = useRef<WebSocket | null>(null);
  const ownedSocketChallengeRef = useRef<{socket:WebSocket;nonce:string}|null>(null);
  const flushOutboxRef = useRef<() => void>(() => {});
  const deletedPeerRef = useRef(new Set<string>());
  // A bounded, short-lived cache avoids decrypting an entire conversation's
  // history for every large-file chunk. Only persisted, signed descriptors enter it.
  const incomingFileManifestsRef=useRef(new Map<string,{manifest:PaksapFileManifest;expiresAtMs:number;validUntil:number}>());
  const fileReceiveGenerationRef=useRef(0);
  useEffect(()=>{incomingFileManifestsRef.current.clear();fileReceiveGenerationRef.current++;},[activeUid]);
  const fileResumeRef=useRef(new Map<string,{peer:string;fileId:string;resolve:(next:number)=>void}>());
  const pendingFileAcksRef = useRef(new Map<string, { resolve: () => void; reject: (error: Error) => void; timer: number }>());
  const rejectPendingFileAcks = (reason: string) => {
    for (const pending of pendingFileAcksRef.current.values()) { window.clearTimeout(pending.timer); pending.reject(new Error(reason)); }
    pendingFileAcksRef.current.clear();
  };
  const activeUidRef = useRef<string | null>(null);
  useEffect(()=>{statusDirectory.current.clear();setStatusDiscovery({authors:[],nextOffset:null,serial:0});reelWatching.current=false;reelConnectedAt.current=0;setReelDiscovery({authors:[],nextOffset:null,serial:0});},[activeUid]);
  const activeIdentityRef = useRef<StoredIdentityBundle | null>(null);
  const peerProfilesRef = useRef<Record<string, UserPublicProfile>>({});
  const profileRef = useRef<UserPublicProfile | null>(null);
  const contactsRef = useRef<ContactEntry[]>([]);
  const activePeerUidRef = useRef<string>(ECHO_BOT_UID);
  const blockedUidSetRef = useRef<Set<string>>(new Set());
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const loopbackPcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenShareBusyRef=useRef(false);
  const screenCaptureAbortRef=useRef<AbortController|null>(null);
  const [screenSharePending,setScreenSharePending]=useState(false);
  const [screenShareNotice,setScreenShareNotice]=useState('');
  const callEphPrivRef = useRef<CryptoKey | null>(null);
  const callFrameKeyRef = useRef<Uint8Array | null>(null);
  const activeCallRef = useRef<ActiveCallSession | null>(null);
  const ringtoneTimerRef = useRef<number | null>(null);
  const iceServersRef = useRef<RTCIceServer[]>(DEFAULT_ICE_SERVERS);
  const roomPeerIdRef = useRef<string>('');
  const roomTargetPeerIdRef = useRef<string>('');
  const pendingIceCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const pendingIceCallIdRef = useRef<string>('');
  const pendingIcePeerRef=useRef('');
  const acceptingCallRef=useRef('');
  const processingAnswerRef=useRef<RTCPeerConnection|null>(null);
  const resumeCallRef=useRef<{callId:string;peerUid:string;key:string}|null>(null);
  const endedCallRef=useRef<{callId:string;peerUid:string;key:string}|null>(null);
  const restartCallRef=useRef<(force?:boolean)=>void>(()=>{});
  const restartBusy=useRef(false),lastRestart=useRef(0);
  const [callReconnectNotice,setCallReconnectNotice]=useState('');
  const [callConnectionEpoch,setCallConnectionEpoch]=useState(0);

  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  // Guests use public STUN; authenticated users can obtain scoped TURN credentials.
  useEffect(() => {
    let cancelled = false;
    iceServersRef.current = DEFAULT_ICE_SERVERS;
    p2pTransportRef.current?.setIceServers(DEFAULT_ICE_SERVERS);
    const refresh = async () => {
      try {
        const token = firebaseUser ? await firebaseUser.getIdToken() : linkedPcSession?.pcSessionToken;
        const response = await fetch('/api/ice-servers', {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          cache: 'no-store',
        });
        if (!response.ok || cancelled) return;
        const data = await response.json();
        if (!cancelled && Array.isArray(data?.iceServers) && data.iceServers.length > 0) {
          iceServersRef.current = data.iceServers;
          p2pTransportRef.current?.setIceServers(data.iceServers);
        }
      } catch { /* Public STUN remains available. */ }
    };
    void refresh();
    const timer = window.setInterval(refresh, 15 * 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [firebaseUser, linkedPcSession?.pcSessionToken]);

  // Initialize Echo Vault real WebCrypto identity bundle
  useEffect(() => {
    void getOrCreateIdentityBundle('paksap_echo_vault_key').then(setEchoBundle);
  }, []);

  // Stop ringtone helper
  const stopRingtone = useCallback(() => {
    if (ringtoneTimerRef.current !== null) {
      window.clearInterval(ringtoneTimerRef.current);
      ringtoneTimerRef.current = null;
    }
  }, []);

  const startRingtone = useCallback(
    (mode: 'incoming' | 'outgoing') => {
      stopRingtone();
      const playTone = () => {
        try {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(mode === 'incoming' ? 587.33 : 440, ctx.currentTime);
          gain.gain.setValueAtTime(0.03, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.45);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start();
          osc.stop(ctx.currentTime + 0.45);
          setTimeout(() => void ctx.close().catch(() => {}), 550);
        } catch {
          // Audio autoplay might be blocked prior to gesture
        }
      };
      playTone();
      ringtoneTimerRef.current = window.setInterval(playTone, mode === 'incoming' ? 1800 : 2400);
    },
    [stopRingtone]
  );

  // Clean up WebRTC connections & media tracks
  const cleanupCallMedia = useCallback(() => {
    stopRingtone();resumeCallRef.current=null;restartBusy.current=false;lastRestart.current=0;setCallReconnectNotice('');
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (loopbackPcRef.current) {
      loopbackPcRef.current.close();
      loopbackPcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    const screen=screenStreamRef.current;screenStreamRef.current=null;
    stopScreenCapture(screen);screenCaptureAbortRef.current?.abort();screenCaptureAbortRef.current=null;
    screenShareBusyRef.current=false;setScreenSharePending(false);setScreenShareNotice('');
    pendingIceCandidatesRef.current = [];
    pendingIceCallIdRef.current = '';
    pendingIcePeerRef.current='';
    processingAnswerRef.current=null;acceptingCallRef.current='';
    callEphPrivRef.current = null;
    callFrameKeyRef.current = null;
    roomTargetPeerIdRef.current = '';
    cameraOperation.current=null;setCameraSwitching(false);setCameraFacing('user');setCameraNotice('');
    setLocalStream(null);
    setRemoteStream(null);
    setCallStats(EMPTY_CALL_STATS);
  }, [stopRingtone]);

  const offlineProfileRef=useRef<string|null>(null);
  const invalidateOwnedSession = useCallback((user:OwnedUser,message:string)=>{
    // A response from an older tab/request must not sign out a newer account.
    if(ownedUserRef.current!==user)return;
    user.deactivate();forgetOfflineAccount(user.uid);
    ownedUserRef.current=null;ownedWorkspaceRef.current=null;registeredWsRef.current=null;
    p2pTransportRef.current?.closeAll();cleanupCallMedia();setActiveCall(null);
    setFirebaseUser(null);setProfile(null);setIdentityBundle(null);setPrivateSettings(null);
    setContacts([]);setBlockedList([]);setMessages([]);setCallHistory([]);setPeerProfiles({});
    setLinkedDevices([]);setPrimaryDeviceId(null);setActivePeerUid(ECHO_BOT_UID);setIsAppLocked(false);
    setPresenceMap({});setP2pConnectionMap({});setRecoveryOwnerId(undefined);setAuthError(message);
    // Never erase IndexedDB or keys on remote logout.
  },[cleanupCallMedia]);

  // Only a verified 401/expiry signs the user out. Temporary network loss
  // must not destroy local access. This also monitors devices waiting for keys.
  useEffect(()=>{
    if(!isOwnedUser(firebaseUser))return;
    const user=firebaseUser;
    let stopped=false,checking=false;
    const check=async()=>{
      if(stopped||checking)return;checking=true;
      try{
        // Expiry is enforced locally even with no network connection.
        if(!navigator.onLine)return;
        if(!await checkOwnedSession(user)&&!stopped){invalidateOwnedSession(user,'This PAKSAP login expired or was signed out on another device. Sign in again.');return;}
        // Revalidate the previously saved identity on reconnection before
        // continuing with the server's authoritative public profile.
        if(offlineProfileRef.current===user.uid&&!stopped){
          const remote=await getOwnedProfile(user), bundle=await loadOwnedIdentity(user.uid);
          if(stopped||ownedUserRef.current!==user)return;
          if(!remote||!bundle||remote.identityKeyPub!==bundle.identitySignPub||remote.ecdhKeyPub!==bundle.ecdhPub){invalidateOwnedSession(user,'This account identity changed while offline. Sign in and verify the device again.');return;}
          offlineProfileRef.current=null;setProfile(remote);
          await rememberOfflineAccount(user,remote).catch(()=>{});
        }
      }
      catch(error){if(!stopped&&((error instanceof AccountHttpError&&[401,403].includes(error.status))||(error instanceof Error&&error.message.includes('session expired'))))invalidateOwnedSession(user,'This PAKSAP login expired. Connect to sign in again.');/* Other failures retry when connectivity returns. */}
      finally{checking=false;}
    };
    const timer=window.setInterval(()=>void check(),10000);
    const visible=()=>{if(document.visibilityState==='visible')void check();};
    window.addEventListener('online',check);document.addEventListener('visibilitychange',visible);
    return()=>{stopped=true;clearInterval(timer);window.removeEventListener('online',check);document.removeEventListener('visibilitychange',visible);};
  },[firebaseUser,invalidateOwnedSession]);

  // Only PAKSAP credentials are accepted. Always expose the manual form,
  // even when a saved session cannot be restored.
  useEffect(() => {
    let stopped=false;
    const attempt=authAttemptRef.current;
    const finish=()=>{clearTimeout(deadline);setAuthReady(true);};
    const deadline=window.setTimeout(()=>{
      if(stopped||authAttemptRef.current!==attempt)return;
      stopped=true;setAuthError('Could not connect to your saved account. Sign in again or retry. Your local data is unchanged.');finish();
    },18_000);
    void (async()=>{
      let user:OwnedUser|null=null;
      try{user=await restoreOwnedUser();}catch(error){if(!isAccountConnectivityError(error))throw error;}
      const linked=user?null:await restoreOfflineLinked();
      if(stopped||authAttemptRef.current!==attempt)return;
      if(user){forgetOfflineLinked();ownedUserRef.current=user;setFirebaseUser(user);}
      else if(linked){
        setPcDeviceIdentity(linked.identity);setProfile(linked.profile);setPrivateSettings(linked.settings);
        setContacts(linked.contacts);setBlockedList(linked.blocked);setCallHistory(linked.calls);
        setIsAppLocked(Boolean(linked.settings.appLockEnabled&&linked.settings.appLockPinHash));
        setLinkedPcSession(linked.session);
      }else if(!navigator.onLine)setAuthError('You are offline. Sign in to a saved local account or restore your encrypted backup. Your saved data stays on this device.');
      finish();
    })().catch(()=>{if(!stopped&&authAttemptRef.current===attempt){setAuthError('Unable to connect to your saved account. Try again when online. Local data is unchanged.');finish();}});
    return()=>{stopped=true;clearTimeout(deadline);};
  }, []);

  useEffect(()=>{
    if(!authReady||!firebaseUser||(profile&&privateSettings)||authError||signingIn)return;
    const timer=window.setTimeout(()=>setAuthError(previous=>previous||'The account is signed in but its encrypted workspace is taking too long to open. Reload PAKSAP or restore a verified backup. Your messages and keys have not been deleted.'),30_000);
    return()=>clearTimeout(timer);
  },[authReady,firebaseUser,profile,privateSettings,authError,signingIn]);

  const applyOwnedWorkspace = (workspace: OwnedWorkspace) => {
    ownedWorkspaceRef.current=workspace;
    setLocalProfileMedia(workspace.profileMedia?{uid:workspace.settings.ownerId,media:workspace.profileMedia}:null);
    deletedPeerRef.current=new Set(workspace.removedContacts||[]);
    contactsRef.current=workspace.contacts;
    settingsRef.current=workspace.settings;
    blockedUidSetRef.current=new Set([...workspace.blocked.map(b=>b.blockedUid),...(workspace.ignoredContacts||[])]);
    setContacts(workspace.contacts);
    setBlockedList(workspace.blocked);
    setCallHistory(workspace.calls);
    setPrivateSettings(workspace.settings);
  };

  const updateOwnedWorkspace = async (user:WorkspaceOwner, change:(workspace:OwnedWorkspace)=>OwnedWorkspace) => {
    const workspace=await mutateOwnedWorkspace(user,change);
    if(activeUidRef.current===user.uid)applyOwnedWorkspace(workspace);
    return workspace;
  };

  // New accounts: a minimal public directory plus encrypted local keys,
  // contacts, block lists, call records and preferences. Never use Firestore.
  useEffect(()=>{
    if(!authReady||!isOwnedUser(firebaseUser))return;
    const user=firebaseUser;
    let stopped=false;
    void (async()=>{
      try {
        let cached=false;
        let remote:UserPublicProfile|null;
        let bundle=await loadOwnedIdentity(user.uid);
        try{
          if(!navigator.onLine)throw new TypeError('Offline');
          remote=await getOwnedProfile(user);
        }catch(error){
          if(!isAccountConnectivityError(error))throw error;
          const saved=await readOfflineAccount(user.uid);
          if(!saved||!bundle||saved.profile.identityKeyPub!==bundle.identitySignPub||saved.profile.ecdhKeyPub!==bundle.ecdhPub)throw Error('Connect once to activate and verify this device. No local keys or messages have been deleted.');
          remote=saved.profile;cached=true;offlineProfileRef.current=user.uid;
        }
        const pending=await loadPendingRecovery(user.uid);
        if(remote&&pending&&pending.identitySignPub===remote.identityKeyPub&&pending.ecdhPub===remote.ecdhKeyPub){
          // Recover after a committed server change whose response was lost.
          if(!bundle||bundle.identitySignPub===pending.identitySignPub){await saveOwnedIdentity(user.uid,pending);bundle=pending;await clearPendingRecovery(user.uid);}
        }
        if(remote && (!bundle || bundle.identitySignPub!==remote.identityKeyPub || bundle.ecdhPub!==remote.ecdhKeyPub)){
          throw new Error('Your original account keys are missing. Restore your encrypted PAKSAP backup. This ID cannot be reassigned to new keys.');
        }
        if(!bundle||!remote)throw Error('Restore your original account backup. New keys cannot take over an assigned ID.');
        if(!cached&&ownedUserRef.current===user){offlineProfileRef.current=null;await rememberOfflineAccount(user,remote).catch(()=>{});}
        const workspace=await loadOwnedWorkspace(user);
        if(stopped||ownedUserRef.current!==user)return;
        setRecoveryOwnerId(undefined);setRecoveryFingerprint(undefined);setAuthError('');
        setIdentityBundle(bundle);
        setProfile(remote);
        applyOwnedWorkspace(workspace);
        if(workspace.settings.appLockEnabled&&workspace.settings.appLockPinHash)setIsAppLocked(true);
      }catch(error){
        if(!stopped&&error instanceof AccountHttpError&&[401,403].includes(error.status))invalidateOwnedSession(user,'This account is no longer authorized on this device. Sign in again.');
        else if(!stopped)setAuthError(error instanceof Error?error.message:'Cannot open this account.');
      }
    })();
    return()=>{stopped=true;};
  },[authReady,firebaseUser,invalidateOwnedSession]);

  // Clear the displayed workspace when there is no authenticated session.
  useEffect(()=>{
    if(authReady&&!firebaseUser&&!linkedPcSession){
      setProfile(null);setPrivateSettings(null);setIdentityBundle(null);setPrimaryDeviceId(null);setLinkedDevices([]);
      setContacts([]);setBlockedList([]);setCallHistory([]);ownedWorkspaceRef.current=null;
    }
  },[authReady,firebaseUser,linkedPcSession]);

  // Register primary device and sync the authoritative server device list.
  const refreshServerDevices = useCallback(async () => {
    try {
      let token = '';
      const headers: Record<string, string> = {};
      if (firebaseUser) {
        token = await firebaseUser.getIdToken();
        if (primaryDeviceId) headers['X-Paksap-Device-Id'] = primaryDeviceId;
      } else if (linkedPcSession) {
        token = linkedPcSession.pcSessionToken;
      } else {
        return;
      }
      headers.Authorization = `Bearer ${token}`;
      const resp = await fetch('/api/devices', { headers });
      if (resp.status === 401 && linkedPcSession) {
        forgetOfflineLinked();setLinkedPcSession(null);
        setPcDeviceIdentity(null);
        setProfile(null);
        setPrivateSettings(null);
        setAuthError('Linked PC session expired or revoked.');
        return;
      }
      if (!resp.ok) return;
      const data = (await resp.json()) as { devices?: LinkedDeviceInfo[] };
      if (Array.isArray(data.devices)) {
        setLinkedDevices(data.devices.sort(
          (a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.linkedAt - a.linkedAt
        ));
      }
    } catch {
      // Ignore transient refresh failure
    }
  }, [firebaseUser, linkedPcSession, primaryDeviceId]);

  useEffect(() => {
    if (!authReady || !firebaseUser || !identityBundle) return;
    const uid = firebaseUser.uid;
    const devId = getOrCreatePrimaryDeviceId(uid);
    setPrimaryDeviceId(devId);

    const info = detectClientDeviceInfo();
    const isMobileUa =
      typeof navigator !== 'undefined' && /Mobi|Android|iPhone/i.test(navigator.userAgent);
    const deviceType: LinkedDeviceInfo['deviceType'] = isMobileUa ? 'mobile' : 'desktop';
    const deviceName = isMobileUa ? `Mobile · ${info.browser}` : `Primary · ${info.deviceName}`;

    const syncPrimary = async () => {
      try {
        const idToken = await firebaseUser.getIdToken();
        await fetch('/api/devices/register-primary', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            deviceId: devId,
            deviceName,
            deviceType,
            browser: info.browser,
            deviceEcdhPub: identityBundle.ecdhPub,
            deviceSignPub: identityBundle.identitySignPub,
            deviceFingerprint: identityBundle.keyFingerprint,
          }),
        });

        await refreshServerDevices();
      } catch {
        // Non-blocking primary registration fallback
      }
    };

    if(navigator.onLine)void syncPrimary();
    window.addEventListener('online',syncPrimary);return()=>window.removeEventListener('online',syncPrimary);
  }, [authReady, firebaseUser, identityBundle, refreshServerDevices]);

  // Enforce PC session expiration cleanly
  useEffect(() => {
    if (!linkedPcSession) return;
    const msLeft = Math.max(0, linkedPcSession.sessionExpiresAt - Date.now());
    const expireTimer = window.setTimeout(() => {
      cleanupCallMedia();
      setActiveCall(null);
      forgetOfflineLinked();setLinkedPcSession(null);
      setPcDeviceIdentity(null);
      setProfile(null);
      setPrivateSettings(null);
      setContacts([]);
      setBlockedList([]);
      setCallHistory([]);
      setLinkedDevices([]);
      setAuthError('Your linked PC session expired. Scan a new QR code to reconnect.');
    }, msLeft);

    const heartbeat = async () => {
      if(!navigator.onLine)return;
      try {
        const resp = await fetch('/api/linked/session', {
          headers: { Authorization: `Bearer ${linkedPcSession.pcSessionToken}` },cache:'no-store',signal:AbortSignal.timeout(5000),
        });
        if (resp.status === 401) {
          cleanupCallMedia();
          setActiveCall(null);
          forgetOfflineLinked();setLinkedPcSession(null);
          setPcDeviceIdentity(null);
          setProfile(null);
          setPrivateSettings(null);
          setLinkedDevices([]);
          setAuthError('Your linked PC session expired or was removed.');
        }
      } catch {
        // Ignore transient network errors
      }
    };
    const heartbeatTimer=window.setInterval(heartbeat,30_000);
    window.addEventListener('online',heartbeat);
    return () => {
      window.clearTimeout(expireTimer);
      window.clearInterval(heartbeatTimer);window.removeEventListener('online',heartbeat);
    };
  }, [linkedPcSession, cleanupCallMedia]);

  useEffect(()=>{
    if(!isOwnedUser(firebaseUser)||activePeerUid===ECHO_BOT_UID)return;
    const user=firebaseUser;let cancelled=false;
    void lookupOwnedPeer(user,'uid',activePeerUid).then(peer=>{if(!cancelled&&ownedUserRef.current===user)setPeerProfiles(prev=>({...prev,[peer.uid]:peer}));}).catch(()=>{});
    return()=>{cancelled=true;};
  },[firebaseUser,activePeerUid]);

  // Merged contact list always includes Paksap Echo Vault for instant real E2EE & WebRTC verification
  const mergedContacts = useMemo<ContactEntry[]>(() => {
    const uid = activeUid || 'local';
    const echoContact: ContactEntry = {
      id: ECHO_BOT_UID,
      ownerId: uid,
      contactUid: ECHO_BOT_UID,
      alias: 'Paksap Echo Vault',
      paksapCode: ECHO_BOT_CODE,
      verifiedFingerprint: echoBundle?.keyFingerprint || '',
      isVerified: true,
      isMuted: false,
      isEchoBot: true,
      photoUrl: ECHO_BOT_PHOTO,
      about: 'End-to-end encrypted WebRTC & AES-256-GCM test line',
      ecdhKeyPub: echoBundle?.ecdhPub,
      identityKeyPub: echoBundle?.identitySignPub,
      privacyLastSeen: 'everyone',
      privacyPhoto: 'everyone',
      privacyAbout: 'everyone',
      privacyCalls: 'everyone',
      readReceipts: true,
    };

    const realContacts = contacts.map((c) => {
      const p = peerProfiles[c.contactUid];
      return {
        ...c,
        photoUrl: c.profileMediaRevision?c.photoUrl||'':p?.photoUrl||c.photoUrl||'',
        coverUrl: c.coverUrl||'',
        about: p?.about || c.about || '',
        ecdhKeyPub: p?.ecdhKeyPub || c.ecdhKeyPub,
        identityKeyPub: p?.identityKeyPub || c.identityKeyPub,
        liveKeyFingerprint: p?.keyFingerprint || c.liveKeyFingerprint,
        privacyLastSeen: p?.privacyLastSeen || c.privacyLastSeen || 'everyone',
        privacyPhoto: p?.privacyPhoto==='nobody'?'nobody':c.profileMediaRevision?c.privacyPhoto||'nobody':p?.privacyPhoto||c.privacyPhoto||'everyone',
        privacyAbout: p?.privacyAbout || c.privacyAbout || 'everyone',
        privacyCalls: p?.privacyCalls || c.privacyCalls || 'everyone',
        readReceipts: p?.readReceipts ?? c.readReceipts ?? true,
      };
    });

    return [echoContact, ...realContacts];
  }, [activeUid, echoBundle, contacts, peerProfiles]);

  const blockedUidSet = useMemo(
    () => new Set(blockedList.map((b) => b.blockedUid)),
    [blockedList]
  );

  const selectedContact = useMemo(
    () => mergedContacts.find((c) => c.contactUid === activePeerUid) || mergedContacts[0],
    [mergedContacts, activePeerUid]
  );

  // Compute 60-digit Safety Number for active peer
  useEffect(() => {
    if (!activeIdentity || !activeUid || !selectedContact) {
      setSafetyNumber('');
      return;
    }
    const peerPub = selectedContact.ecdhKeyPub || echoBundle?.ecdhPub || '';
    if (!peerPub) {
      setSafetyNumber('');
      return;
    }
    void computeSafetyNumber(
      activeUid,
      activeIdentity.ecdhPub,
      selectedContact.contactUid,
      peerPub
    ).then(setSafetyNumber);
  }, [activeIdentity, activeUid, selectedContact, echoBundle]);

  // Echo test messages use the same encrypted account-local vault. Import old plaintext once.
  useEffect(()=>{
    let cancelled=false;
    if(!activeUid){echoLoadRef.current=null;setEchoMessages([]);return;}
    const uid=activeUid,id=isLinkedPcSession?'offline-linked-echo:'+uid:'owned-vault:echo:'+uid,owner=isLinkedPcSession?id:uid;
    const welcome:DecryptedMessage={id:'welcome_e2ee',senderUid:ECHO_BOT_UID,recipientUid:uid,plaintext:'Test encrypted messaging and voice or video calls with Echo Vault.',msgType:'key_notice',status:'read',verifiedSignature:true,ratchetCounter:0,expiresAtMs:0,createdAtMs:Date.now()};
    setEchoMessages([]);
    const ready=(async()=>{try{
      let existing=(await readLocalMessages<DecryptedMessage[]>(id,owner))[0]?.payload;
      if(!existing&&!isLinkedPcSession){const raw=localStorage.getItem('paksap_echo_msgs_'+uid);if(raw){existing=JSON.parse(raw);if(!Array.isArray(existing))throw new Error('Invalid Echo history.');await saveLocalMessage({id,conversationId:id,ownerId:uid,createdAt:0,payload:existing});localStorage.removeItem('paksap_echo_msgs_'+uid);}}
      if(!cancelled)setEchoMessages((existing||[welcome]).filter(m=>!m.expiresAtMs||m.expiresAtMs>Date.now()));
    }catch{if(!cancelled)setAuthError('Local Echo history could not be opened. No original history was deleted.');throw new Error('Local Echo history could not be opened.');}})();
    // Prevent an unhandled rejection when nobody sends during failed hydration.
    void ready.catch(()=>{});echoLoadRef.current={owner:uid,ready};
    return()=>{cancelled=true;};
  },[activeUid,isLinkedPcSession]);

  // Save call records only in the encrypted device workspace
  const logCallRecord = useCallback(
    async (params: {
      peerUid: string;
      peerName: string;
      mediaType: 'audio' | 'video';
      direction: 'outgoing' | 'incoming';
      outcome: CallRecord['outcome'];
      durationSeconds: number;
      sasCode: string;
    }) => {
      if (!firebaseUser) return;
      const callId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const user=firebaseUser;
      try {await updateOwnedWorkspace(user,w=>({...w,calls:[{id:callId,ownerId:user.uid,...params,createdAtMs:Date.now()},...w.calls]}));}catch{/* Local log failure must not interrupt calls. */}
    },
    [firebaseUser]
  );

  const removeCallHistory=async(callId?:string):Promise<{ok:boolean;error?:string}>=>{
    const user=firebaseUser;
    if(!user)return {ok:false,error:'Clear call history on your signed-in primary device.'};
    try{
      await updateOwnedWorkspace(user,w=>({...w,calls:callId?w.calls.filter(c=>c.id!==callId):[]}));
      return {ok:true};
    }catch(error){return {ok:false,error:error instanceof Error?error.message:'Could not clear call history.'};}
  };

  // Live per-RTP-stream deltas avoid mixing audio and video byte counters.
  // No speed-test downloads or telemetry; only the existing call transport.
  useEffect(() => {
    if (!activeCall || activeCall.status !== 'connected') return;
    let cancelled=false, busy=false;
    let history:CallStatsHistory=new Map();
    let sampledPc:RTCPeerConnection|null=null;
    let preferResolution=true, weakSamples=0,goodSamples=0;
    const sample=async()=>{
      const pc=pcRef.current;
      if(!pc||busy)return;
      busy=true;
      try{
        if(sampledPc!==pc){sampledPc=pc;history=new Map();await configureVideoQuality(pc,true,activeCall.isScreenSharing);}
        const reports=await pc.getStats();
        if(cancelled||pcRef.current!==pc)return;
        const result=summarizeCallStats(reports.values(),history,pc.connectionState,activeCall.mediaType==='video'&&!activeCall.isCameraOff);
        history=result.history;
        setCallStats(result.stats);
        // Hysteresis avoids rapid encoder switches during short network spikes.
        weakSamples=result.stats.quality==='weak'?weakSamples+1:0;
        goodSamples=result.stats.quality==='good'?goodSamples+1:0;
        if((preferResolution&&weakSamples>=2)||(!preferResolution&&goodSamples>=3)){
          preferResolution=!preferResolution;
          await configureVideoQuality(pc,preferResolution,activeCall.isScreenSharing);
        }
      }catch{
        if(!cancelled&&pcRef.current===pc)setCallStats({...EMPTY_CALL_STATS,quality:pc.connectionState==='disconnected'||pc.connectionState==='failed'?'weak':'measuring'});
      }finally{busy=false;}
    };
    void sample();
    const timer=window.setInterval(sample,1000);
    return()=>{cancelled=true;window.clearInterval(timer);};
  }, [activeCall?.callId,activeCall?.status,activeCall?.mediaType,activeCall?.isCameraOff,activeCall?.isScreenSharing]);

  const purgeBurnedAttachment=async (message:PaksapLocalMessage)=>{
    if(message.envelope.msgType!=='file'||!message.plaintext.startsWith('PAKSAP_FILE_V1:'))return;
    let manifest:PaksapFileManifest;
    try{manifest=JSON.parse(message.plaintext.slice('PAKSAP_FILE_V1:'.length)) as PaksapFileManifest;}catch{return;}
    if(isValidFileManifest(manifest)){
      incomingFileManifestsRef.current.clear();
      fileReceiveGenerationRef.current++;
      await deleteEncryptedFile(manifest);
    }
  };
  const syncRetention=async(owner:string,peer:string)=>{
    const user=ownedUserRef.current;
    if(!user||user.uid!==owner||!peer.startsWith('pk_')||!navigator.onLine)return;
    const conv=getDeterministicConvId(owner,peer);
    const seconds=await getConversationRetention(user,peer);
    if(activeUidRef.current!==owner)return;
    if(seconds!==null&&validRetentionSeconds(seconds)){
      if(ownedWorkspaceRef.current?.disappearing[conv]!==seconds)
        await updateOwnedWorkspace(user,w=>({...w,disappearing:{...w.disappearing,[conv]:seconds}}));
      if(activePeerUidRef.current===peer)setDisappearingSeconds(seconds);
    }
    const rows=(await readLocalMessages<PaksapLocalMessage>(conv,owner)).filter(row=>row.payload?.envelope?.retention==='seen'&&!row.payload.burned);
    for(let i=0;i<rows.length;i+=100){
      const batch=rows.slice(i,i+100);
      const notices=await getBurnNotices(user,peer,batch.map(row=>row.payload.envelope.id));
      if(activeUidRef.current!==owner)return;
      for(const row of batch){
        const e=row.payload.envelope;
        if(!row.payload.verifiedSignature||!notices.some(n=>n.messageId===e.id&&n.signature===e.signature&&n.senderUid===e.senderUid&&n.recipientUid===e.recipientUid))continue;
        await purgeBurnedAttachment(row.payload);
        const result=await mutateLocalMessage<PaksapLocalMessage>(row.id,owner,p=>!p.burned&&p.envelope.signature===e.signature&&p.envelope.retention==='seen'?burnedMessage(p,false):undefined);
        if(result.changed&&activeUidRef.current===owner)setMessages(prev=>prev.filter(m=>m.id!==e.id));
      }
    }
  };
  const burnRows=async(owner:string,peer:string,staleOnly=false)=>{
    if(activeUidRef.current!==owner||!peer||peer===ECHO_BOT_UID)return;
    const rows=await readLocalMessages<PaksapLocalMessage>(getDeterministicConvId(owner,peer),owner);
    for(const row of rows){
      if(!shouldBurn(row.payload,owner,peer,staleOnly?viewSessionRef.current:undefined))continue;
      // Delete attachments before redacting their manifest, so failed cleanup
      // can be retried without losing its storage location.
      await purgeBurnedAttachment(row.payload);
      const result=await mutateLocalMessage<PaksapLocalMessage>(row.id,owner,current=>
        shouldBurn(current,owner,peer,staleOnly?viewSessionRef.current:undefined)?burnedMessage(current,true):undefined);
      if(result.changed&&activeUidRef.current===owner){
        setMessages(prev=>prev.filter(m=>m.id!==row.payload.envelope.id));
        const user=ownedUserRef.current;
        if(user?.uid===owner&&peer.startsWith('pk_')&&navigator.onLine){
          try{
            await publishBurnNotice(user,peer,row.payload.envelope.id,row.payload.envelope.signature);
            await mutateLocalMessage<PaksapLocalMessage>(row.id,owner,p=>p.burned?{...p,burnNoticePending:false}:undefined);
          }catch{/* Retry via persistent local outbox. */}
        }
      }
    }
    flushOutboxRef.current();
  };
  burnViewedRef.current=(peer,staleOnly=false)=>{
    const owner=activeUidRef.current;
    if(!owner||!peer||peer===ECHO_BOT_UID)return;
    p2pInboundQueueRef.current=p2pInboundQueueRef.current.then(()=>burnRows(owner,peer,staleOnly)).catch(error=>console.warn('Could not purge viewed messages',error));
  };

  // Persist that the recipient opened the conversation even when read receipts
  // are disabled; never infer that old messages were unseen.
  markViewedRef.current=(peer)=>{
    const owner=activeUidRef.current;
    if(!owner||peer===ECHO_BOT_UID||isPendingContact(contactsRef.current.find(c=>c.contactUid===peer)))return;
    p2pInboundQueueRef.current=p2pInboundQueueRef.current.then(async()=>{
      if(activeUidRef.current!==owner)return;
      // A view from a previous app session has already ended.
      await burnRows(owner,peer,true);
      const rows=await readLocalMessages<PaksapLocalMessage>(getDeterministicConvId(owner,peer),owner);
      for(const row of rows){
        if(row.payload.burned||row.payload.envelope.senderUid!==peer||row.payload.envelope.recipientUid!==owner||!((row.payload.envelope.retention==='seen'&&!row.payload.seenSession)||(row.payload.envelope.msgType==='voice_note'&&row.payload.voiceUnseen===true)||(row.payload.envelope.msgType==='text'&&row.payload.textUnseen===true)))continue;
        const result=await mutateLocalMessage<PaksapLocalMessage>(row.id,owner,p=>{
          if(p.burned||(!p.voiceUnseen&&!p.textUnseen&&(p.envelope.retention!=='seen'||p.seenSession))||p.voiceRecallState==='withdrawn')return;
          return {...p,...(p.envelope.retention==='seen'?{seenSession:viewSessionRef.current}:{}),voiceUnseen:false,textUnseen:false,envelope:{...p.envelope,status:profileRef.current?.readReceipts?'read':p.envelope.status}};
        });
        if(result.changed&&result.payload?.envelope.status==='read'&&profileRef.current?.readReceipts&&
          wsRef.current?.readyState===WebSocket.OPEN&&registeredWsRef.current===wsRef.current){
          wsRef.current.send(JSON.stringify({type:'chat:live-receipt',targetUid:peer,messageId:row.payload.envelope.id,status:'read'}));
        }
      }
    }).catch(error=>console.warn('Could not update voice view state',error));
  };

  const handleIncomingP2PPacket = async (peerUid: string, payload: unknown, viaRelay=false) => {
    const ownerUid = activeUidRef.current;
    const identity = activeIdentityRef.current;
    if (!ownerUid || !identity || !peerUid || blockedUidSetRef.current.has(peerUid) || deletedPeerRef.current.has(peerUid)) return;
    if (!payload || typeof payload !== 'object') return;
    const packet = payload as Record<string, unknown>;
    if(isPendingContact(contactsRef.current.find(c=>c.contactUid===peerUid))&&packet.kind!=='paksap:message:v1'&&
      !(packet.kind==='paksap:file-chunk:v1'&&(incomingStatusFileRef.current?.(ownerUid,peerUid,String(packet.fileId))||reelIncomingRef.current?.(ownerUid,peerUid,String(packet.fileId))))&&
      !(packet.kind==='paksap:file-ack:v1'&&pendingFileAcksRef.current.has(peerUid+':'+String(packet.fileId)+':'+String(packet.index))))return;
    const transport = p2pTransportRef.current;
    const receipt=(messageId:string,status:'delivered'|'read')=>{
      if(!viaRelay&&transport?.isConnected(peerUid)) {
        try{transport.send(peerUid,{kind:'paksap:receipt:v1',messageId,status} satisfies PaksapP2PPacket);return;}catch{/* A degraded channel must not lose the receipt. */}
      }
      if(wsRef.current?.readyState===WebSocket.OPEN&&registeredWsRef.current===wsRef.current){
        wsRef.current.send(JSON.stringify({type:'chat:live-receipt',targetUid:peerUid,messageId,status}));
      }
    };

    if(isVoiceRecallPacket(packet)){
      const p=packet;
      if(p.senderUid!==peerUid||p.recipientUid!==ownerUid)return;
      const key=peerProfilesRef.current[peerUid]?.identityKeyPub||contactsRef.current.find(c=>c.contactUid===peerUid)?.identityKeyPub;
      if(!key||!await verifyVoiceRecall(p,key)||activeUidRef.current!==ownerUid)return;
      const rowId=ownerUid+':'+p.messageId;
      if(p.kind==='paksap:voice-recall:v1'){
        const result=await mutateLocalMessage<PaksapLocalMessage>(rowId,ownerUid,current=>{
          const e=current.envelope;
          if(e.senderUid!==peerUid||e.recipientUid!==ownerUid||e.msgType!=='voice_note'||e.signature!==p.originalSignature||
            !current.verifiedSignature||current.voiceRecallState==='withdrawn'||current.voiceUnseen!==true||e.status==='read'||
            viewedPeerRef.current===peerUid||!profileRef.current?.readReceipts)return;
          return {...current,voiceRecallState:'withdrawn',voiceUnseen:false,plaintext:'',envelope:{...e,ciphertext:''}};
        });
        const saved=result.payload;
        const withdrawn=saved?.voiceRecallState==='withdrawn'&&saved.envelope.signature===p.originalSignature&&saved.envelope.senderUid===peerUid&&saved.envelope.recipientUid===ownerUid;
        if(withdrawn&&activeUidRef.current===ownerUid)setMessages(prev=>prev.map(m=>m.id===p.messageId?{...m,plaintext:'',voiceRecallState:'withdrawn'}:m));
        // Do not reveal whether the note was opened or privacy settings caused refusal.
        const response=await signVoiceRecall({kind:'paksap:voice-recall-result:v1',senderUid:ownerUid,recipientUid:peerUid,messageId:p.messageId,originalSignature:p.originalSignature,outcome:withdrawn?'withdrawn':'not-confirmed'},identity.identitySignPrivJwk);
        if(activeUidRef.current===ownerUid&&wsRef.current?.readyState===WebSocket.OPEN&&registeredWsRef.current===wsRef.current)
          wsRef.current.send(JSON.stringify({type:'chat:voice-recall',targetUid:peerUid,packet:response}));
      }else{
        const result=await mutateLocalMessage<PaksapLocalMessage>(rowId,ownerUid,current=>{
          const e=current.envelope;
          if(e.senderUid!==ownerUid||e.recipientUid!==peerUid||e.msgType!=='voice_note'||e.signature!==p.originalSignature||current.voiceRecallState!=='requested')return;
          return {...current,pendingDelivery:false,voiceRecallRequest:undefined,voiceRecallState:p.outcome,
            ...(p.outcome==='withdrawn'?{plaintext:'',envelope:{...e,ciphertext:''}}:{})};
        });
        if(result.changed&&result.payload&&activeUidRef.current===ownerUid)setMessages(prev=>prev.map(m=>m.id===p.messageId?{...m,plaintext:result.payload!.plaintext,voiceRecallState:result.payload!.voiceRecallState}:m));
      }
      return;
    }

    if(packet.kind==='paksap:file-resume-state:v1'&&!viaRelay){
      const pending=fileResumeRef.current.get(String(packet.requestId));
      if(pending&&pending.peer===peerUid&&pending.fileId===packet.fileId&&Number.isSafeInteger(packet.next)&&Number(packet.next)>=0)pending.resolve(Number(packet.next));
      return;
    }
    if(packet.kind==='paksap:file-resume:v1'&&!viaRelay){
      const fileId=String(packet.fileId),requestId=String(packet.requestId),count=Number(packet.chunkCount);
      if(!transport?.isConnected(peerUid)||!(/^[A-Za-z0-9_-]{20,32}$/.test(fileId))||!(/^[a-f0-9-]{36}$/.test(requestId))||!Number.isSafeInteger(count)||count<1||count>MAX_FILE_CHUNKS)return;
      const conversationId=getDeterministicConvId(ownerUid,peerUid);
      const rows=await readLocalMessages<PaksapLocalMessage>(conversationId,ownerUid);
      const authorized=rows.some(row=>{
        const e=row.payload.envelope;
        if(!row.payload.verifiedSignature||e.senderUid!==peerUid||e.recipientUid!==ownerUid||e.msgType!=='file'||(e.expiresAtMs>0&&e.expiresAtMs<=Date.now()))return false;
        try{const m=JSON.parse(row.payload.plaintext.slice('PAKSAP_FILE_V1:'.length)) as PaksapFileManifest;return isValidFileManifest(m)&&m.fileId===fileId&&m.chunkCount===count&&m.storagePath===`conversations/${conversationId}/files/${peerUid}/${ownerUid}/${fileId}`;}catch{return false;}
      });
      if(!authorized||activeUidRef.current!==ownerUid||blockedUidSetRef.current.has(peerUid)||deletedPeerRef.current.has(peerUid))return;
      const next=await receivedFilePrefix(conversationId,fileId,count);
      if(activeUidRef.current===ownerUid&&transport.isConnected(peerUid))transport.send(peerUid,{kind:'paksap:file-resume-state:v1',fileId,requestId,next} satisfies PaksapP2PPacket);
      return;
    }

    if (packet.kind === 'paksap:file-ack:v1') {
      const fileId = typeof packet.fileId === 'string' ? packet.fileId : '';
      const index = Number(packet.index);
      if (!/^[A-Za-z0-9_-]{20,32}$/.test(fileId) || !Number.isSafeInteger(index) || index < 0) return;
      const key = `${peerUid}:${fileId}:${index}`;
      const pending = pendingFileAcksRef.current.get(key);
      if (pending) {
        window.clearTimeout(pending.timer);
        pendingFileAcksRef.current.delete(key);
        pending.resolve();
      }
      return;
    }

    if (packet.kind === 'paksap:file-chunk:v1') {
      const conversationId = getDeterministicConvId(ownerUid, peerUid);
      const fileId = typeof packet.fileId === 'string' ? packet.fileId : '';
      const index = Number(packet.index);
      const chunkCount = Number(packet.chunkCount);
      if (packet.senderUid !== peerUid || packet.recipientUid !== ownerUid || packet.conversationId !== conversationId ||
          !/^[A-Za-z0-9_-]{20,32}$/.test(fileId) || !Number.isSafeInteger(index) || index < 0 ||
          !Number.isSafeInteger(chunkCount) || chunkCount < 1 || chunkCount > MAX_FILE_CHUNKS || index >= chunkCount || typeof packet.data !== 'string') return;
      try {
        const generation=fileReceiveGenerationRef.current;
        // A status attachment is authorized by its current signed, cached status,
        // never by the untrusted chunk metadata. Keep its bytes outside chat history.
        const reelTarget=reelIncomingRef.current?.(ownerUid,peerUid,fileId);
        if(reelTarget){
          if(sendSessionRef.current.locked||reelTarget.manifest.chunkCount!==chunkCount||!await reelTarget.accept(index,packet.data))return;
          if(generation!==fileReceiveGenerationRef.current||activeUidRef.current!==ownerUid||sendSessionRef.current.locked||blockedUidSetRef.current.has(peerUid)||!reelIncomingRef.current?.(ownerUid,peerUid,fileId))return;
          const ack={kind:'paksap:file-ack:v1',fileId,index} satisfies PaksapP2PPacket;
          if(!viaRelay&&transport?.isConnected(peerUid))transport.send(peerUid,ack);
          else if(wsRef.current?.readyState===WebSocket.OPEN&&registeredWsRef.current===wsRef.current)wsRef.current.send(JSON.stringify({type:'chat:live-file',targetUid:peerUid,packet:ack}));
          return; // Temporary playback bytes never reach IndexedDB/file history.
        }
        const statusManifest=incomingStatusFileRef.current?.(ownerUid,peerUid,fileId);
        if(statusManifest){
          if(sendSessionRef.current.locked||statusManifest.chunkCount!==chunkCount)return;
          await verifyEncryptedFileChunk(statusManifest,index,packet.data);
          if(generation!==fileReceiveGenerationRef.current||activeUidRef.current!==ownerUid||sendSessionRef.current.locked||blockedUidSetRef.current.has(peerUid)||deletedPeerRef.current.has(peerUid)||!incomingStatusFileRef.current?.(ownerUid,peerUid,fileId))return;
          await storeEncryptedFileChunk({conversationId:statusManifest.storagePath.split('/')[1],fileId,index,chunkCount,data:packet.data});
          if(generation!==fileReceiveGenerationRef.current||activeUidRef.current!==ownerUid||!incomingStatusFileRef.current?.(ownerUid,peerUid,fileId))return;
          const ack={kind:'paksap:file-ack:v1',fileId,index} satisfies PaksapP2PPacket;
          if(!viaRelay&&transport?.isConnected(peerUid))transport.send(peerUid,ack);
          else if(wsRef.current?.readyState===WebSocket.OPEN&&registeredWsRef.current===wsRef.current)wsRef.current.send(JSON.stringify({type:'chat:live-file',targetUid:peerUid,packet:ack}));
          return;
        }
        const cache=incomingFileManifestsRef.current;
        const cacheKey=ownerUid+':'+peerUid+':'+fileId;
        const now=Date.now();
        let cached=cache.get(cacheKey);
        if(cached&&(cached.validUntil<=now||(cached.expiresAtMs>0&&cached.expiresAtMs<=now))){cache.delete(cacheKey);cached=undefined;}
        if(!cached){
          // Only accept chunks for a previously persisted, verified E2EE descriptor.
          const rows = await readLocalMessages<PaksapLocalMessage>(conversationId, ownerUid);
          const descriptor = rows.find(row => row.payload?.verifiedSignature === true && row.payload?.envelope?.senderUid === peerUid &&
            row.payload.envelope.msgType === 'file' && (!row.payload.envelope.expiresAtMs || row.payload.envelope.expiresAtMs > Date.now()) &&
            row.payload.plaintext.startsWith('PAKSAP_FILE_V1:') &&
            (() => { try { const candidate = JSON.parse(row.payload.plaintext.slice('PAKSAP_FILE_V1:'.length)) as PaksapFileManifest; return isValidFileManifest(candidate) && candidate.fileId === fileId && candidate.chunkCount === chunkCount && candidate.storagePath === `conversations/${conversationId}/files/${peerUid}/${ownerUid}/${fileId}`; } catch { return false; } })());
          if(!descriptor||generation!==fileReceiveGenerationRef.current||activeUidRef.current!==ownerUid)return;
          const manifest=freezeFileManifest(JSON.parse(descriptor.payload.plaintext.slice('PAKSAP_FILE_V1:'.length)) as PaksapFileManifest);
          cached={manifest,expiresAtMs:descriptor.payload.envelope.expiresAtMs,validUntil:Date.now()+10000};
          // At most eight bounded manifests (~6 MiB) retained across conversations.
          if(cache.size>=8)cache.delete(cache.keys().next().value!);
          cache.set(cacheKey,cached);
        }
        const manifest=cached.manifest;
        if(manifest.chunkCount!==chunkCount)return;
        // Acknowledge only after AES-GCM, SHA-256 and persistent storage succeed.
        await verifyEncryptedFileChunk(manifest, index, packet.data);
        if(generation!==fileReceiveGenerationRef.current||activeUidRef.current!==ownerUid||blockedUidSetRef.current.has(peerUid)||deletedPeerRef.current.has(peerUid)||(cached.expiresAtMs>0&&cached.expiresAtMs<=Date.now()))return;
        await storeEncryptedFileChunk({ conversationId, fileId, index, chunkCount, data: packet.data });
        if(generation!==fileReceiveGenerationRef.current||activeUidRef.current!==ownerUid)return;
        const ack={kind:'paksap:file-ack:v1',fileId,index} satisfies PaksapP2PPacket;
        if (!viaRelay && transport?.isConnected(peerUid)) transport.send(peerUid, ack);
        else if(wsRef.current?.readyState===WebSocket.OPEN&&registeredWsRef.current===wsRef.current)
          wsRef.current.send(JSON.stringify({type:'chat:live-file',targetUid:peerUid,packet:ack}));
      } catch (error) { console.warn('Could not store incoming P2P file chunk:', error instanceof Error ? error.message : error); }
      return;
    }

    if (packet.kind === 'paksap:receipt:v1') {
      const messageId = typeof packet.messageId === 'string' ? packet.messageId : '';
      const status = packet.status === 'read' ? 'read' : packet.status === 'delivered' ? 'delivered' : null;
      if (!messageId || !status) return;
      const conversationId = getDeterministicConvId(ownerUid, peerUid);
      try {
        const rows = await readLocalMessages<PaksapLocalMessage>(conversationId, ownerUid);
        const row = rows.find((item) => item.payload.envelope.id === messageId && item.payload.envelope.senderUid === ownerUid);
        if (!row) return;
        const updated = applyDeliveryReceipt(row.payload, ownerUid, peerUid, status);
        if (!updated || activeUidRef.current !== ownerUid) return;
        const result=await mutateLocalMessage<PaksapLocalMessage>(row.id,ownerUid,current=>applyDeliveryReceipt(current,ownerUid,peerUid,status)??undefined);
        if(!result.changed||!result.payload)return;
        outboxAttemptRef.current.delete(ownerUid + ':' + peerUid + ':' + messageId);
        if (activePeerUidRef.current === peerUid) {
          setMessages((previous) => previous.map((item) => item.id === messageId ? { ...item, status: result.payload!.envelope.status } : item));
        }
      } catch (error) { console.warn('Could not update local P2P receipt:', error); }
      return;
    }

    if (packet.kind !== 'paksap:message:v1' || !isP2PEnvelope(packet.envelope)) return;
    if(packet.envelope.msgType==='status_update'){
      const e=packet.envelope,session=sendSessionRef.current;
      if(!ownedUserRef.current||session.locked||e.senderUid!==peerUid||e.recipientUid!==ownerUid||e.retention||e.expiresAtMs<=Date.now()||e.expiresAtMs-e.createdAtMs!==SOCIAL_ENVELOPE_TTL||e.createdAtMs>Date.now()+30000||!canRelayEnvelope(e))return;
      try{
        const peer=await getStatusIdentity(peerUid);if(!peer)return;
        const opened=await decryptMessageEnvelope({...e,myIdentity:identity,senderIdentitySignPub:peer.identityKeyPub,retentionBinding:socialBinding(e.id,e.createdAtMs,e.expiresAtMs)});
        const social=opened.verifiedSignature?parseSocialPacket(opened.plaintext):null;
        if(social&&isStatusPacket(social)&&sendSessionRef.current===session&&activeUidRef.current===ownerUid&&!blockedUidSetRef.current.has(peerUid)&&!deletedPeerRef.current.has(peerUid))for(const listener of socialListeners.current)listener(ownerUid,peerUid,social,peer.displayName);
      }catch{/* Reject malformed or unverifiable status packets. */}
      return;
    }
    const knownContact=contactsRef.current.find(contact=>contact.contactUid===peerUid);
    let unknown=!knownContact||isPendingContact(knownContact);
    if(unknown&&settingsRef.current?.blockUnknownMessages)return;
    const envelope = packet.envelope;
    if(unknown&&!acceptsUntrustedPacket(envelope.msgType))return;
    if (envelope.senderUid !== peerUid || envelope.recipientUid !== ownerUid) return;
    if (envelope.expiresAtMs > 0 && envelope.expiresAtMs <= Date.now()) return;
    let senderKey = peerProfilesRef.current[peerUid]?.identityKeyPub ||
      contactsRef.current.find((contact) => contact.contactUid === peerUid)?.identityKeyPub;
    let incomingProfile:UserPublicProfile|null=null;
    const ownedUser=ownedUserRef.current;
    if((!senderKey||!knownContact)&&ownedUser&&ownedUser.uid===ownerUid&&peerUid.startsWith('pk_')){
      try{incomingProfile=await lookupOwnedPeer(ownedUser,'uid',peerUid);senderKey=incomingProfile.identityKeyPub;}catch{return;}
    }
    if (!senderKey) return;

    try {
      const decrypted = await decryptMessageEnvelope({
        senderUid: envelope.senderUid, recipientUid: envelope.recipientUid,
        ciphertext: envelope.ciphertext, iv: envelope.iv, ephemeralPub: envelope.ephemeralPub,
        signature: envelope.signature, ratchetCounter: envelope.ratchetCounter,
        myIdentity: identity, senderIdentitySignPub: senderKey, retentionBinding:envelope.msgType==='social_update'?socialBinding(envelope.id,envelope.createdAtMs,envelope.expiresAtMs):retentionBinding(envelope),
      });
      if (!decrypted.verifiedSignature) return;
      if(envelope.retention==='seen'&&ownedUser?.uid===ownerUid&&peerUid.startsWith('pk_')){
        try{
          const notices=await getBurnNotices(ownedUser,peerUid,[envelope.id]);
          if(notices.some(n=>n.messageId===envelope.id&&n.signature===envelope.signature&&n.senderUid===peerUid&&n.recipientUid===ownerUid)){
            const id=ownerUid+':'+envelope.id;
            await saveLocalMessage({id,conversationId:getDeterministicConvId(ownerUid,peerUid),createdAt:envelope.createdAtMs,ownerId:ownerUid,payload:burnedMessage({envelope,plaintext:'',verifiedSignature:true},false)},true);
            receipt(envelope.id,'delivered');
            return;
          }
        }catch{/* Offline: the local irreversible marker still prevents replay. */}
      }
      if(envelope.msgType==='text'&&evaluateMessageSafety(decrypted.plaintext,unknown)!=='allow')return;
      if(envelope.msgType==='file'){
        try{
          const prefix='PAKSAP_FILE_V1:';
          if(!decrypted.plaintext.startsWith(prefix))return;
          const m=JSON.parse(decrypted.plaintext.slice(prefix.length)) as PaksapFileManifest;
          const conv=getDeterministicConvId(ownerUid,peerUid);
          if(!isValidFileManifest(m)||m.storagePath!==`conversations/${conv}/files/${peerUid}/${ownerUid}/${m.fileId}`)return;
        }catch{return;}
      }
      if(activeUidRef.current!==ownerUid)return;
      if(deletedPeerRef.current.has(peerUid)||blockedUidSetRef.current.has(peerUid)||(unknown&&settingsRef.current?.blockUnknownMessages))return;
      const workspaceUser=ownedUser||(firebaseUser&&firebaseUser.uid===ownerUid?firebaseUser:null);
      if(incomingProfile&&workspaceUser&&!contactsRef.current.some(c=>c.contactUid===peerUid)){
        const peer=incomingProfile;
        const contact:ContactEntry={id:peer.uid,ownerId:ownerUid,contactUid:peer.uid,alias:peer.displayName,paksapCode:peer.paksapCode,
          verifiedFingerprint:peer.keyFingerprint,isVerified:false,isMuted:false,photoUrl:'',about:'',inbox:'request',
          ecdhKeyPub:peer.ecdhKeyPub,identityKeyPub:peer.identityKeyPub,liveKeyFingerprint:peer.keyFingerprint,
          privacyLastSeen:peer.privacyLastSeen,privacyPhoto:peer.privacyPhoto,privacyAbout:peer.privacyAbout,privacyCalls:peer.privacyCalls,readReceipts:peer.readReceipts};
        await updateOwnedWorkspace(workspaceUser,w=>w.contacts.some(c=>c.contactUid===peerUid)||(w.removedContacts||[]).includes(peerUid)||(w.ignoredContacts||[]).includes(peerUid)||w.settings.blockUnknownMessages||w.contacts.filter(c=>isPendingContact(c)).length>=200?w:{...w,contacts:[...w.contacts,contact]});
      }
      if(deletedPeerRef.current.has(peerUid)||blockedUidSetRef.current.has(peerUid)||(unknown&&ownedWorkspaceRef.current?.settings.blockUnknownMessages))return;
      const latestContact=contactsRef.current.find(c=>c.contactUid===peerUid);
      if(!latestContact)return;
      unknown=unknown||isPendingContact(latestContact);
      if(unknown&&(settingsRef.current?.blockUnknownMessages||!acceptsUntrustedPacket(envelope.msgType)||evaluateMessageSafety(decrypted.plaintext,true)!=='allow'))return;
      if(!unknown&&knownContact?.outboundUnconfirmed&&envelope.msgType==='text'&&workspaceUser){
        await updateOwnedWorkspace(workspaceUser,w=>({...w,contacts:w.contacts.map(c=>c.contactUid===peerUid?{...c,outboundUnconfirmed:false}:c)}));
      }
      if(envelope.msgType==='social_update'){
        if(unknown||latestContact.outboundUnconfirmed||sendSessionRef.current.locked||envelope.retention||envelope.expiresAtMs-envelope.createdAtMs!==SOCIAL_ENVELOPE_TTL||envelope.createdAtMs>Date.now()+30000)return;
        const social=parseSocialPacket(decrypted.plaintext);
        if(social&&activeUidRef.current===ownerUid)for(const listener of socialListeners.current)listener(ownerUid,peerUid,social);
        return; // Never save, queue, notify, or acknowledge transient social envelopes as chat messages.
      }
      if(envelope.msgType==='profile_media'){
        const media=parseProfileMedia(decrypted.plaintext);
        const workspaceUser=ownedUserRef.current||(firebaseUser&&firebaseUser.uid===ownerUid?firebaseUser:null);
        if(!media||!workspaceUser||unknown||!contactsRef.current.some(c=>c.contactUid===peerUid))return;
        await updateOwnedWorkspace(workspaceUser,w=>({...w,contacts:w.contacts.map(c=>c.contactUid===peerUid&&(!c.profileMediaRevision||media.revision>=c.profileMediaRevision)?{...c,photoUrl:media.photoUrl,coverUrl:media.coverUrl,profileMediaRevision:media.revision,privacyPhoto:media.shared?'contacts':'nobody'}:c)}));
        receipt(envelope.id,'delivered');return;
      }
      if(envelope.msgType==='message_control'){
        const action=parseMessageControl(decrypted.plaintext);
        if(!action||unknown)return;
        const localId=ownerUid+':'+action.targetId;
        if(action.action==='burn'){
          const rows=await readLocalMessages<PaksapLocalMessage>(getDeterministicConvId(ownerUid,peerUid),ownerUid);
          const row=rows.find(r=>r.id===localId&&burnMatches(r.payload,ownerUid,peerUid,action.signature));
          if(row&&!row.payload.burned){
            await purgeBurnedAttachment(row.payload);
            const result=await mutateLocalMessage<PaksapLocalMessage>(localId,ownerUid,p=>!p.burned&&burnMatches(p,ownerUid,peerUid,action.signature)?burnedMessage(p,false):undefined);
            if(result.changed&&activeUidRef.current===ownerUid)setMessages(prev=>prev.filter(m=>m.id!==action.targetId));
          }
          receipt(envelope.id,'delivered');return;
        }
        if(action.action==='react'){
          const result=await mutateLocalMessage<PaksapLocalMessage>(localId,ownerUid,p=>applyMessageReaction(p,action,ownerUid,peerUid));
          if(result.changed&&activePeerUidRef.current===peerUid)setMessages(prev=>prev.map(m=>m.id===action.targetId?{...m,reaction:action.emoji}:m));
          receipt(envelope.id,'delivered');return;
        }
        if(action.action==='edit'){
          if(evaluateMessageSafety(action.text,unknown)!=='allow')return;
          let accepted=false;
          const result=await mutateLocalMessage<PaksapLocalMessage>(localId,ownerUid,p=>{
            accepted=false;
            if(!matchesTextTarget(p,action,peerUid,ownerUid))return;
            // Repeated requests must return the same result after a lost receipt.
            if(p.lastEditId===action.id){accepted=true;return;}
            const viewed=viewedPeerRef.current===peerUid&&document.visibilityState==='visible';
            if(action.revision<=(p.editRevision||0)||!mayAcceptEdit(p,!!profileRef.current?.readReceipts,viewed))return;
            accepted=true;
            return {...p,plaintext:action.text,edited:true,lastEditId:action.id,editRevision:action.revision};
          });
          if(result.changed&&activePeerUidRef.current===peerUid)setMessages(prev=>prev.map(m=>m.id===action.targetId?{...m,plaintext:action.text,edited:true}:m));
          const sent=await sendControlRef.current({action:'edit_result',targetId:action.targetId,signature:action.signature,id:action.id,accepted},peerUid);
          if(sent.ok)receipt(envelope.id,'delivered');
          return;
        }
        const result=await mutateLocalMessage<PaksapLocalMessage>(localId,ownerUid,p=>{
          if(!matchesTextTarget(p,action,ownerUid,peerUid)||p.editRequest?.id!==action.id)return;
          return {...p,plaintext:action.accepted?p.editRequest.text:p.plaintext,edited:action.accepted||p.edited,editRequest:undefined,editState:action.accepted?undefined:'not-confirmed'};
        });
        if(result.changed&&result.payload&&activePeerUidRef.current===peerUid)setMessages(prev=>prev.map(m=>m.id===action.targetId?{...m,plaintext:result.payload!.plaintext,edited:result.payload!.edited,editState:result.payload!.editState}:m));
        receipt(envelope.id,'delivered');return;
      }
      if(envelope.msgType==='group_update'){
        if(await receiveGroupUpdate(ownerUid,peerUid,decrypted.plaintext)){
          receipt(envelope.id,'delivered');
          if(document.visibilityState!=='visible')void notifyDevice('message');
        }
        return;
      }
      const isActiveConversation = activePeerUidRef.current === peerUid;
      const isViewed=!unknown&&isActiveConversation&&viewedPeerRef.current===peerUid&&document.visibilityState==='visible';
      const nextStatus: EncryptedMessageEnvelope['status'] = isViewed && profileRef.current?.readReceipts
        ? 'read' : 'delivered';
      const storedEnvelope = { ...envelope, status: nextStatus };
      const conversationId = getDeterministicConvId(ownerUid, peerUid);
      // A retry may arrive after the previous receipt was lost. Re-acknowledge
      // the original message without replacing its local state.
      const existing = (await readLocalMessages<PaksapLocalMessage>(conversationId, ownerUid))
        .find(row => row.payload.envelope.id === envelope.id);
      if (existing) {
        if(existing.payload.burned){if(existing.payload.envelope.signature===envelope.signature)receipt(envelope.id,'delivered');return;}
        const prior = existing.payload.envelope;
        if (prior.senderUid !== peerUid || prior.recipientUid !== ownerUid ||
            prior.signature !== envelope.signature || prior.ciphertext !== envelope.ciphertext) return;
        if(envelope.msgType!=='file'&&existing.payload.voiceRecallState!=='withdrawn')receipt(envelope.id,prior.status==='read'?'read':'delivered');
        return;
      }
      if (activeUidRef.current !== ownerUid) return;
      if(unknown&&(await readLocalMessages<PaksapLocalMessage>(conversationId,ownerUid)).filter(r=>r.payload.envelope.senderUid===peerUid).length>=20)return;
      if(envelope.msgType==='file'&&navigator.storage?.estimate){
        const manifest=JSON.parse(decrypted.plaintext.slice('PAKSAP_FILE_V1:'.length)) as PaksapFileManifest;
        const space=await navigator.storage.estimate().catch(()=>undefined);
        if(space?.quota!==undefined&&space.usage!==undefined&&space.quota-space.usage<manifest.size+manifest.chunkCount*1024){
          setAuthError('Not enough device storage for an incoming attachment. Free space to receive it.');
          return;
        }
      }
      const inserted=await saveLocalMessage({
        id: `${ownerUid}:${envelope.id}`, conversationId, createdAt: envelope.createdAtMs, ownerId: ownerUid,
        payload: { envelope: storedEnvelope, plaintext: decrypted.plaintext, verifiedSignature: true, ...(envelope.retention==='seen'&&isViewed?{seenSession:viewSessionRef.current}:{}), ...(envelope.msgType==='voice_note'?{voiceUnseen:!isViewed}: envelope.msgType==='text'?{textUnseen:!isViewed}:{}) } satisfies PaksapLocalMessage,
      },true);
      if(!inserted||activeUidRef.current!==ownerUid)return;
      if (isActiveConversation&&activePeerUidRef.current===peerUid) {
        setMessages((previous) => previous.some((item) => item.id === envelope.id) ? previous : [...previous, {
          id: envelope.id, senderUid: envelope.senderUid, recipientUid: envelope.recipientUid,
          plaintext: decrypted.plaintext, msgType: envelope.msgType, status: nextStatus,
          verifiedSignature: true, ratchetCounter: envelope.ratchetCounter,
          expiresAtMs: envelope.expiresAtMs, retention:envelope.retention, createdAtMs: envelope.createdAtMs,
        }].sort((a, b) => a.createdAtMs - b.createdAtMs));
      }
      if(activeUidRef.current===ownerUid&&!isViewed){
        setUnreadByPeer(prev=>({...prev,[peerUid]:Math.min(999,(prev[peerUid]||0)+1)}));
        if(deviceNotificationsEnabled()&&!contactsRef.current.find(c=>c.contactUid===peerUid)?.isMuted&&(!unknown||!existing&&latestContact.inbox==='request')){
          setLastAlert({peerUid,id:envelope.id});
          void notifyDevice('message');
        }
      }
      if(envelope.msgType!=='file')receipt(envelope.id,nextStatus==='read'?'read':'delivered');
    } catch (error) {
      console.warn('Rejected an invalid incoming P2P message:', error instanceof Error ? error.message : 'decryption failed');
    }
  };

  const registerOwnedSocket = async (ws:WebSocket,user:OwnedUser) => {
    const challenge=ownedSocketChallengeRef.current;
    const identity=activeIdentityRef.current, profile=profileRef.current;
    if(challenge?.socket!==ws||!identity||!profile||activeUidRef.current!==user.uid)return;
    try{
      const deviceId=getOrCreatePrimaryDeviceId(user.uid);
      if(!await checkOwnedSession(user))throw Error('This session was signed out. Sign in again.');
      await syncDeviceRouting(user).catch(error=>{if(error instanceof AccountHttpError&&[401,403].includes(error.status))throw error;});
      const idToken=await user.getIdToken();
      const deviceProof=await signOwnedSocketChallenge(user,identity,deviceId,challenge.nonce);
      if(ws.readyState!==WebSocket.OPEN||wsRef.current!==ws||ownedUserRef.current!==user)return;
      ws.send(JSON.stringify({type:'auth:register',uid:user.uid,idToken,deviceId,deviceProof,
        paksapCode:profile.paksapCode,displayName:profile.displayName,keyFingerprint:identity.keyFingerprint,
        identityKeyPub:identity.identitySignPub,ecdhKeyPub:identity.ecdhPub,
        contacts:contactsRef.current.filter(c=>!isPendingContact(c)).map(c=>c.contactUid),blocked:[...blockedUidSetRef.current]}));
    }catch(error){setAuthError(error instanceof Error?error.message:'Device authentication failed.');}
  };

  // Connect & maintain WebSocket signaling
  useEffect(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    let closedByUnmount = false;
    let reconnectTimer: number | null = null;
    let lastSignalAt=Date.now();

    const connect = () => {
      if(closedByUnmount||!navigator.onLine)return;
      const ws = new WebSocket(wsUrl);
      lastSignalAt=Date.now();
      wsRef.current = ws;
      p2pTransportRef.current?.closeAll();
      const transport = new P2PDataChannelTransport({
        iceServers: iceServersRef.current, maxMessageBytes: 1024 * 1024,
        getLocalUid: () => activeUidRef.current,
        sendSignal: (signal) => {
          const socket = wsRef.current;
          if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(signal));
        },
        onMessage: (peerUid, payload) => { p2pInboundQueueRef.current = p2pInboundQueueRef.current.then(() => handleIncomingP2PPacket(peerUid, payload)).catch((error) => { console.warn('P2P packet processing failed:', error); }); },
        onState: (peerUid, state) => {setP2pConnectionMap(previous=>({...previous,[peerUid]:state}));if(state==='connected'){outboxAttemptRef.current.delete(activeUidRef.current+':'+peerUid);flushOutboxRef.current();}},
      });
      p2pTransportRef.current = transport;

      ws.onopen = async () => {
        if(isOwnedUser(firebaseUser))return; // Wait for the server's per-socket challenge.
        const liveUid=activeUidRef.current, liveProfile=profileRef.current, liveIdentity=activeIdentityRef.current;
        if (liveUid && liveProfile && liveIdentity) {
          try {
            const idToken = '';
            if (ws.readyState !== WebSocket.OPEN) return;
            ws.send(
              JSON.stringify({
                type: 'auth:register',
                uid: liveUid,
                idToken,
                deviceId: linkedPcSession?.deviceId || (firebaseUser ? getOrCreatePrimaryDeviceId(liveUid) : primaryDeviceId) || '',
                pcSessionToken: linkedPcSession?.pcSessionToken || '',
                paksapCode: liveProfile.paksapCode,
                displayName: liveProfile.displayName,
                keyFingerprint: liveIdentity.keyFingerprint,
                identityKeyPub: liveIdentity.identitySignPub,
                ecdhKeyPub: liveIdentity.ecdhPub,
                privacy: {
                  privacyLastSeen: liveProfile.privacyLastSeen,
                  privacyPhoto: liveProfile.privacyPhoto,
                  privacyAbout: liveProfile.privacyAbout,
                  privacyCalls: liveProfile.privacyCalls,
                  readReceipts: liveProfile.readReceipts,
                },
                contacts: contactsRef.current.filter(c=>!isPendingContact(c)).map((c) => c.contactUid),
                blocked: [...blockedUidSetRef.current],
              })
            );
            const currentPeer = activePeerUidRef.current;
            if (currentPeer && currentPeer !== ECHO_BOT_UID) {
              ws.send(JSON.stringify({ type: 'presence:query', targetUid: currentPeer }));
            }
          } catch (error) {
            console.error('WebSocket authentication token could not be obtained:', error);
          }
        }
      };

      // Process signalling messages in arrival order. ICE can arrive
      // immediately after an offer; async signature verification must not
      // discard those candidates or allow a later call to overtake the offer.
      let signalQueue=Promise.resolve();
      const handleSignalMessage=async(event:MessageEvent)=>{
        if(wsRef.current!==ws)return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data as string);
        } catch {
          return;
        }
        const type = String(msg.type || '');
        if(type.startsWith('group:')){for(const listener of groupListenersRef.current)listener(msg);return;}

        if(type==='auth:challenge'&&isOwnedUser(firebaseUser)&&typeof msg.nonce==='string'){
          ownedSocketChallengeRef.current={socket:ws,nonce:msg.nonce};
          await registerOwnedSocket(ws,firebaseUser);
          return;
        }
        if(type==='chat:live-envelope'||type==='chat:live-receipt'||type==='chat:live-file'||type==='chat:voice-recall'){
          const peer=String(msg.fromUid||'');
          const packet=type==='chat:live-envelope'?{kind:'paksap:message:v1',envelope:msg.envelope}:(type==='chat:live-file'||type==='chat:voice-recall')?msg.packet:{kind:'paksap:receipt:v1',messageId:msg.messageId,status:msg.status};
          p2pInboundQueueRef.current=p2pInboundQueueRef.current.then(()=>handleIncomingP2PPacket(peer,packet,true)).catch(()=>{});
          return;
        }
        if(type==='chat:live-forwarded'){
          if(activePeerUidRef.current===String(msg.targetUid||''))setMessages(prev=>prev.map(m=>m.id===msg.messageId&&m.status==='queued'?{...m,status:'sent'}:m));
          return;
        }
        if (type === 'rtc:offer' || type === 'rtc:answer' || type === 'rtc:ice' || type === 'rtc:hangup') {
          const fromUid = typeof msg.fromUid === 'string' ? msg.fromUid : '';
          const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
          if (!fromUid || !sessionId || blockedUidSetRef.current.has(fromUid)) return;
          try {
            const signal: P2PIncomingSignal = type === 'rtc:ice'
              ? { type: 'rtc:ice', fromUid, sessionId, candidate: msg.candidate as RTCIceCandidateInit }
              : type === 'rtc:hangup' ? { type: 'rtc:hangup', fromUid, sessionId }
              : { type, fromUid, sessionId, sdp: String(msg.sdp || '') };
            await p2pTransportRef.current?.handleSignal(signal);
          } catch (error) { console.warn('WebRTC data-channel signalling failed:', error); }
          return;
        }
        if (type === 'rtc:unavailable' || type === 'rtc:error') {
          const targetUid = typeof msg.targetUid === 'string' ? msg.targetUid : '';
          if (targetUid) {
            p2pTransportRef.current?.rejectAttempt(targetUid, typeof msg.sessionId === 'string' ? msg.sessionId : undefined);
            setP2pConnectionMap((previous) => ({ ...previous, [targetUid]: 'failed' }));
          }
          return;
        }

        if ((type === 'auth:error'||type==='account:revoked') && isOwnedUser(firebaseUser)) {
          invalidateOwnedSession(firebaseUser,type==='account:revoked'?'This login was signed out on another device. Sign in again.':'PAKSAP account authentication failed. Please sign in again.');
          return;
        }
        if(type==='reel:invalidate'){
          setReelDiscovery(old=>({...old,authors:old.authors.filter(x=>x.uid!==msg.uid||x.revision!==msg.revision),serial:old.serial+1}));return;
        }
        if(type==='reel:checked'&&reelWatching.current&&Array.isArray(msg.ids)&&Array.isArray(msg.available)){
          const ids=new Set(msg.ids),allowed=new Set(msg.available);
          setReelDiscovery(old=>({...old,authors:old.authors.filter(x=>!ids.has(reelKey(x.uid,x.revision))||allowed.has(reelKey(x.uid,x.revision))),serial:old.serial+1}));return;
        }
        if(type==='reel:discovery'&&msg.query===reelSearch.current.query&&msg.category===reelSearch.current.category&&reelWatching.current&&Array.isArray(msg.authors)&&ownedUserRef.current&&!sendSessionRef.current.locked){
          const authors:ReelAuthor[]=[];
          for(const value of msg.authors.slice(0,30)){
            const p=value as Pick<UserPublicProfile,'uid'|'displayName'|'identityKeyPub'|'ecdhKeyPub'|'keyFingerprint'>&{revision:number};
            if(!p||!/^pk_[a-f0-9]{32}$/.test(p.uid)||typeof p.displayName!=='string'||p.displayName.length>64||typeof p.identityKeyPub!=='string'||p.identityKeyPub.length>512||typeof p.ecdhKeyPub!=='string'||p.ecdhKeyPub.length>512||typeof p.keyFingerprint!=='string'||!Number.isSafeInteger(p.revision)||blockedUidSetRef.current.has(p.uid)||deletedPeerRef.current.has(p.uid))continue;
            if(statusDirectory.current.size>=600)statusDirectory.current.delete(statusDirectory.current.keys().next().value!);
            statusDirectory.current.set(p.uid,p);authors.push({uid:p.uid,displayName:p.displayName,revision:p.revision,category:isStatusCategory(value.category)?value.category:undefined,caption:typeof value.caption==='string'?value.caption.slice(0,300):undefined,duration:validReelDuration(value.duration)?value.duration:undefined});
          }
          setReelDiscovery(old=>{const merged=new Map((msg.offset===0?[]:old.authors).map(a=>[reelKey(a.uid,a.revision),a]));for(const a of authors)merged.set(reelKey(a.uid,a.revision),a);const cursor=Number.isSafeInteger(msg.nextOffset)?Number(msg.nextOffset):null;return {authors:[...merged.values()].slice(-150),nextOffset:cursor,serial:old.serial+1};});return;
        }
        if(type==='status:discovery'&&Array.isArray(msg.authors)&&ownedUserRef.current&&!sendSessionRef.current.locked){
          const authors:PublicStatusAuthor[]=[];
          for(const value of msg.authors.slice(0,30)){
            const p=value as Pick<UserPublicProfile,'uid'|'displayName'|'identityKeyPub'|'ecdhKeyPub'|'keyFingerprint'>&{revision:number};
            if(!p||!/^pk_[a-f0-9]{32}$/.test(p.uid)||typeof p.displayName!=='string'||p.displayName.length>64||typeof p.identityKeyPub!=='string'||p.identityKeyPub.length>512||typeof p.ecdhKeyPub!=='string'||p.ecdhKeyPub.length>512||typeof p.keyFingerprint!=='string'||!Number.isSafeInteger(p.revision)||blockedUidSetRef.current.has(p.uid)||deletedPeerRef.current.has(p.uid))continue;
            if(statusDirectory.current.size>=600)statusDirectory.current.delete(statusDirectory.current.keys().next().value!);
            statusDirectory.current.set(p.uid,p);authors.push({uid:p.uid,displayName:p.displayName,revision:p.revision});
          }
          setStatusDiscovery(old=>({authors,nextOffset:Number.isSafeInteger(msg.nextOffset)?Number(msg.nextOffset):null,serial:old.serial+1}));return;
        }
        if(type==='push:status'){backgroundPushStatus(msg.enabled===true);return;}
        if (type === 'auth:ready') {
          if(registeredWsRef.current!==ws||!reelConnectedAt.current)reelConnectedAt.current=Date.now();registeredWsRef.current = ws;setStatusConnectionEpoch(n=>n+1);
          const ended=endedCallRef.current;endedCallRef.current=null;
          if(ended)ws.send(JSON.stringify({type:'call:resume',targetUid:ended.peerUid,callId:ended.callId,resumeKey:ended.key,end:true}));
          const resume=resumeCallRef.current;
          if(resume&&activeCallRef.current?.callId===resume.callId)ws.send(JSON.stringify({type:'call:resume',targetUid:resume.peerUid,callId:resume.callId,resumeKey:resume.key}));
          if(typeof msg.uid==='string')configureBackgroundCalls(msg.uid,msg.pushPublicKey,message=>{if(wsRef.current===ws&&registeredWsRef.current===ws&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(message));});
          flushOutboxRef.current();
          const peer = activePeerUidRef.current;
          if (peer && peer !== ECHO_BOT_UID && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'presence:query', targetUid: peer }));
          return;
        }

        if (type === 'session:revoked') {
          cleanupCallMedia();
          setActiveCall(null);
          forgetOfflineLinked();setLinkedPcSession(null);
          setPcDeviceIdentity(null);
          setProfile(null);
          setPrivateSettings(null);
          registeredWsRef.current = null;
          transport.closeAll();
          setContacts([]);
          setBlockedList([]);
          setCallHistory([]);
          setLinkedDevices([]);
          setAuthError('This PC was removed from Linked Devices.');
          return;
        }

        if (type === 'devices:updated') {
          void refreshServerDevices();
          return;
        }

        if(type==='presence:pong')return;
        if (type === 'presence:update') {
          const uid = String(msg.uid || '');
          if (!uid) return;
          if(msg.online===true){
            if(!onlinePeersRef.current.has(uid)){
              onlinePeersRef.current.add(uid);
              const prefix=activeUidRef.current+':'+uid;
              for(const key of outboxAttemptRef.current.keys())if(key===prefix||key.startsWith(prefix+':'))outboxAttemptRef.current.delete(key);
              flushOutboxRef.current();
            }
          }else onlinePeersRef.current.delete(uid);
          setPresenceMap((prev) => ({
            ...prev,
            [uid]: {
              online: Boolean(msg.online),
              lastSeenAt: typeof msg.lastSeenAt === 'number' ? msg.lastSeenAt : null,
              hidden: Boolean(msg.hidden),
              typing: prev[uid]?.typing,
            },
          }));
          return;
        }

        if (type === 'typing:update') {
          const fromUid = String(msg.fromUid || '');
          if (!fromUid) return;
          setPresenceMap((prev) => ({
            ...prev,
            [fromUid]: {
              ...(prev[fromUid] || { online: false, lastSeenAt: null, hidden: true }),
              typing: Boolean(msg.isTyping),
            },
          }));
          return;
        }

        if (type === 'call:silenced_unknown') {
          const fromUid = String(msg.fromUid || '');
          const fromName = String(msg.fromName || 'Unknown Caller');
          void logCallRecord({
            peerUid: fromUid,
            peerName: fromName,
            mediaType: msg.mediaType === 'video' ? 'video' : 'audio',
            direction: 'incoming',
            outcome: 'silenced',
            durationSeconds: 0,
            sasCode: '',
          });
          return;
        }

        if (type === 'call:incoming') {
          const callCrypto = await import('../crypto/paksapCallCrypto');
          const fromUid = String(msg.fromUid || '');
          if(blockedUidSetRef.current.has(fromUid)||deletedPeerRef.current.has(fromUid)||isPendingContact(contactsRef.current.find(c=>c.contactUid===fromUid)))return;
          if(profileRef.current?.privacyCalls!=='everyone'&&!contactsRef.current.some(c=>c.contactUid===fromUid))return;
          if ((activeCallRef.current && activeCallRef.current.status !== 'idle')||document.querySelector('[data-group-call-active="true"]')) {
            ws.send(JSON.stringify({ type: 'call:busy', targetUid: fromUid, callId: msg.callId }));
            return;
          }
          pendingIceCallIdRef.current = String(msg.callId || '');
          pendingIcePeerRef.current=fromUid;
          pendingIceCandidatesRef.current = [];
          const contactMatch = contacts.find((c) => c.contactUid === fromUid);
          const peerProfile = peerProfiles[fromUid];
          const verifiedSig =
            typeof msg.identityKeyPub === 'string' && typeof msg.signature === 'string'
              ? await callCrypto.verifyCallPayload(
                  `${msg.callId}:${msg.ephemeralCallPub}`,
                  msg.signature,
                  msg.identityKeyPub
                )
              : false;

          setActiveCall({
            callId: String(msg.callId || `call_${Date.now()}`),
            peerUid: fromUid,
            peerName: contactMatch?.alias || String(msg.fromName || 'Paksap Peer'),
            peerPhoto: peerProfile?.photoUrl || '',
            peerIdentityPub: typeof msg.identityKeyPub === 'string' ? msg.identityKeyPub : undefined,
            mediaType: msg.mediaType === 'video' ? 'video' : 'audio',
            direction: 'incoming',
            status: 'ringing',
            startedAtMs: null,
            sasCode: verifiedSig ? 'READY' : 'UNVERIFIED',
            frameCipherMode: 'DTLS-SRTP + ECDH Session Key',
            isMicMuted: false,
            isCameraOff: msg.mediaType !== 'video',
            isScreenSharing: false,
            isSpeakerMuted: false,
            incomingOfferSdp: msg.sdp as RTCSessionDescriptionInit,
            incomingEphemeralPub: String(msg.ephemeralCallPub || ''),
            incomingSignature: String(msg.signature || ''),
          });
          startRingtone('incoming');
          return;
        }

        if(type==='call:resumed'||type==='call:restart_request'||type==='call:restart_offer'||type==='call:restart_answer'){
          const cur=activeCallRef.current,pc=pcRef.current;
          if(!cur||!pc||cur.callId!==msg.callId||cur.peerUid!==msg.fromUid||!cur.startedAtMs)return;
          if(type==='call:resumed'){if(msg.peerOnline===true)restartCallRef.current();return;}
          if(type==='call:restart_request'){if(cur.direction==='outgoing')restartCallRef.current(true);return;}
          try{
            const sdp=msg.sdp as RTCSessionDescriptionInit;
            if(type==='call:restart_offer'&&cur.direction==='incoming'&&sdp?.type==='offer'){
              await pc.setRemoteDescription(sdp);if(pcRef.current!==pc)return;
              for(const cand of pendingIceCandidatesRef.current.splice(0))await pc.addIceCandidate(cand).catch(()=>{});
              const answer=await pc.createAnswer();await pc.setLocalDescription(answer);
              if(pcRef.current===pc&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'call:restart_answer',targetUid:cur.peerUid,callId:cur.callId,sdp:pc.localDescription}));
            }else if(type==='call:restart_answer'&&cur.direction==='outgoing'&&sdp?.type==='answer'&&pc.signalingState==='have-local-offer'){
              await pc.setRemoteDescription(sdp);for(const cand of pendingIceCandidatesRef.current.splice(0))await pc.addIceCandidate(cand).catch(()=>{});
            }
          }catch{setCallReconnectNotice('Connection interrupted. Retrying…');}
          return;
        }

        if (type === 'call:answer') {
          const callCrypto = await import('../crypto/paksapCallCrypto');
          const pc = pcRef.current;
          if (
            !pc ||
            !activeCallRef.current ||
            String(msg.callId || '') !== activeCallRef.current.callId || String(msg.fromUid||'')!==activeCallRef.current.peerUid ||
            String(msg.callId || '') !== pendingIceCallIdRef.current
          ) return;
          if(processingAnswerRef.current===pc||pc.signalingState!=='have-local-offer')return;
          processingAnswerRef.current=pc;
          const answeringCallId=activeCallRef.current.callId;
          stopRingtone();
          try {
            if (typeof msg.ephemeralCallPub === 'string' && callEphPrivRef.current) {
              const { frameKeyBytes, sasCode } = await callCrypto.deriveCallSessionSecrets(
                callEphPrivRef.current,
                msg.ephemeralCallPub,
                activeCallRef.current.callId
              );
              callFrameKeyRef.current = frameKeyBytes;
              setActiveCall((prev) =>
                prev
                  ? {
                      ...prev,
                      status: pc.connectionState==='connected'?'connected':'connecting',
                      startedAtMs: pc.connectionState==='connected'?Date.now():null,
                      sasCode,
                      frameCipherMode: 'DTLS-SRTP + ECDH-256 SAS',
                    }
                  : null
              );
            } else {
              setActiveCall((prev) =>
                prev ? { ...prev, status: pc.connectionState==='connected'?'connected':'connecting', startedAtMs: pc.connectionState==='connected'?Date.now():null } : null
              );
            }
            if(pcRef.current!==pc||activeCallRef.current?.callId!==answeringCallId)return;
            await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit));
            for (const cand of pendingIceCandidatesRef.current) {
              await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(()=>{});
            }
            pendingIceCandidatesRef.current = [];
          } catch(error) {
            if(pcRef.current===pc){
              if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'call:hangup',targetUid:activeCallRef.current?.peerUid,callId:msg.callId}));
              setAuthError('Could not complete call setup. Please update PAKSAP on both devices and try again.');
              cleanupCallMedia();setActiveCall(null);
            }
          } finally {if(processingAnswerRef.current===pc)processingAnswerRef.current=null;}
          return;
        }

        if (type === 'call:ice') {
          const pc = pcRef.current;
          const cand = msg.candidate as RTCIceCandidateInit | undefined;
          const incomingCallId = String(msg.callId || '');
          if (!cand || !incomingCallId || incomingCallId !== pendingIceCallIdRef.current || msg.fromUid!==pendingIcePeerRef.current) return;
          if (pc && pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch((error) => {
              if(activeCallRef.current?.startedAtMs&&pendingIceCandidatesRef.current.length<128)pendingIceCandidatesRef.current.push(cand);
            });
          } else if (pendingIceCandidatesRef.current.length < 128) {
            pendingIceCandidatesRef.current.push(cand);
          }
          return;
        }

        if (type === 'call:decline' || type === 'call:busy' || type === 'call:hangup' || type==='call:unavailable') {
          const cur = activeCallRef.current;
          if(!cur||String(msg.callId||'')!==cur.callId||String(msg.fromUid||'')!==cur.peerUid)return;
          if(type==='call:unavailable')setAuthError(cur.peerName+' is offline or unavailable. Call again when they are online.');
          else if(type==='call:busy')setAuthError(cur.peerName+' is on another call.');
          else if(type==='call:decline')setAuthError('Call declined.');
          if (cur) {
            const dur = cur.startedAtMs ? Math.floor((Date.now() - cur.startedAtMs) / 1000) : 0;
            void logCallRecord({
              peerUid: cur.peerUid,
              peerName: cur.peerName,
              mediaType: cur.mediaType,
              direction: cur.direction,
              outcome:
                type === 'call:decline'
                  ? 'declined'
                  : cur.status === 'connected'
                  ? 'connected'
                  : 'missed',
              durationSeconds: dur,
              sasCode: cur.sasCode,
            });
          }
          cleanupCallMedia();
          setActiveCall(null);
          return;
        }

        if (type === 'call:upgrade_video') {
          setActiveCall((prev) => (prev ? { ...prev, mediaType: 'video' } : null));
          return;
        }

        // Direct Room Signaling Handlers
        if (type === 'room:peers' && Array.isArray(msg.peers) && msg.peers.length > 0) {
          const callCrypto = await import('../crypto/paksapCallCrypto');
          const peer = msg.peers[0] as {
            peerId: string;
            displayName: string;
            ecdhKeyPub: string;
          };
          roomTargetPeerIdRef.current = peer.peerId;
          const pc = pcRef.current;
          if (pc && callEphPrivRef.current) {
            const { frameKeyBytes, sasCode } = await callCrypto.deriveCallSessionSecrets(
              callEphPrivRef.current,
              peer.ecdhKeyPub,
              String(msg.roomId || 'room')
            );
            callFrameKeyRef.current = frameKeyBytes;
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            ws.send(
              JSON.stringify({
                type: 'room:signal',
                targetPeerId: peer.peerId,
                signal: { kind: 'offer', sdp: offer },
              })
            );
            setActiveCall((prev) =>
              prev
                ? {
                    ...prev,
                    peerName: peer.displayName,
                    sasCode,
                    status: 'connecting',
                  }
                : null
            );
          }
          return;
        }

        if (type === 'room:peer_joined' && msg.peer && typeof msg.peer === 'object') {
          const callCrypto = await import('../crypto/paksapCallCrypto');
          const peer = msg.peer as { peerId: string; displayName: string; ecdhKeyPub: string };
          roomTargetPeerIdRef.current = peer.peerId;
          if (callEphPrivRef.current && peer.ecdhKeyPub) {
            const { frameKeyBytes, sasCode } = await callCrypto.deriveCallSessionSecrets(
              callEphPrivRef.current,
              peer.ecdhKeyPub,
              String(msg.roomId || 'room')
            );
            callFrameKeyRef.current = frameKeyBytes;
            setActiveCall((prev) =>
              prev ? { ...prev, peerName: peer.displayName, sasCode } : null
            );
          }
          return;
        }

        if (type === 'room:signal' && msg.signal && typeof msg.signal === 'object') {
          const sig = msg.signal as {
            kind: string;
            sdp?: RTCSessionDescriptionInit;
            candidate?: RTCIceCandidateInit;
          };
          const pc = pcRef.current;
          const fromPeerId = String(msg.fromPeerId || '');
          roomTargetPeerIdRef.current = fromPeerId;
          if (!pc) return;

          if (sig.kind === 'offer' && sig.sdp) {
            await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            ws.send(
              JSON.stringify({
                type: 'room:signal',
                targetPeerId: fromPeerId,
                signal: { kind: 'answer', sdp: answer },
              })
            );
            setActiveCall((prev) =>
              prev ? { ...prev, status: 'connected', startedAtMs: Date.now() } : null
            );
          } else if (sig.kind === 'answer' && sig.sdp) {
            await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
            setActiveCall((prev) =>
              prev ? { ...prev, status: 'connected', startedAtMs: Date.now() } : null
            );
          } else if (sig.kind === 'ice' && sig.candidate) {
            await pc.addIceCandidate(new RTCIceCandidate(sig.candidate)).catch(() => {});
          }
          return;
        }

        if (type === 'room:peer_left') {
          setActiveCall((prev) =>
            prev ? { ...prev, status: 'calling', startedAtMs: null } : null
          );
          setRemoteStream(null);
        }
      };

      ws.onmessage=(event)=>{
        lastSignalAt=Date.now();
        signalQueue=signalQueue.then(()=>handleSignalMessage(event)).catch((error)=>console.warn('Signalling message failed:',error instanceof Error?error.message:error));
      };

      ws.onclose = (event) => {
        if(!closedByUnmount&&event.code===4003&&isOwnedUser(firebaseUser)){invalidateOwnedSession(firebaseUser,'This PAKSAP login expired or was signed out. Sign in again.');return;}
        if(wsRef.current===ws)for(const listener of groupListenersRef.current)listener({type:'group:disconnected'});
        if(ownedSocketChallengeRef.current?.socket===ws)ownedSocketChallengeRef.current=null;
        if (registeredWsRef.current === ws) {registeredWsRef.current = null;reelConnectedAt.current=0;setReelDiscovery({authors:[],nextOffset:null,serial:0});onlinePeersRef.current.clear();setPresenceMap({});}
        rejectPendingFileAcks('The signaling connection closed during file transfer.');
        if (p2pTransportRef.current === transport) { transport.closeAll(); p2pTransportRef.current = null; }
        if (!closedByUnmount) {
          reconnectTimer = window.setTimeout(connect, 2000);
        }
      };
    };

    const refreshConnection=()=>{
      if(!navigator.onLine||(document.visibilityState==='hidden'&&!activeCallRef.current?.startedAtMs))return;
      const ws=wsRef.current;
      if(ws?.readyState===WebSocket.OPEN&&registeredWsRef.current===ws){
        if(Date.now()-lastSignalAt>45000){ws.close();return;}
        ws.send(JSON.stringify({type:'presence:ping'}));
        for(const contact of contactsRef.current)if(contact.contactUid!==ECHO_BOT_UID)ws.send(JSON.stringify({type:'presence:query',targetUid:contact.contactUid}));
        flushOutboxRef.current();
      }else if(!ws||ws.readyState===WebSocket.CLOSED){if(reconnectTimer!==null)window.clearTimeout(reconnectTimer);connect();}
    };
    const heartbeat=window.setInterval(()=>{const ws=wsRef.current;if((document.visibilityState==='visible'||activeCallRef.current?.startedAtMs)&&ws?.readyState===WebSocket.OPEN&&registeredWsRef.current===ws){if(Date.now()-lastSignalAt>45000)ws.close();else ws.send(JSON.stringify({type:'presence:ping'}));}},15000);
    const wentOffline=()=>{onlinePeersRef.current.clear();setPresenceMap({});wsRef.current?.close();};
    window.addEventListener('offline',wentOffline);
    window.addEventListener('online',refreshConnection);
    document.addEventListener('visibilitychange',refreshConnection);
    connect();
    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener('online',refreshConnection);
      window.removeEventListener('offline',wentOffline);
      document.removeEventListener('visibilitychange',refreshConnection);
      closedByUnmount = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      rejectPendingFileAcks('The PAKSAP session ended during file transfer.');
      p2pTransportRef.current?.closeAll();
      p2pTransportRef.current = null;
      if (wsRef.current) wsRef.current.close();
    };
  }, [activeUid, linkedPcSession?.deviceId, firebaseUser]); // Reconnect when authenticated identity changes

  // Sync registration, privacy, contacts, and block list to WebSocket server whenever changed
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !activeUid || !profile || !activeIdentity) {
      return;
    }
    if(isOwnedUser(firebaseUser)){void registerOwnedSocket(ws,firebaseUser);return;}
    void (async () => {
      try {
        const idToken = '';
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(
          JSON.stringify({
            type: 'auth:register',
            uid: activeUid,
            idToken,
            deviceId: linkedPcSession?.deviceId || primaryDeviceId || '',
            pcSessionToken: linkedPcSession?.pcSessionToken || '',
            paksapCode: profile.paksapCode,
            displayName: profile.displayName,
            keyFingerprint: activeIdentity.keyFingerprint,
            identityKeyPub: activeIdentity.identitySignPub,
            ecdhKeyPub: activeIdentity.ecdhPub,
            privacy: {
              privacyLastSeen: profile.privacyLastSeen,
              privacyPhoto: profile.privacyPhoto,
              privacyAbout: profile.privacyAbout,
              privacyCalls: profile.privacyCalls,
              readReceipts: profile.readReceipts,
            },
            contacts: contacts.filter(c=>!isPendingContact(c)).map((c) => c.contactUid),
            blocked: [...blockedUidSetRef.current],
          })
        );
      } catch (error) {
        console.error('WebSocket authentication token could not be obtained:', error);
      }
    })();
  }, [activeUid, profile, activeIdentity, contacts, blockedList, linkedPcSession, primaryDeviceId, firebaseUser]);

  // Query active peer presence when switching chats
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !activePeerUid || activePeerUid === ECHO_BOT_UID) {
      return;
    }
    ws.send(JSON.stringify({ type: 'presence:query', targetUid: activePeerUid }));
  }, [activePeerUid]);

  // Establish a direct data channel only when the peer is reported online.
  useEffect(() => {
    if (!activePeerUid || activePeerUid === ECHO_BOT_UID || !presenceMap[activePeerUid]?.online) return;
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    const transport = p2pTransportRef.current;
    if (!transport || transport.isConnected(activePeerUid)) return;
    void transport.connect(activePeerUid).catch((error) => {
      console.warn('Could not establish P2P chat channel:', error instanceof Error ? error.message : error);
    });
  }, [activePeerUid, presenceMap[activePeerUid]?.online]);

  // Load encrypted local-only message history. No Firestore message listener exists.
  useEffect(() => {
    if (!authReady || !activeUid || !activeIdentity || !activePeerUid) return;
    if (activePeerUid === ECHO_BOT_UID) { setMessages(echoMessages); return; }
    let cancelled = false;
    setMessages([]);
    const conversationId = getDeterministicConvId(activeUid, activePeerUid);
    setDisappearingSeconds(ownedWorkspaceRef.current?.disappearing[conversationId] ?? privateSettings?.defaultDisappearingSeconds ?? 0);
    void (async()=>{await burnRows(activeUid,activePeerUid,true);await syncRetention(activeUid,activePeerUid).catch(()=>{});return readLocalMessages<PaksapLocalMessage>(conversationId, activeUid);})().then(async (rows) => {
      if (cancelled) return;
      const now = Date.now();
      // Remove locally cached ciphertext for expired attachment messages when
      // the conversation is next opened; no cloud cleanup is involved.
      for (const row of rows) {
        if (!row.payload?.envelope?.expiresAtMs || row.payload.envelope.expiresAtMs > now) continue;
        await purgeBurnedAttachment(row.payload);
        await deleteLocalMessage(row.id);
      }
      const restored: DecryptedMessage[] = rows
        .filter((row) => row.payload && !row.payload.burned && typeof row.payload.plaintext === 'string' && ((row.payload.voiceRecallState==='withdrawn'&&isP2PEnvelope({...row.payload.envelope,ciphertext:'withdrawn'}))||isP2PEnvelope(row.payload.envelope)))
        .filter((row) => !['group_update','profile_media','message_control'].includes(row.payload.envelope.msgType)&&(!row.payload.envelope.expiresAtMs || row.payload.envelope.expiresAtMs > now))
        .map((row) => ({
          id: row.payload.envelope.id, senderUid: row.payload.envelope.senderUid,
          recipientUid: row.payload.envelope.recipientUid, plaintext: row.payload.plaintext,
          msgType: row.payload.envelope.msgType, status: row.payload.envelope.status,
          verifiedSignature: row.payload.verifiedSignature, ratchetCounter: row.payload.envelope.ratchetCounter,
          expiresAtMs: row.payload.envelope.expiresAtMs, retention:row.payload.envelope.retention, createdAtMs: row.payload.envelope.createdAtMs,
          fileTransferComplete: row.payload.fileTransferComplete,
          voiceRecallState: row.payload.voiceRecallState,
          reaction: row.payload.reaction, edited:row.payload.edited,editState:row.payload.editState,
          ...(row.payload.pendingDelivery ? { status: 'queued' as const } : {}),
        }));
      if(cancelled)return;
      setMessages((previous) => {
        const known = new Set(rows.map((row) => row.payload.envelope.id));
        return [...restored, ...previous.filter((message) => !known.has(message.id) &&
          ((message.senderUid === activeUid && message.recipientUid === activePeerUid) ||
           (message.senderUid === activePeerUid && message.recipientUid === activeUid)))]
          .sort((a, b) => a.createdAtMs - b.createdAtMs);
      });
    }).catch((error) => {
      console.error('Could not restore encrypted local message history:', error);
      if (!cancelled) setMessages([]);
    });
    return () => { cancelled = true; };
  }, [authReady, activeUid, activeIdentity, activePeerUid, echoMessages, privateSettings?.defaultDisappearingSeconds]);

  // Reconcile account-wide deletion markers and settings when a chat is open.
  useEffect(()=>{
    if(!activeUid||!activeIdentity||!activePeerUid||activePeerUid===ECHO_BOT_UID)return;
    let busy=false,stopped=false;
    const refresh=async()=>{
      if(busy||stopped||activeUidRef.current!==activeUid)return;
      busy=true;
      try{await syncRetention(activeUid,activePeerUid);}catch{/* Reconcile on reconnect. */}
      finally{busy=false;}
    };
    const timer=window.setInterval(()=>void refresh(),5000);
    window.addEventListener('online',refresh);
    return()=>{stopped=true;clearInterval(timer);window.removeEventListener('online',refresh);};
  },[activeUid,activePeerUid,activeIdentity]);

  // Expire disappearing messages while the conversation remains open. The
  // history loader also performs this cleanup on the next open, covering time
  // spent with the app suspended or closed.
  useEffect(() => {
    if (!activeUid || !activePeerUid || activePeerUid === ECHO_BOT_UID) return;
    const expiries = messages
      .map(message => message.expiresAtMs)
      .filter((expiresAtMs): expiresAtMs is number => Number.isFinite(expiresAtMs) && expiresAtMs > 0);
    if (!expiries.length) return;
    const nextExpiry = Math.min(...expiries);
    const timer = window.setTimeout(() => {
      const now = Date.now();
      const expired = messages.filter(message => message.expiresAtMs > 0 && message.expiresAtMs <= now);
      void Promise.all(expired.map(async message => {
        if (message.msgType === 'file' && message.plaintext.startsWith('PAKSAP_FILE_V1:')) {
          try {
            const manifest = JSON.parse(message.plaintext.slice('PAKSAP_FILE_V1:'.length)) as PaksapFileManifest;
            if (isValidFileManifest(manifest)) await deleteEncryptedFile(manifest);
          } catch { /* malformed expired descriptor; still remove its message row */ }
        }
        await deleteLocalMessage(`${activeUid}:${message.id}`);
      })).catch(error => console.warn('Could not fully purge expired local messages:', error));
      setMessages(previous => previous.filter(message => !message.expiresAtMs || message.expiresAtMs > now));
    }, Math.max(0, nextExpiry - Date.now() + 25));
    return () => window.clearTimeout(timer);
  }, [activeUid, activePeerUid, messages]);

  // --- Actions ---
  const signInOwned = async (input:{username:string;password:string;displayName?:string;legacyMigration?:boolean}, register:boolean) => {
    const attempt=++authAttemptRef.current;
    setAuthReady(true);setAuthError('');setSigningIn(true);
    try {
      const user=await authenticateOwned(input,register);
      if(authAttemptRef.current!==attempt)return false;
      forgetOfflineLinked();
      ownedUserRef.current=user;
      setProfile(null); setPrivateSettings(null);setIdentityBundle(null);setPeerProfiles({});setContacts([]);setBlockedList([]);setCallHistory([]);setMessages([]);setLinkedDevices([]);setPrimaryDeviceId(null);setActivePeerUid(ECHO_BOT_UID);setIsAppLocked(false);setPresenceMap({});setP2pConnectionMap({});ownedWorkspaceRef.current=null;
      setFirebaseUser(user);setRecoveryOwnerId(undefined);return true;
    }catch(error){if(authAttemptRef.current===attempt)setAuthError(error instanceof Error?error.message:'PAKSAP sign-in failed.');return false;}
    finally{if(authAttemptRef.current===attempt)setSigningIn(false);}
  };

  const recoverPrimaryBrowser=async(password?:string):Promise<void>=>{
    const user=ownedUserRef.current;
    if(!user||!recoveryFingerprint){setAuthError('Sign in again before activating this browser.');return;}
    setSigningIn(true);
    try{
      if(!password||user.signInMethod!=='password')throw new Error('Enter your PAKSAP passphrase.');
      const credential={password};
      if(ownedUserRef.current!==user)throw new Error('The account changed; sign in again.');
      // Reuse an existing local identity if possible. Never overwrite one with
      // an unrelated key; use a separate pending record for a brand-new device.
      let bundle=await loadOwnedIdentity(user.uid);
      if(!bundle){bundle=await loadPendingRecovery(user.uid)||await generateIdentityBundle();await savePendingRecovery(user.uid,bundle);}
      const recovered=await recoverOwnedIdentity(user,bundle,recoveryFingerprint,credential);
      if(recovered.identityKeyPub!==bundle.identitySignPub||recovered.ecdhKeyPub!==bundle.ecdhPub)throw new Error('Recovered keys could not be verified.');
      await saveOwnedIdentity(user.uid,bundle);await clearPendingRecovery(user.uid);
      if(ownedUserRef.current===user)location.reload();
    }catch(error){setAuthError(error instanceof Error?error.message:'Browser activation failed.');}
    finally{setSigningIn(false);}
  };

  const signOut = async () => {
    if(activeCallRef.current)hangupCall();
    if(activeUidRef.current&&viewedPeerRef.current)await burnRows(activeUidRef.current,viewedPeerRef.current).catch(()=>{});
    await disableBackgroundCalls();
    if (isLinkedPcSession) {
      await logoutLinkedPc();
      return;
    }
    cleanupCallMedia();
    setActiveCall(null);
    if(isOwnedUser(firebaseUser)){
      try {await logoutOwned(firebaseUser);}catch(error){setAuthError(error instanceof Error?error.message:'Logout failed.');return;}
      ownedUserRef.current=null;ownedWorkspaceRef.current=null;setRecoveryOwnerId(undefined);setAuthError('');setFirebaseUser(null);setMessages([]);setContacts([]);setBlockedList([]);setCallHistory([]);setPeerProfiles({});setProfile(null);setIdentityBundle(null);setPrivateSettings(null);setPrimaryDeviceId(null);setLinkedDevices([]);setActivePeerUid(ECHO_BOT_UID);setIsAppLocked(false);setPresenceMap({});setP2pConnectionMap({});
      return;
    }
    setFirebaseUser(null);
  };

  const addContactByCode = async (
    code: string,
    alias?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!firebaseUser || !profile) return { ok: false, error: 'Sign in required.' };
    const rawCode=code.trim().toUpperCase().replace(/^#/, '');
    const cleanCode=/^\d{1,39}$/.test(rawCode)?'PK-'+BigInt(rawCode).toString().padStart(6,'0'):rawCode;
    if (cleanCode === profile.paksapCode) {
      return { ok: false, error: 'You cannot add your own Paksap code.' };
    }
    try {
      {
        const user=firebaseUser;
        const peer=await lookupOwnedPeer(user,'code',cleanCode);
        if(peer.uid===user.uid)throw new Error('Cannot add your own account.');
        const contact:ContactEntry={id:peer.uid,ownerId:user.uid,contactUid:peer.uid,alias:(alias||peer.displayName).slice(0,64),outboundUnconfirmed:true,
          paksapCode:peer.paksapCode,verifiedFingerprint:peer.keyFingerprint,isVerified:false,isMuted:false,
          photoUrl:peer.photoUrl,about:peer.about,ecdhKeyPub:peer.ecdhKeyPub,identityKeyPub:peer.identityKeyPub,
          liveKeyFingerprint:peer.keyFingerprint,privacyLastSeen:peer.privacyLastSeen,privacyPhoto:peer.privacyPhoto,
          privacyAbout:peer.privacyAbout,privacyCalls:peer.privacyCalls,readReceipts:peer.readReceipts};
        await updateOwnedWorkspace(user,w=>({...w,contacts:[...w.contacts.filter(c=>c.contactUid!==peer.uid),contact],removedContacts:(w.removedContacts||[]).filter(uid=>uid!==peer.uid),ignoredContacts:(w.ignoredContacts||[]).filter(uid=>uid!==peer.uid)}));
        deletedPeerRef.current.delete(peer.uid);setActivePeerUid(peer.uid);
        const media=ownedWorkspaceRef.current?.profileMedia;
        if(media?.shared&&profileRef.current?.privacyPhoto!=='nobody')void sendMessage(PROFILE_MEDIA_PREFIX+JSON.stringify(media),'profile_media',peer.uid);
        return {ok:true};
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to add contact.' };
    }
  };

  const currentPeerKey=async(contact:ContactEntry):Promise<string|undefined>=>{
    if(!isOwnedUser(firebaseUser)||contact.isEchoBot||!navigator.onLine)return contact.ecdhKeyPub;
    const user=firebaseUser;
    let peer:UserPublicProfile;try{peer=await lookupOwnedPeer(user,'uid',contact.contactUid);}catch(error){if(contact.ecdhKeyPub&&((error instanceof AccountHttpError&&error.status===404)||isAccountConnectivityError(error)))return contact.ecdhKeyPub;throw error;}
    if(ownedUserRef.current!==user)throw new Error('Your account changed. Try again.');
    setPeerProfiles(prev=>({...prev,[peer.uid]:peer}));
    if(contact.verifiedFingerprint&&contact.verifiedFingerprint!==peer.keyFingerprint)throw new Error('This contact’s encryption identity changed. Open the safety code and verify before sending or calling.');
    return peer.ecdhKeyPub;
  };

  const discoverPublicStatuses=useCallback((offset=0)=>{
    const ws=wsRef.current;if(ws?.readyState===WebSocket.OPEN&&registeredWsRef.current===ws&&ownedUserRef.current&&!sendSessionRef.current.locked)ws.send(JSON.stringify({type:'status:discover',offset}));
  },[]);
  const announcePublicStatus=useCallback((enabled:boolean,revision:number)=>{
    const ws=wsRef.current;if(ws?.readyState===WebSocket.OPEN&&registeredWsRef.current===ws&&ownedUserRef.current&&(!enabled||!sendSessionRef.current.locked))ws.send(JSON.stringify({type:'status:announce',enabled,revision}));
  },[]);
  useEffect(()=>{if(isAppLocked)announcePublicStatus(false,0);},[isAppLocked,announcePublicStatus]);
  const announceReel=useCallback((items:ReelDescriptor[],policy:StatusPolicy)=>{
    const ws=wsRef.current;const enabled=items.length>0&&policy.audience!=='nobody'&&!sendSessionRef.current.locked;
    if(ws?.readyState===WebSocket.OPEN&&registeredWsRef.current===ws&&ownedUserRef.current)ws.send(JSON.stringify({type:'reel:announce',items:enabled?items.map(({revision,category,caption,duration})=>({revision,category,caption,duration})):[],audience:policy.audience}));
  },[]);
  const reelAuthorReady=useCallback(()=>!!registeredWsRef.current&&registeredWsRef.current.readyState===WebSocket.OPEN&&isReelAuthorReady(reelConnectedAt.current),[]);
  const discoverReels=useCallback((offset=0,query='',category='')=>{
    if(query!==reelSearch.current.query||category!==reelSearch.current.category){setReelDiscovery({authors:[],nextOffset:null,serial:0});}reelSearch.current={query,category};
    const ws=wsRef.current;if(ws?.readyState===WebSocket.OPEN&&registeredWsRef.current===ws&&ownedUserRef.current&&!sendSessionRef.current.locked){reelWatching.current=true;ws.send(JSON.stringify({type:'reel:discover',offset,query,category}));}
  },[]);
  const checkReels=useCallback((ids:string[])=>{
    const ws=wsRef.current;if(reelWatching.current&&ws?.readyState===WebSocket.OPEN&&registeredWsRef.current===ws)ws.send(JSON.stringify({type:'reel:check',ids:ids.slice(0,150)}));
  },[]);
  const stopReels=useCallback(()=>{
    reelWatching.current=false;setReelDiscovery({authors:[],nextOffset:null,serial:0});
    const ws=wsRef.current;if(ws?.readyState===WebSocket.OPEN&&registeredWsRef.current===ws)ws.send(JSON.stringify({type:'reel:stop'}));
  },[]);
  useEffect(()=>{if(isAppLocked){announceReel([],{audience:'nobody'});stopReels();}},[isAppLocked,announceReel,stopReels]);
  const getStatusIdentity=async(peer:string)=>{
    const user=ownedUserRef.current;if(!user||!/^pk_[a-f0-9]{32}$/.test(peer))return;
    const contact=contactsRef.current.find(c=>c.contactUid===peer),cached=statusDirectory.current.get(peer);
    if(cached&&(!contact?.verifiedFingerprint||contact.verifiedFingerprint===cached.keyFingerprint))return cached;
    if(contact?.identityKeyPub&&contact.ecdhKeyPub&&contact.verifiedFingerprint)return {uid:peer,displayName:contact.alias,identityKeyPub:contact.identityKeyPub,ecdhKeyPub:contact.ecdhKeyPub,keyFingerprint:contact.verifiedFingerprint};
    const profile=await lookupOwnedPeer(user,'uid',peer);
    if(ownedUserRef.current!==user||contact?.verifiedFingerprint&&contact.verifiedFingerprint!==profile.keyFingerprint)return;
    if(statusDirectory.current.size>=600)statusDirectory.current.delete(statusDirectory.current.keys().next().value!);
    statusDirectory.current.set(peer,profile);return profile;
  };

  // Live-only encrypted transport. Use the cached, verified directory key; never
  // send social data to requests, unconfirmed contacts, or blocked contacts.
  const sendSocial = async(peerUid:string,packet:SocialPacket,guard:()=>boolean=()=>true):Promise<boolean>=>{
    const owner=activeUidRef.current,identity=activeIdentityRef.current,session=sendSessionRef.current;
    if(isStatusPacket(packet)){
      const socket=wsRef.current;
      const current=()=>!!owner&&!!identity&&activeUidRef.current===owner&&sendSessionRef.current===session&&!session.locked&&!blockedUidSetRef.current.has(peerUid)&&!deletedPeerRef.current.has(peerUid)&&guard()&&socket?.readyState===WebSocket.OPEN&&registeredWsRef.current===socket&&socket.bufferedAmount<LIVE_SOCKET_BUFFER_BYTES;
      if(!current()||!ownedUserRef.current||peerUid===owner)return false;
      try{
        const peer=await getStatusIdentity(peerUid),plaintext=SOCIAL_PREFIX+JSON.stringify(packet);
        if(!peer||!parseSocialPacket(plaintext)||!current())return false;
        const createdAtMs=nextMessageTime(),id='status_'+crypto.randomUUID(),expiresAtMs=createdAtMs+SOCIAL_ENVELOPE_TTL;
        const encrypted=await encryptMessageForPeer({senderUid:owner!,recipientUid:peerUid,plaintext,retentionBinding:socialBinding(id,createdAtMs,expiresAtMs),ratchetCounter:reserveRatchet(),senderIdentity:identity!,recipientEcdhPub:peer.ecdhKeyPub});
        const envelope:EncryptedMessageEnvelope={id,senderUid:owner!,recipientUid:peerUid,...encrypted,msgType:'status_update',status:'sent',createdAtMs,expiresAtMs};
        if(!current()||!canRelayEnvelope(envelope))return false;
        socket!.send(JSON.stringify({type:'chat:live-envelope',targetUid:peerUid,envelope}));return true;
      }catch{return false;}
    }
    const current=()=>{const c=contactsRef.current.find(x=>x.contactUid===peerUid);return !!c&&!c.isEchoBot&&!c.outboundUnconfirmed&&!isPendingContact(c)&&!blockedUidSetRef.current.has(peerUid)&&!deletedPeerRef.current.has(peerUid)&&activeUidRef.current===owner&&sendSessionRef.current===session&&!session.locked?c:undefined;};
    const contact=current(),socket=wsRef.current,transport=p2pTransportRef.current;
    if(!owner||!identity||!contact||peerUid===ECHO_BOT_UID||!guard())return false;
    const direct=transport?.isConnected(peerUid),relay=socket?.readyState===WebSocket.OPEN&&registeredWsRef.current===socket&&socket.bufferedAmount<LIVE_SOCKET_BUFFER_BYTES;
    if(!direct&&!relay)return false;
    const currentProfile=peerProfilesRef.current[peerUid];
    if(currentProfile&&contact.verifiedFingerprint!==currentProfile.keyFingerprint)return false;
    const key=currentProfile?.ecdhKeyPub||contact.ecdhKeyPub;
    const plaintext=SOCIAL_PREFIX+JSON.stringify(packet);
    if(!key||!parseSocialPacket(plaintext))return false;
    try{
      const createdAtMs=nextMessageTime(),id='social_'+crypto.randomUUID(),expiresAtMs=createdAtMs+SOCIAL_ENVELOPE_TTL;
      const encrypted=await encryptMessageForPeer({senderUid:owner,recipientUid:peerUid,plaintext,retentionBinding:socialBinding(id,createdAtMs,expiresAtMs),ratchetCounter:reserveRatchet(),senderIdentity:identity,recipientEcdhPub:key});
      if(!current()||!guard())return false;
      const envelope:EncryptedMessageEnvelope={id,senderUid:owner,recipientUid:peerUid,...encrypted,msgType:'social_update',status:'sent',createdAtMs,expiresAtMs};
      if(transport?.isConnected(peerUid)){try{await transport.sendWithBackpressure(peerUid,{kind:'paksap:message:v1',envelope});return true;}catch{/* Online encrypted relay fallback */}}
      if(!current()||!guard()||!socket||socket.readyState!==WebSocket.OPEN||registeredWsRef.current!==socket||socket.bufferedAmount>=LIVE_SOCKET_BUFFER_BYTES||!canRelayEnvelope(envelope))return false;
      socket.send(JSON.stringify({type:'chat:live-envelope',targetUid:peerUid,envelope}));return true;
    }catch{return false;}
  };

  const sendMessage = async (
    plaintext: string,
    msgType: 'text' | 'voice_note' | 'group_update' | 'profile_media' | 'message_control' = 'text', targetUid?:string
  ): Promise<{ ok: boolean; error?: string }> => {
    const trimmed = plaintext.trim();
    const peerAtSubmit=targetUid||selectedContact?.contactUid;
    const session=sendSessionRef.current;
    const sessionCurrent=()=>sendSessionRef.current===session&&!session.locked;
    // Validate outgoing text at submission, before queueing or encrypting it.
    if(msgType==='text'){const decision=evaluateMessageSafety(trimmed);if(decision!=='allow')return {ok:false,error:safetyNotice(decision)};}
    return sendQueueRef.current.run(async()=>{
    if(!sessionCurrent()||activeUidRef.current!==activeUid||!peerAtSubmit)return {ok:false,error:'Your account or lock state changed before sending.'};
    const contact=peerAtSubmit===ECHO_BOT_UID?mergedContacts[0]:contactsRef.current.find(c=>c.contactUid===peerAtSubmit);
    if (!trimmed || !activeUid || !activeIdentity || !contact||deletedPeerRef.current.has(contact.contactUid)) {
      return { ok: false, error: 'Select a contact and try again.' };
    }
    if (blockedUidSetRef.current.has(contact.contactUid)||isPendingContact(contact)) {
      return { ok: false, error: 'Accept this contact before sending messages, or unblock them.' };
    }
    if (msgType === 'text' && trimmed.length > 2000) {
      return { ok: false, error: 'Messages cannot exceed 2,000 characters.' };
    }
    if(msgType==='group_update'&&(trimmed.length>60000||!trimmed.startsWith(GROUP_UPDATE_PREFIX)||contact.contactUid===ECHO_BOT_UID))return {ok:false,error:'Invalid group update.'};
    if(msgType==='profile_media'&&(!parseProfileMedia(trimmed)||contact.contactUid===ECHO_BOT_UID))return {ok:false,error:'Invalid profile media update.'};
    if(msgType==='message_control'){const action=parseMessageControl(trimmed);if(!action||contact.contactUid===ECHO_BOT_UID)return {ok:false,error:'Invalid message action.'};if(action.action==='edit'){const decision=evaluateMessageSafety(action.text,!!contact.outboundUnconfirmed);if(decision!=='allow')return {ok:false,error:safetyNotice(decision)};}}
    if (msgType === 'voice_note' && trimmed.length > 500000) {
      return { ok: false, error: 'This voice note is too large. Please record a shorter note.' };
    }

    const nextCounter = reserveRatchet(contact.contactUid===ECHO_BOT_UID?2:1);

    let policy=ownedWorkspaceRef.current?.disappearing[getDeterministicConvId(activeUid,contact.contactUid)] ?? (targetUid?privateSettings?.defaultDisappearingSeconds??0:disappearingSeconds);
    const expiresAtMs = policy > 0 ? Date.now() + policy * 1000 : 0;

    // Echo Vault is a text-only local crypto self-test; it is not a remote recipient.
    if (contact.contactUid === ECHO_BOT_UID && msgType === 'voice_note') {
      return { ok: false, error: 'Voice notes can be sent to real contacts, not Echo Vault.' };
    }

    // Real E2EE Echo Vault Flow
    if (contact.contactUid === ECHO_BOT_UID) {
      if (!echoBundle) return { ok: false, error: 'Echo Vault is not ready.' };
      const load=echoLoadRef.current;
      if(!load||load.owner!==activeUid)return {ok:false,error:'Echo history is still opening. Try again.'};
      await load.ready;
      if(!sessionCurrent())return {ok:false,error:'Your account or lock state changed before sending.'};
      const env = await encryptMessageForPeer({
        senderUid: activeUid,
        recipientUid: ECHO_BOT_UID,
        plaintext: trimmed,
        ratchetCounter: nextCounter,
        senderIdentity: activeIdentity,
        recipientEcdhPub: echoBundle.ecdhPub,
      });

      // Decrypt as Echo Vault to verify round-trip AES-256-GCM + ECDSA signature
      const echoDec = await decryptMessageEnvelope({
        senderUid: activeUid,
        recipientUid: ECHO_BOT_UID,
        ...env,
        myIdentity: echoBundle,
        senderIdentitySignPub: activeIdentity.identitySignPub,
      });

      const userMsg: DecryptedMessage = {
        id: `msg_${Date.now()}_${crypto.randomUUID()}_u`,
        senderUid: activeUid,
        recipientUid: ECHO_BOT_UID,
        plaintext: trimmed,
        msgType,
        status: profile?.readReceipts ? 'read' : 'delivered',
        verifiedSignature: echoDec.verifiedSignature,
        ratchetCounter: nextCounter,
        expiresAtMs,
        createdAtMs: nextMessageTime(),
      };

      // Echo Vault re-encrypts response back to user
      const replyText = `Echo verified [AES-256-GCM · Ratchet #${nextCounter}]: ${echoDec.plaintext}`;
      const replyEnv = await encryptMessageForPeer({
        senderUid: ECHO_BOT_UID,
        recipientUid: activeUid,
        plaintext: replyText,
        ratchetCounter: nextCounter + 1,
        senderIdentity: echoBundle,
        recipientEcdhPub: activeIdentity.ecdhPub,
      });
      const userDec = await decryptMessageEnvelope({
        senderUid: ECHO_BOT_UID,
        recipientUid: activeUid,
        ...replyEnv,
        myIdentity: activeIdentity,
        senderIdentitySignPub: echoBundle.identitySignPub,
      });

      const botMsg: DecryptedMessage = {
        id: `msg_${Date.now()}_${crypto.randomUUID()}_b`,
        senderUid: ECHO_BOT_UID,
        recipientUid: activeUid,
        plaintext: userDec.plaintext,
        msgType: 'text',
        status: 'read',
        verifiedSignature: userDec.verifiedSignature,
        ratchetCounter: nextCounter + 1,
        expiresAtMs,
        createdAtMs: nextMessageTime(),
      };

      if(!sessionCurrent())return {ok:false,error:'Your account or lock state changed before sending.'};
      const next=[...echoMessagesRef.current.filter(m=>!m.expiresAtMs||m.expiresAtMs>Date.now()),userMsg,botMsg];
      {const id=isLinkedPcSession?'offline-linked-echo:'+activeUid:'owned-vault:echo:'+activeUid;try{await saveLocalMessage({id,conversationId:id,ownerId:isLinkedPcSession?id:activeUid,createdAt:0,payload:next});}catch{return {ok:false,error:'Echo message could not be saved on this device.'};}}
      if(activeUidRef.current===activeUid&&sendSessionRef.current.identity===activeIdentity)setEchoMessages(next);
      return { ok: true };
    }

    if (!firebaseUser && !linkedPcSession) return { ok: false, error: 'An authenticated device session is required.' };
    const peerUid = contact.contactUid;

    try {
      const [peerPub,shared]=await Promise.all([currentPeerKey(contact),
        isOwnedUser(firebaseUser)&&peerUid.startsWith('pk_')&&navigator.onLine?getConversationRetention(firebaseUser,peerUid).catch(()=>null):Promise.resolve(null)]);
      if(!peerPub)throw new Error('The contact encryption key is missing. Reconnect the contact first.');
      if(shared!==null&&validRetentionSeconds(shared))policy=shared;
      const createdAtMs=nextMessageTime();
      const metadata=retentionMetadata(policy,`msg_${createdAtMs}_${crypto.randomUUID()}`,msgType,createdAtMs);
      const env = await encryptMessageForPeer({
        senderUid: activeUid, recipientUid: peerUid, plaintext: trimmed, retentionBinding:retentionBinding(metadata),
        ratchetCounter: nextCounter, senderIdentity: activeIdentity, recipientEcdhPub: peerPub,
      });
      const envelope: EncryptedMessageEnvelope = {
        ...metadata, senderUid: activeUid, recipientUid: peerUid, ...env, status:'sent',
      };
      const conversationId = getDeterministicConvId(activeUid, peerUid);
      const localId = `${activeUid}:${envelope.id}`;
      if(!sessionCurrent()||blockedUidSetRef.current.has(peerUid)||deletedPeerRef.current.has(peerUid))return {ok:false,error:'The conversation or account changed before sending.'};
      await saveLocalMessage({
        id: localId, conversationId, createdAt: createdAtMs, ownerId: activeUid,
        payload: { envelope, plaintext: trimmed, verifiedSignature: true, pendingDelivery: true, deliveryAttempted:false } satisfies PaksapLocalMessage,
      });
      if (activeUidRef.current !== activeUid) return { ok: true };
      if (!['group_update','profile_media','message_control'].includes(msgType)&&activePeerUidRef.current === peerUid) setMessages((previous) => [...previous, {
        id: envelope.id, senderUid: activeUid, recipientUid: peerUid, plaintext: trimmed,
        msgType, status: 'queued' as const, verifiedSignature: true, ratchetCounter: nextCounter,
        expiresAtMs:envelope.expiresAtMs, retention:envelope.retention, createdAtMs,
      }].sort((a, b) => a.createdAtMs - b.createdAtMs));
      if(msgType==='text'||msgType==='voice_note')burnViewedRef.current(peerUid);
      flushOutboxRef.current();
      return { ok: true };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.warn('PAKSAP direct message send failed:', detail);
      return { ok: false, error: detail || 'Message could not be sent directly.' };
    }
    });
  };

  sendControlRef.current=(control,peer)=>sendMessage(MESSAGE_CONTROL_PREFIX+JSON.stringify(control),'message_control',peer);
  const messageActionRow=async(id:string)=>{
    const owner=activeUidRef.current,peer=activePeerUidRef.current;
    if(!owner||!peer||peer===ECHO_BOT_UID||blockedUidSetRef.current.has(peer)||isPendingContact(contactsRef.current.find(c=>c.contactUid===peer)))throw Error('Choose a real, unblocked contact.');
    const row=(await readLocalMessages<PaksapLocalMessage>(getDeterministicConvId(owner,peer),owner)).find(r=>r.payload.envelope.id===id);
    if(!row||row.payload.burned||row.payload.envelope.retention||row.payload.envelope.msgType!=='text'||!row.payload.verifiedSignature)throw Error('Text message not found.');
    if(row.payload.envelope.expiresAtMs&&row.payload.envelope.expiresAtMs<=Date.now())throw Error('This message has expired.');
    return {owner,peer,row};
  };
  const reactToMessage=async(id:string,emoji:string)=>{
    try{
      if(!validMessageReaction(emoji))throw Error('Choose a valid reaction.');
      const {owner,peer,row}=await messageActionRow(id),p=row.payload;
      if(p.envelope.senderUid!==peer||p.envelope.recipientUid!==owner)throw Error('Only react to messages from another person.');
      const action:MessageControl={action:'react',targetId:id,signature:p.envelope.signature,emoji,revision:Math.max(Date.now(),(p.reactionRevision||0)+1)};
      const sent=await sendControlRef.current(action,peer);if(!sent.ok)return sent;
      const result=await mutateLocalMessage<PaksapLocalMessage>(row.id,owner,q=>applyMessageReaction(q,action,peer,owner));
      if(result.changed&&activeUidRef.current===owner&&activePeerUidRef.current===peer)setMessages(prev=>prev.map(m=>m.id===id?{...m,reaction:emoji}:m));
      return {ok:true};
    }catch(e){return {ok:false,error:e instanceof Error?e.message:'Reaction failed.'};}
  };
  const editTextMessage=async(id:string,text:string)=>{
    try{
      text=text.trim();if(!text||text.length>2000)throw Error('Enter 1–2,000 characters.');
      const decision=evaluateMessageSafety(text,!!contactsRef.current.find(c=>c.contactUid===activePeerUidRef.current)?.outboundUnconfirmed);if(decision!=='allow')throw Error(safetyNotice(decision));
      const {owner,peer,row}=await messageActionRow(id),p=row.payload;
      if(p.envelope.senderUid!==owner||p.envelope.recipientUid!==peer||p.envelope.status==='read'||p.editRequest)throw Error('This message cannot be edited.');
      if(p.plaintext===text)return {ok:true};
      // An encrypted outbox control can only follow the original message.
      // A never-attempted original can instead be atomically re-encrypted.
      if(p.pendingDelivery&&p.deliveryAttempted===false){
        const contact=contactsRef.current.find(c=>c.contactUid===peer),identity=activeIdentityRef.current;
        if(!contact||!identity)throw Error('Contact encryption key unavailable.');
        const peerPub=await currentPeerKey(contact);if(!peerPub)throw Error('Contact encryption key unavailable.');
        const encrypted=await encryptMessageForPeer({senderUid:owner,recipientUid:peer,plaintext:text,ratchetCounter:p.envelope.ratchetCounter,senderIdentity:identity,recipientEcdhPub:peerPub});
        const result=await mutateLocalMessage<PaksapLocalMessage>(row.id,owner,q=>q.pendingDelivery===true&&q.deliveryAttempted===false&&q.envelope.signature===p.envelope.signature?{...q,envelope:{...q.envelope,...encrypted},plaintext:text,edited:true}:undefined);
        if(result.changed){
          if(activePeerUidRef.current===peer&&activeUidRef.current===owner)setMessages(prev=>prev.map(m=>m.id===id?{...m,plaintext:text,edited:true}:m));
          flushOutboxRef.current();return {ok:true};
        }
      }
      // Do not edit a remotely delivered message optimistically. A signed
      // confirmation from its recipient is required.
      const requestId=crypto.randomUUID(),action:MessageControl={action:'edit',targetId:id,signature:p.envelope.signature,id:requestId,text,revision:Math.max(Date.now(),(p.editRevision||0)+1)};
      const claimed=await mutateLocalMessage<PaksapLocalMessage>(row.id,owner,q=>matchesTextTarget(q,action,owner,peer)&&q.envelope.status!=='read'&&!q.editRequest?{...q,editRequest:{id:requestId,text},editState:'requested',editRevision:action.revision}:undefined);
      if(!claimed.changed)throw Error('This message is already read or has an edit pending.');
      if(activePeerUidRef.current===peer&&activeUidRef.current===owner)setMessages(prev=>prev.map(m=>m.id===id?{...m,editState:'requested'}:m));
      const sent=await sendControlRef.current(action,peer);
      if(!sent.ok){
        await mutateLocalMessage<PaksapLocalMessage>(row.id,owner,q=>q.editRequest?.id===requestId?{...q,editRequest:undefined,editState:'not-confirmed'}:undefined);
        if(activePeerUidRef.current===peer&&activeUidRef.current===owner)setMessages(prev=>prev.map(m=>m.id===id?{...m,editState:'not-confirmed'}:m));
      }
      return sent;
    }catch(e){return {ok:false,error:e instanceof Error?e.message:'Edit failed.'};}
  };
  const signGroupTicket=async(roomId:string,memberUid:string)=> {
    if(!activeIdentity||!activeUid)throw Error('Sign in to manage this group.');
    return await signCallPayload(groupTicketPayload(roomId,activeUid,memberUid),activeIdentity);
  };
  const sendManagedGroupUpdate=async(targetUid:string,update:GroupUpdate)=>{
    if(update.kind==='snapshot'){
      if(update.group.adminUid!==activeUid)return {ok:false,error:'Only the group administrator can update members.'};
      update={kind:'snapshot',group:{...update.group,ticket:await signGroupTicket(update.group.roomId,targetUid),leaveRequests:undefined,removedNotices:undefined,left:undefined,removed:undefined}};
    }else if(update.kind==='removed'&&update.adminUid!==activeUid||update.kind==='leave'&&update.memberUid!==activeUid)return {ok:false,error:'Invalid group permission.'};
    return await sendMessage(GROUP_UPDATE_PREFIX+JSON.stringify(update),'group_update',targetUid);
  };

  const transmitStoredFileChunks = async (
    manifest: PaksapFileManifest,
    conversationId: string,
    senderUid: string,
    recipientUid: string,
    peerUid: string,
    transport: P2PDataChannelTransport,
    onProgress?: (percent: number) => void,
    progressStart = 0,
    progressSpan = 100,
    preferRelay = false,
    status?:{startIndex:number;sourceConversationId:string;guard:()=>boolean},
  ) => {
    let startIndex=status?.startIndex??0;
    // Ask the currently connected receiving device for its persisted prefix
    // rather than assuming another device has the same chunks.
    if(!status&&!preferRelay&&transport.isConnected(peerUid)){
      const requestId=crypto.randomUUID();
      startIndex=await new Promise<number>(resolve=>{
        const timer=window.setTimeout(()=>{fileResumeRef.current.delete(requestId);resolve(0);},2000);
        fileResumeRef.current.set(requestId,{peer:peerUid,fileId:manifest.fileId,resolve:next=>{
          clearTimeout(timer);fileResumeRef.current.delete(requestId);resolve(next<=manifest.chunkCount?next:0);
        }});
        try{transport.send(peerUid,{kind:'paksap:file-resume:v1',fileId:manifest.fileId,requestId,chunkCount:manifest.chunkCount} satisfies PaksapP2PPacket);}
        catch{clearTimeout(timer);fileResumeRef.current.delete(requestId);resolve(0);}
      });
    }
    let completedBytes = Math.min(manifest.size,startIndex*manifest.chunkSize);
    onProgress?.(progressStart);
    for (let index = startIndex; index < manifest.chunkCount; index++) {
      if ((status&&!status.guard()) || activeUidRef.current !== senderUid || blockedUidSetRef.current.has(peerUid) || deletedPeerRef.current.has(peerUid)) throw new Error('Transfer stopped. The encrypted file is saved locally.');
      const encrypted = await readEncryptedFileChunk(status?.sourceConversationId??conversationId, manifest.fileId, index);
      const data = encodeEncryptedChunk(encrypted);
      const packet: PaksapP2PPacket = {
        kind: 'paksap:file-chunk:v1', conversationId, senderUid, recipientUid,
        fileId: manifest.fileId, index, chunkCount: manifest.chunkCount, data,
      };
      let acknowledged = false;
      let lastError: unknown;
      for (let attempt = 0; attempt < 3 && !acknowledged; attempt++) {
        const ackKey = `${peerUid}:${manifest.fileId}:${index}`;
        const ack = new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(() => {
            pendingFileAcksRef.current.delete(ackKey);
            reject(new Error(`Timed out waiting for file chunk ${index + 1} acknowledgement.`));
          }, manifest.chunkSize>128*1024?30_000:8_000);
          pendingFileAcksRef.current.set(ackKey, { resolve, reject, timer });
        });
        // Attach a rejection handler immediately; backpressure may delay the
        // send while a session-close event rejects the acknowledgement first.
        void ack.catch(() => undefined);
        try {
          const socket=wsRef.current;
          const relay=!ownedUserRef.current?.sessionSnapshot().certificate&&manifest.chunkCount<=LIVE_MAX_FILE_CHUNKS&&socket?.readyState===WebSocket.OPEN&&registeredWsRef.current===socket&&socket.bufferedAmount<LIVE_SOCKET_BUFFER_BYTES;
          if(relay&&(preferRelay||attempt>0||!transport.isConnected(peerUid))){if(status)await new Promise(r=>setTimeout(r,65));if(status&&!status.guard())throw Error('Status sharing stopped.');socket.send(JSON.stringify({type:'chat:live-file',targetUid:peerUid,packet}));}
          else if(transport.isConnected(peerUid))await transport.sendWithBackpressure(peerUid, packet);
          else throw new Error('Waiting for the recipient to reconnect.');
          await ack;
          acknowledged = true;
        } catch (error) {
          lastError = error;
          const pending = pendingFileAcksRef.current.get(ackKey);
          if (pending) { window.clearTimeout(pending.timer); pendingFileAcksRef.current.delete(ackKey); }
        }
      }
      if (!acknowledged) throw lastError instanceof Error ? lastError : new Error('The recipient did not acknowledge a file chunk.');
      completedBytes += Math.min(manifest.chunkSize, manifest.size - index * manifest.chunkSize);
      onProgress?.(Math.min(99, progressStart + Math.round((completedBytes / manifest.size) * progressSpan)));
    }
    onProgress?.(100);
  };

  // Status pulls supply their verified, locally persisted prefix; send the same
  // source ciphertext to each confirmed contact without duplicating the file.
  const transmitStatusFile=async(peer:string,manifest:PaksapFileManifest,next:number,guard:()=>boolean)=>{
    const owner=activeUidRef.current,session=sendSessionRef.current,transport=p2pTransportRef.current;
    if(!owner||!transport||!isStatusSourceManifest(manifest,owner)||!Number.isSafeInteger(next)||next<0||next>=manifest.chunkCount)return false;
    const current=()=>guard()&&activeUidRef.current===owner&&session===sendSessionRef.current&&!session.locked&&p2pTransportRef.current===transport&&!blockedUidSetRef.current.has(peer)&&!deletedPeerRef.current.has(peer);
    if(!current())return false;
    const small=false;
    if(!small&&!transport.isConnected(peer)){
      void transport.connect(peer).catch(()=>{});
      for(let i=0;i<40&&current()&&!transport.isConnected(peer);i++)await new Promise(r=>setTimeout(r,300));
      if(!current()||!transport.isConnected(peer))return false;
    }
    try{await transmitStoredFileChunks(manifest,getDeterministicConvId(owner,peer),owner,peer,peer,transport,undefined,0,100,small&&!transport.isConnected(peer),{startIndex:next,sourceConversationId:statusSourceConversation(owner),guard:current});return true;}catch{return false;}
  };

  const markFileTransferComplete = async (conversationId: string, ownerUid: string, messageId: string) => {
    const rows = await readLocalMessages<PaksapLocalMessage>(conversationId, ownerUid);
    const row = rows.find(item => item.payload.envelope.id === messageId);
    if (row) await mutateLocalMessage<PaksapLocalMessage>(row.id,ownerUid,current=>current.burned?undefined:completeQueuedFile(current));
    if (activeUidRef.current === ownerUid) setMessages(previous => previous.map(message => message.id === messageId ? { ...message, fileTransferComplete: true, status: 'delivered' } : message));
  };

  const sendFile = async (
    file: File,
    onProgress?: (percent: number) => void
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!file || !activeUid || !activeIdentity || !selectedContact || !firebaseUser) {
      return { ok: false, error: 'Select a real contact and sign in before sending a file.' };
    }
    if (selectedContact.contactUid === ECHO_BOT_UID) return { ok: false, error: 'Files can be sent to real Paksap contacts, not Echo Vault.' };
    if (blockedUidSetRef.current.has(selectedContact.contactUid)||isPendingContact(selectedContact)) return { ok: false, error: 'This contact is blocked.' };
    if (!selectedContact.ecdhKeyPub) return { ok: false, error: 'The contact encryption key is missing. Refresh the contact profile and try again.' };

    const peerUid = selectedContact.contactUid;
    const conversationId = getDeterministicConvId(firebaseUser.uid, peerUid);
    let preparedManifest:PaksapFileManifest|undefined;
    let persisted=false;
    try {
      fileChunkSize(file.size); // Reject oversize files without reading their contents.
      // A queued transfer needs a complete encrypted local copy. Estimate quota
      // before starting multi-gigabyte preparation (actual storage can still change).
      if(navigator.storage?.estimate){
        const estimate=await navigator.storage.estimate().catch(()=>undefined);
        const required=file.size+Math.ceil(file.size/fileChunkSize(file.size))*1024+2*1024*1024;
        if(estimate?.quota!==undefined&&estimate.usage!==undefined&&estimate.quota-estimate.usage<required)
          throw new Error('Not enough local storage for this attachment. Free device space and try again.');
      }
      const peerPub=await currentPeerKey(selectedContact);
      if(!peerPub)throw new Error('The contact encryption key is missing.');
      const manifest = await createEncryptedFileManifest({ file, conversationId, senderUid: firebaseUser.uid, recipientUid: peerUid, onProgress:percent=>onProgress?.(Math.floor(percent*0.2)) });
      preparedManifest=manifest;
      const nextCounter = reserveRatchet();
      const descriptor = `PAKSAP_FILE_V1:${JSON.stringify(manifest)}`;
      const createdAtMs=nextMessageTime();
      let policy=disappearingSeconds;
      if(isOwnedUser(firebaseUser)&&peerUid.startsWith('pk_')&&navigator.onLine){
        const shared=await getConversationRetention(firebaseUser,peerUid).catch(()=>null);
        if(shared!==null&&validRetentionSeconds(shared))policy=shared;
      }
      const metadata=retentionMetadata(policy,`msg_${createdAtMs}_${crypto.randomUUID()}`,'file',createdAtMs);
      const env = await encryptMessageForPeer({
        senderUid: firebaseUser.uid, recipientUid: peerUid, plaintext: descriptor, retentionBinding:retentionBinding(metadata),
        ratchetCounter: nextCounter, senderIdentity: activeIdentity, recipientEcdhPub: peerPub,
      });
      const envelope: EncryptedMessageEnvelope = {
        ...metadata, senderUid: firebaseUser.uid, recipientUid: peerUid, ...env,status:'sent',
      };
      // Prepare every encrypted chunk locally before announcing the transfer.
      // Once the descriptor reaches the peer, the sender already has a complete
      // encrypted cache from which an interrupted transfer can be resumed.
      for (let index = 0; index < manifest.chunkCount; index++) {
        if(activeUidRef.current!==firebaseUser.uid||blockedUidSetRef.current.has(peerUid)||deletedPeerRef.current.has(peerUid))throw new Error('File preparation stopped.');
        const encrypted = await encryptFileChunk(file, manifest, index);
        await storeEncryptedFileChunk({
          conversationId, fileId: manifest.fileId, index, chunkCount: manifest.chunkCount,
          data: encodeEncryptedChunk(encrypted),
        });
        onProgress?.(20+Math.round(((index + 1) / manifest.chunkCount) * 79));
      }
      const localId = `${firebaseUser.uid}:${envelope.id}`;
      await saveLocalMessage({
        id: localId, conversationId, createdAt: createdAtMs, ownerId: firebaseUser.uid,
        payload: { envelope, plaintext: descriptor, verifiedSignature: true, fileTransferComplete: false, pendingDelivery: true } satisfies PaksapLocalMessage,
      });
      persisted=true;
      if (activeUidRef.current !== activeUid) return { ok: true };
      if (activePeerUidRef.current === peerUid) setMessages(previous => [...previous, {
        id: envelope.id, senderUid: firebaseUser.uid, recipientUid: peerUid, plaintext: descriptor,
        msgType: 'file' as const, status: 'queued' as const, verifiedSignature: true, ratchetCounter: nextCounter,
        expiresAtMs:envelope.expiresAtMs, retention:envelope.retention, createdAtMs, fileTransferComplete: false,
      }].sort((a, b) => a.createdAtMs - b.createdAtMs));

      onProgress?.(100);
      burnViewedRef.current(peerUid);
      flushOutboxRef.current();
      return { ok: true };
    } catch (error) {
      // If preparation failed, remove the incomplete encrypted cache. Never delete a queued file.
      if(preparedManifest&&!persisted)await deleteEncryptedFile(preparedManifest).catch(()=>{});
      console.error('Paksap direct P2P file transfer failed:', error);
      return { ok: false, error: error instanceof Error ? error.message : 'The file could not be sent directly.' };
    }
  };

  // Poll encrypted history for pending messages, even if the conversation is
  // not selected. A successful browser send alone never retires the queue.
  useEffect(() => {
    if (!activeUid || !activeIdentity || !authReady) return;
    const owner = activeUid;
    let stopped = false;
    const tick = () => {
      const transport = p2pTransportRef.current;
      const socket = wsRef.current;
      if (stopped || !transport || !socket || registeredWsRef.current !== socket ||
          socket.readyState !== WebSocket.OPEN || activeUidRef.current !== owner) return;
      for (const [key, timestamp] of outboxAttemptRef.current) if (Date.now() - timestamp > 60000) outboxAttemptRef.current.delete(key);
      for (const contact of contactsRef.current) {
        const peer = contact.contactUid;
        const key = owner + ':' + peer;
        if (!peer || peer === ECHO_BOT_UID || blockedUidSetRef.current.has(peer) || isPendingContact(contactsRef.current.find(c=>c.contactUid===peer)) ||
            deletedPeerRef.current.has(peer) || outboxBusyRef.current.has(key)) continue;
        outboxBusyRef.current.add(key);
        void (async () => {
          const conversationId = getDeterministicConvId(owner, peer);
          const rows = await readLocalMessages<PaksapLocalMessage>(conversationId, owner);
          const pending = rows.filter(row => isPendingDelivery(row, owner, peer)).sort((a,b)=>Number(a.payload.envelope.msgType==='file')-Number(b.payload.envelope.msgType==='file'));
          const valid = () => !stopped && activeUidRef.current === owner && p2pTransportRef.current === transport &&
            !blockedUidSetRef.current.has(peer) && !deletedPeerRef.current.has(peer) && !isPendingContact(contactsRef.current.find(c=>c.contactUid===peer)) &&
            contactsRef.current.some(c => c.contactUid === peer);
          if(!valid())return;
          for(const row of rows){
            const request=row.payload.voiceRecallRequest;
            if(!request||row.payload.voiceRecallState!=='requested'||request.senderUid!==owner||request.recipientUid!==peer)continue;
            const recallKey=key+':recall:'+request.messageId;
            if(Date.now()-(outboxAttemptRef.current.get(recallKey)||0)<5000)continue;
            if(socket.readyState===WebSocket.OPEN&&registeredWsRef.current===socket&&socket.bufferedAmount<LIVE_SOCKET_BUFFER_BYTES){
              outboxAttemptRef.current.set(recallKey,Date.now());
              socket.send(JSON.stringify({type:'chat:voice-recall',targetUid:peer,packet:request}));
            }
          }
          for(const row of rows){
            const p=row.payload;
            if(!p.burned||!p.burnNoticePending||p.envelope.recipientUid!==owner||p.envelope.senderUid!==peer||!valid())continue;
            const user=ownedUserRef.current;
            if(user?.uid===owner&&peer.startsWith('pk_')){
              try{await publishBurnNotice(user,peer,p.envelope.id,p.envelope.signature);}catch{continue;}
              await mutateLocalMessage<PaksapLocalMessage>(row.id,owner,q=>q.burned?{...q,burnNoticePending:false}:undefined);
            }else{
              const sent=await sendControlRef.current({action:'burn',targetId:p.envelope.id,signature:p.envelope.signature},peer);
              if(sent.ok)await mutateLocalMessage<PaksapLocalMessage>(row.id,owner,q=>q.burned?{...q,burnNoticePending:false}:undefined);
            }
          }
          if(!pending.length)return;
          const needsMessageWake=pending.some(row=>{const e=row.payload.envelope;return (e.msgType==='voice_note'||e.msgType==='text'&&evaluateMessageSafety(row.payload.plaintext)==='allow')&&Date.now()-e.createdAtMs>=3500;});
          if(needsMessageWake&&valid()){
            const alertKey=key+':message-alert';
            if(Date.now()-(outboxAttemptRef.current.get(alertKey)||0)>30000){outboxAttemptRef.current.set(alertKey,Date.now());socket.send(JSON.stringify({type:'chat:queued-message',targetUid:peer}));}
          }
          if(pending.some(row=>row.payload.envelope.msgType==='file')&&!transport.isConnected(peer)){
            const alertKey=key+':file-alert';
            if(Date.now()-(outboxAttemptRef.current.get(alertKey)||0)>60_000&&socket.readyState===WebSocket.OPEN){
              outboxAttemptRef.current.set(alertKey,Date.now());socket.send(JSON.stringify({type:'chat:queued-file',targetUid:peer}));
            }
          }
          if (!transport.isConnected(peer)) {
            // Presence may be hidden by privacy settings. Try authenticated
            // signaling, without exposing presence or storing content remotely.
            if (Date.now() - (outboxAttemptRef.current.get(key) || 0) > 12000) {
              outboxAttemptRef.current.set(key, Date.now());
              void transport.connect(peer).catch(() => {});
            }
          }
          for (const row of pending) {
            if (!valid()) break;
            const current = (await readLocalMessages<PaksapLocalMessage>(conversationId, owner)).find(r => r.id === row.id);
            if (!current || !isPendingDelivery(current, owner, peer) || !valid()) continue;
            const { envelope, plaintext } = current.payload;
            if(envelope.msgType==='text'&&evaluateMessageSafety(plaintext,!!contactsRef.current.find(c=>c.contactUid===peer)?.outboundUnconfirmed)!=='allow')continue;
            if(envelope.msgType==='message_control'){const action=parseMessageControl(plaintext);if(action?.action==='edit'&&evaluateMessageSafety(action.text,!!contactsRef.current.find(c=>c.contactUid===peer)?.outboundUnconfirmed)!=='allow')continue;}
            const messageKey = key + ':' + envelope.id;
            const direct=transport.isConnected(peer);
            if(Date.now()-(outboxAttemptRef.current.get(messageKey)||0)<(direct?3000:5000))continue;
            let manifest:PaksapFileManifest|undefined;
            if(envelope.msgType==='file'){
              try {manifest=JSON.parse(plaintext.slice('PAKSAP_FILE_V1:'.length));} catch {continue;}
              if(!manifest||!isValidFileManifest(manifest)||manifest.storagePath!==`conversations/${conversationId}/files/${owner}/${peer}/${manifest.fileId}`)continue;
            }
            const relay=(canRelayDeviceMessage(envelope)||(!ownedUserRef.current?.sessionSnapshot().certificate&&canRelayEnvelope(envelope)&&(!manifest||manifest.chunkCount<=LIVE_MAX_FILE_CHUNKS)))&&
              socket.readyState===WebSocket.OPEN&&registeredWsRef.current===socket&&socket.bufferedAmount<LIVE_SOCKET_BUFFER_BYTES;
            if(!direct&&!relay)continue;
            if(envelope.msgType==='voice_note'||envelope.msgType==='text'){
              const claimed=await mutateLocalMessage<PaksapLocalMessage>(current.id,owner,p=>p.pendingDelivery===true&&p.envelope.signature===envelope.signature?{...p,deliveryAttempted:true}:undefined);
              if(!claimed.changed||!valid())continue;
            }
            const preferRelay=relay&&(!direct||Boolean(outboxAttemptRef.current.get(messageKey)));
            outboxAttemptRef.current.set(messageKey,Date.now());
            if(preferRelay){
              // A relay send is only an attempt; the recipient's verified receipt retires the outbox.
              socket.send(JSON.stringify({type:'chat:live-envelope',targetUid:peer,envelope}));
            }
            else{
              try{await transport.sendWithBackpressure(peer, { kind: 'paksap:message:v1', envelope });}
              catch(error){if(!relay||socket.readyState!==WebSocket.OPEN)throw error;socket.send(JSON.stringify({type:'chat:live-envelope',targetUid:peer,envelope}));}
              if(valid()&&activePeerUidRef.current===peer)setMessages(previous=>previous.map(message=>
                message.id===envelope.id&&message.status==='queued'?{...message,status:'sent'}:message));
            }
            if(manifest){
              await transmitStoredFileChunks(manifest,conversationId,owner,peer,peer,transport,undefined,0,100,preferRelay);
              if (valid()) { await markFileTransferComplete(conversationId, owner, envelope.id); outboxAttemptRef.current.delete(messageKey); }
            }
          }
        })().catch(error => console.warn('Encrypted outgoing delivery will retry:', error instanceof Error ? error.message : error))
          .finally(() => outboxBusyRef.current.delete(key));
      }
    };
    flushOutboxRef.current = tick;
    const timer = window.setInterval(tick, 2000);
    window.addEventListener('online', tick);
    tick();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('online', tick);
      flushOutboxRef.current = () => {};
    };
  }, [activeUid, activeIdentity, authReady]);

  const withdrawVoiceNote=async(messageId:string):Promise<{ok:boolean;error?:string}>=>{
    const owner=activeUidRef.current,peer=activePeerUidRef.current,identity=activeIdentityRef.current;
    if(!owner||!peer||!identity||peer===ECHO_BOT_UID)return {ok:false,error:'Select the original conversation.'};
    try{
      const rowId=owner+':'+messageId;
      const row=(await readLocalMessages<PaksapLocalMessage>(getDeterministicConvId(owner,peer),owner)).find(r=>r.id===rowId);
      if(!row||row.payload.burned||row.payload.envelope.retention||row.payload.envelope.msgType!=='voice_note'||row.payload.envelope.senderUid!==owner||row.payload.envelope.recipientUid!==peer)return {ok:false,error:'Recording is not available.'};
      const eligible=(p:PaksapLocalMessage)=>p.envelope.senderUid===owner&&p.envelope.recipientUid===peer&&p.envelope.msgType==='voice_note'&&p.envelope.status!=='read'&&!p.voiceRecallState;
      const removed=await mutateLocalMessage<PaksapLocalMessage>(rowId,owner,p=>eligible(p)&&p.pendingDelivery===true&&p.deliveryAttempted===false?null:undefined);
      if(removed.changed){if(activeUidRef.current===owner)setMessages(prev=>prev.filter(m=>m.id!==messageId));return {ok:true};}
      const request=await signVoiceRecall({kind:'paksap:voice-recall:v1',senderUid:owner,recipientUid:peer,messageId,originalSignature:row.payload.envelope.signature},identity.identitySignPrivJwk);
      const saved=await mutateLocalMessage<PaksapLocalMessage>(rowId,owner,p=>eligible(p)?{...p,pendingDelivery:false,voiceRecallState:'requested',voiceRecallRequest:request}:undefined);
      if(!saved.changed)return {ok:false,error:'This voice note was read, withdrawn, or is no longer available.'};
      if(activeUidRef.current===owner)setMessages(prev=>prev.map(m=>m.id===messageId?{...m,voiceRecallState:'requested'}:m));
      flushOutboxRef.current();
      return {ok:true};
    }catch(error){return {ok:false,error:error instanceof Error?error.message:'Could not withdraw recording.'};}
  };
  const retryMessage=(messageId:string)=>{
    const owner=activeUidRef.current,peer=activePeerUidRef.current;
    if(owner&&peer){outboxAttemptRef.current.delete(owner+':'+peer+':'+messageId);flushOutboxRef.current();}
  };

  const resumeFileTransfer = async (
    descriptor: string,
    onProgress?: (percent: number) => void,
  ): Promise<{ ok: boolean; error?: string }> => {
    const prefix = 'PAKSAP_FILE_V1:';
    if (!activeUid || !selectedContact || !descriptor.startsWith(prefix)) return { ok: false, error: 'Select the original conversation to resume this file transfer.' };
    const peerUid = selectedContact.contactUid;
    const transport = p2pTransportRef.current;
    if (!transport) return { ok: false, error: 'Connect to Paksap before resuming this transfer.' };
    try {
      const manifest = JSON.parse(descriptor.slice(prefix.length)) as PaksapFileManifest;
      if (!isValidFileManifest(manifest)) throw new Error('The saved file transfer manifest is invalid.');
      const conversationId = getDeterministicConvId(activeUid, peerUid);
      if (manifest.storagePath !== `conversations/${conversationId}/files/${activeUid}/${peerUid}/${manifest.fileId}`) throw new Error('The saved file transfer belongs to a different conversation.');
      const rows = await readLocalMessages<PaksapLocalMessage>(conversationId, activeUid);
      const row = rows.find(item => item.payload.envelope.msgType === 'file' && item.payload.envelope.senderUid === activeUid &&
        item.payload.envelope.recipientUid === peerUid && item.payload.plaintext === descriptor);
      if (!row) throw new Error('The original encrypted file transfer is not available on this device.');
      if (row.payload.pendingDelivery) { outboxAttemptRef.current.delete(activeUid+':'+peerUid+':'+row.payload.envelope.id); flushOutboxRef.current(); return { ok: true }; }
      if (row.payload.envelope.expiresAtMs > 0 && row.payload.envelope.expiresAtMs <= Date.now()) throw new Error('This file transfer has expired and cannot be resumed.');
      if(!transport.isConnected(peerUid))throw new Error('Reconnect directly to resume this older transfer.');
      transport.send(peerUid, { kind: 'paksap:message:v1', envelope: row.payload.envelope } satisfies PaksapP2PPacket);
      await transmitStoredFileChunks(manifest, conversationId, activeUid, peerUid, peerUid, transport, onProgress);
      await markFileTransferComplete(conversationId, activeUid, row.payload.envelope.id);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'The file transfer could not be resumed.' };
    }
  };

  const downloadFile = async (
    encryptedDescriptor: string,
    onProgress?: (percent: number) => void
  ): Promise<{ ok: boolean; error?: string }> => {
    const prefix = 'PAKSAP_FILE_V1:';
    if (!encryptedDescriptor.startsWith(prefix)) return { ok: false, error: 'This attachment descriptor is not supported.' };
    try {
      const manifest = JSON.parse(encryptedDescriptor.slice(prefix.length)) as PaksapFileManifest;
      if(!isValidFileManifest(manifest))throw new Error('Invalid attachment manifest.');
      // Use the browser's streaming save API where available so very large
      // downloads do not need to be assembled in one in-memory Blob.
      const picker = (window as Window & {
        showSaveFilePicker?: (options: { suggestedName: string }) => Promise<{ createWritable: () => Promise<{ write: (data: Uint8Array) => Promise<void>; close: () => Promise<void> }> }>;
      }).showSaveFilePicker;
      if (picker) {
        const handle = await picker.call(window, { suggestedName: manifest.name || 'paksap-attachment' });
        const writer = await handle.createWritable();
        await downloadEncryptedFile(manifest, onProgress, writer);
      } else if(manifest.size>LEGACY_MAX_FILE_BYTES){
        const href=await prepareLocalFileDownload(manifest,onProgress);
        const anchor=document.createElement('a');
        anchor.href=href;anchor.download=manifest.name||'paksap-attachment';
        document.body.appendChild(anchor);anchor.click();anchor.remove();
      } else {
        const blob = await downloadEncryptedFile(manifest, onProgress);
        if (!blob) throw new Error('The browser could not prepare the downloaded file.');
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = manifest.name || 'paksap-attachment';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      }
      return { ok: true };
    } catch (error) {
      console.error('Paksap file download failed', error);
      return { ok: false, error: error instanceof Error ? error.message : 'The attachment could not be downloaded.' };
    }
  };

  const sendTyping = (isTyping: boolean) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN || registeredWsRef.current !== wsRef.current) return;
    if (!selectedContact || selectedContact.contactUid === ECHO_BOT_UID) return;
    if (blockedUidSetRef.current.has(selectedContact.contactUid)||isPendingContact(selectedContact)) return;
    // Typing is best-effort. A socket closing during a call must never abort
    // an already-submitted draft before it reaches the encrypted local queue.
    try{wsRef.current?.send(JSON.stringify({type:'typing:send',targetUid:selectedContact.contactUid,isTyping}));}catch{/* Retry is unnecessary for transient typing indicators. */}
  };

  const refreshCallIce=async()=>{
    try{
      const token=firebaseUser?await firebaseUser.getIdToken():linkedPcSession?.pcSessionToken;
      const res=await fetch('/api/ice-servers',{headers:token?{Authorization:`Bearer ${token}`}:{},cache:'no-store',signal:AbortSignal.timeout(5000)});
      if(res.ok){
        const data=await res.json();
        if(Array.isArray(data.iceServers)&&data.iceServers.length){iceServersRef.current=data.iceServers;p2pTransportRef.current?.setIceServers(data.iceServers);}
      }
    }catch{/* Use the last successful configuration. */}
    return iceServersRef.current;
  };
  const callConnectionFailed=(pc:RTCPeerConnection)=>{
    if(pcRef.current!==pc)return;
    const call=activeCallRef.current;
    if(call&&wsRef.current?.readyState===WebSocket.OPEN&&registeredWsRef.current===wsRef.current)
      wsRef.current.send(JSON.stringify({type:'call:hangup',targetUid:call.peerUid,callId:call.callId}));
    if(call)void logCallRecord({peerUid:call.peerUid,peerName:call.peerName,mediaType:call.mediaType,direction:call.direction,outcome:'missed',durationSeconds:0,sasCode:call.sasCode});
    setAuthError('Call could not connect. Check your internet connection and try again.');
    cleanupCallMedia();setActiveCall(null);
  };
  restartCallRef.current=(force=false)=>{
    const call=activeCallRef.current,pc=pcRef.current,ws=wsRef.current;
    if(!call?.startedAtMs||call.isLoopbackEcho||roomPeerIdRef.current||!pc||!ws||registeredWsRef.current!==ws||ws.readyState!==WebSocket.OPEN||restartBusy.current)return;
    if(!force&&pc.connectionState!=='failed'&&pc.connectionState!=='disconnected')return;
    if(Date.now()-lastRestart.current<10000)return;
    lastRestart.current=Date.now();
    if(call.direction==='incoming'){ws.send(JSON.stringify({type:'call:restart_request',targetUid:call.peerUid,callId:call.callId}));return;}
    restartBusy.current=true;
    void(async()=>{
      try{
        if(pc.signalingState==='have-local-offer')await pc.setLocalDescription({type:'rollback'});
        if(pc.signalingState!=='stable'||pcRef.current!==pc)return;
        const offer=await pc.createOffer({iceRestart:true});await pc.setLocalDescription(offer);
        if(pcRef.current===pc&&wsRef.current===ws&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'call:restart_offer',targetUid:call.peerUid,callId:call.callId,sdp:pc.localDescription}));
      }catch{setCallReconnectNotice('Connection interrupted. Retrying…');}
      finally{if(pcRef.current===pc)restartBusy.current=false;}
    })();
  };
  useEffect(()=>{
    if(!activeCall?.startedAtMs||activeCall.isLoopbackEcho)return;
    const timer=window.setInterval(()=>restartCallRef.current(),6000);
    const wake=()=>restartCallRef.current();
    window.addEventListener('online',wake);document.addEventListener('visibilitychange',wake);
    return()=>{clearInterval(timer);window.removeEventListener('online',wake);document.removeEventListener('visibilitychange',wake);};
  },[activeCall?.callId,activeCall?.startedAtMs,callConnectionEpoch]);

  // Avoid leaving users on Connecting indefinitely. Restarting a negotiation
  // requires both peers; this timeout reports the actual connection outcome.
  useEffect(()=>{
    if(activeCall?.status!=='connecting'||activeCall.isLoopbackEcho)return;
    const pc=pcRef.current;
    const timer=window.setTimeout(()=>{if(pc&&pcRef.current===pc&&pc.connectionState!=='connected')callConnectionFailed(pc);},35000);
    return ()=>window.clearTimeout(timer);
  },[activeCall?.callId,activeCall?.status]);

  useEffect(()=>{
    if(activeCall?.status!=='calling'||activeCall.isLoopbackEcho||roomPeerIdRef.current)return;
    const callId=activeCall.callId;
    const timer=window.setTimeout(()=>{
      const call=activeCallRef.current;
      if(!call||call.callId!==callId||call.status!=='calling')return;
      if(wsRef.current?.readyState===WebSocket.OPEN)wsRef.current.send(JSON.stringify({type:'call:hangup',targetUid:call.peerUid,callId}));
      void logCallRecord({peerUid:call.peerUid,peerName:call.peerName,mediaType:call.mediaType,direction:call.direction,outcome:'missed',durationSeconds:0,sasCode:call.sasCode});
      cleanupCallMedia();setActiveCall(null);setAuthError(call.peerName+' did not answer. They may be offline.');
    },45000);
    return()=>window.clearTimeout(timer);
  },[activeCall?.callId,activeCall?.status]);

  // Start Real WebRTC Encrypted Voice or Video Call
  const startCall = async (mediaType: 'audio' | 'video',peerUid?:string) => {
    if(document.querySelector('[data-group-call-active="true"]')){setAuthError('Leave the active group call before starting another call.');return;}
    const target=peerUid?mergedContacts.find(c=>c.contactUid===peerUid):selectedContact;
    if(peerUid&&!target){setAuthError('Reconnect this contact before calling again.');return;}
    if (!activeUid || !activeIdentity || !target) return;
    if (blockedUidSetRef.current.has(target.contactUid)||isPendingContact(target)) return;
    if(target.contactUid!==ECHO_BOT_UID){try{await currentPeerKey(target);}catch(error){setAuthError(error instanceof Error?error.message:'Could not verify the contact.');return;}}
    if(target.contactUid!==ECHO_BOT_UID&&registeredWsRef.current!==wsRef.current){setAuthError('Connecting to PAKSAP. Please try again shortly.');return;}

    cleanupCallMedia();

    const callId = `call_${crypto.randomUUID()}`;
    pendingIceCallIdRef.current = callId;
    pendingIcePeerRef.current=target.contactUid;
    pendingIceCandidatesRef.current = [];
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: mediaType === 'video' ? HD_CAMERA : false,
      });
    } catch {
      setAuthError(mediaType==='video'?'Camera or microphone access failed. Allow both permissions and try the video call again.':'Microphone access failed. Allow microphone permission and try again.');
      cleanupCallMedia();return;
    }

    localStreamRef.current = stream;
    setCameraFacing(cameraFacingOf(stream.getVideoTracks()[0])||'user');
    setLocalStream(stream);

    const ephCall = await generateEphemeralCallKey();
    callEphPrivRef.current = ephCall.privateKey;

    // Loopback real dual-RTCPeerConnection call for Echo Vault
    if (target.contactUid === ECHO_BOT_UID) {
      const remoteEph = await generateEphemeralCallKey();
      const { frameKeyBytes, sasCode } = await deriveCallSessionSecrets(
        ephCall.privateKey,
        remoteEph.publicKeyB64,
        callId
      );
      callFrameKeyRef.current = frameKeyBytes;

      const callerPc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      const calleePc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      pcRef.current = callerPc;
      loopbackPcRef.current = calleePc;

      stream.getTracks().forEach(track=>{callerPc.addTrack(track,stream);calleePc.addTrack(track,stream);});
      if(!stream.getVideoTracks().length){callerPc.addTransceiver('video',{direction:'sendrecv'});calleePc.addTransceiver('video',{direction:'sendrecv'});}

      const incomingStream = new MediaStream();
      callerPc.ontrack = (ev) => {
        if(!incomingStream.getTracks().some(t=>t.id===ev.track.id))incomingStream.addTrack(ev.track);
        setRemoteStream(new MediaStream(incomingStream.getTracks()));
      };
      callerPc.onicecandidate = (ev) => {
        if (ev.candidate) void calleePc.addIceCandidate(ev.candidate).catch(() => {});
      };
      calleePc.onicecandidate = (ev) => {
        if (ev.candidate) void callerPc.addIceCandidate(ev.candidate).catch(() => {});
      };

      setActiveCall({
        callId,
        peerUid: ECHO_BOT_UID,
        peerName: target.alias,
        peerPhoto: ECHO_BOT_PHOTO,
        mediaType,
        direction: 'outgoing',
        status: 'calling',
        startedAtMs: null,
        sasCode,
        frameCipherMode: 'DTLS-SRTP + ECDH-256 SAS',
        isMicMuted: false,
        isCameraOff: stream.getVideoTracks().length===0,
        isScreenSharing: false,
        isSpeakerMuted: false,
        isLoopbackEcho: true,
      });

      const offer = await callerPc.createOffer();
      await callerPc.setLocalDescription(offer);
      await calleePc.setRemoteDescription(offer);
      const answer = await calleePc.createAnswer();
      await calleePc.setLocalDescription(answer);
      await callerPc.setRemoteDescription(answer);
      void configureVideoQuality(calleePc);

      setActiveCall((prev) =>
        prev ? { ...prev, status: 'connected', startedAtMs: Date.now() } : null
      );
      return;
    }

    // Real P2P WebRTC Call via WebSocket Signaling
    try {
    const pc = new RTCPeerConnection({ iceServers: await refreshCallIce() });
    pcRef.current = pc;
    pc.onconnectionstatechange=()=>{if(pcRef.current!==pc)return;if(pc.connectionState==='connected'){setCallReconnectNotice('');setActiveCall(prev=>prev?{...prev,status:'connected',startedAtMs:prev.startedAtMs||Date.now()}:null);}else if(pc.connectionState==='failed'&&!activeCallRef.current?.startedAtMs)callConnectionFailed(pc);else if(pc.connectionState==='failed'||pc.connectionState==='disconnected'){setCallReconnectNotice('Connection interrupted. Retrying…');setCallConnectionEpoch(n=>n+1);}};

    stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    if(!stream.getVideoTracks().length)pc.addTransceiver('video',{direction:'sendrecv'});
    const remoteMedia = new MediaStream();
    pc.ontrack = (ev) => {
      if(!remoteMedia.getTracks().some(t=>t.id===ev.track.id))remoteMedia.addTrack(ev.track);
      setRemoteStream(new MediaStream(remoteMedia.getTracks()));
    };
    let offerSent=false;
    const localCandidates:RTCIceCandidateInit[]=[];
    const sendCallIce=(candidate:RTCIceCandidateInit)=>{if(wsRef.current?.readyState===WebSocket.OPEN)wsRef.current.send(JSON.stringify({type:'call:ice',targetUid:target.contactUid,callId,candidate}));};
    pc.onicecandidate=ev=>{if(ev.candidate){const candidate=ev.candidate.toJSON();if(offerSent)sendCallIce(candidate);else localCandidates.push(candidate);}};

    const signature = await signCallPayload(`${callId}:${ephCall.publicKeyB64}`, activeIdentity);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    const outgoing:ActiveCallSession={
      callId,
      peerUid: target.contactUid,
      peerName: target.alias,
      peerPhoto: target.photoUrl || '',
      mediaType,
      direction: 'outgoing',
      status: 'calling',
      startedAtMs: null,
      sasCode: 'DERIVING',
      frameCipherMode: 'DTLS-SRTP + ECDH-256 Session Key',
      isMicMuted: false,
      isCameraOff: stream.getVideoTracks().length===0,
      isScreenSharing: false,
      isSpeakerMuted: false,
    };
    activeCallRef.current=outgoing;setActiveCall(outgoing);
    startRingtone('outgoing');

    wsRef.current?.send(
      JSON.stringify({
        type: 'call:offer',
        targetUid: target.contactUid,
        callId,
        resumeKey:(resumeCallRef.current={callId,peerUid:target.contactUid,key:crypto.randomUUID().replace(/-/g,'')}).key,
        mediaType,
        sdp: pc.localDescription,
        ephemeralCallPub: ephCall.publicKeyB64,
        signature,
      })
    );
    offerSent=true;localCandidates.splice(0).forEach(sendCallIce);
    }catch{
      if(pendingIceCallIdRef.current===callId){cleanupCallMedia();setActiveCall(null);setAuthError('Could not start the call. Check your connection and try again.');}
    }
  };

  // Accept incoming WebRTC call
  const acceptIncomingCall = async (asVideo: boolean) => {
    const call = activeCallRef.current;
    if (!call || !call.incomingOfferSdp || !activeIdentity || acceptingCallRef.current===call.callId || call.status!=='ringing') return;
    acceptingCallRef.current=call.callId;
    stopRingtone();

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: asVideo ? HD_CAMERA : false,
      });
    } catch {
      try {
        stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
        if(asVideo)setAuthError('Camera unavailable. You can still see the caller’s video; your camera is off.');
      }catch{acceptingCallRef.current='';setAuthError('Microphone or camera permission was denied. Allow access and try again.');startRingtone('incoming');return;}
    }

    if(activeCallRef.current?.callId!==call.callId||acceptingCallRef.current!==call.callId){stream.getTracks().forEach(t=>t.stop());return;}
    localStreamRef.current = stream;
    setCameraFacing(cameraFacingOf(stream.getVideoTracks()[0])||'user');
    setLocalStream(stream);

    try {
    const iceServers=await refreshCallIce();
    if(activeCallRef.current?.callId!==call.callId||acceptingCallRef.current!==call.callId){stream.getTracks().forEach(t=>t.stop());return;}
    const pc = new RTCPeerConnection({ iceServers });
    pcRef.current = pc;
    pendingIceCallIdRef.current = call.callId;
    pendingIcePeerRef.current=call.peerUid;
    pc.onconnectionstatechange=()=>{if(pcRef.current!==pc)return;if(pc.connectionState==='connected'){setCallReconnectNotice('');setActiveCall(prev=>prev?{...prev,status:'connected',startedAtMs:prev.startedAtMs||Date.now()}:null);}else if(pc.connectionState==='failed'&&!activeCallRef.current?.startedAtMs)callConnectionFailed(pc);else if(pc.connectionState==='failed'||pc.connectionState==='disconnected'){setCallReconnectNotice('Connection interrupted. Retrying…');setCallConnectionEpoch(n=>n+1);}};

    const ephCall = await generateEphemeralCallKey();
    callEphPrivRef.current = ephCall.privateKey;

    let sasCode = call.sasCode;
    let frameCipherMode = 'DTLS-SRTP + ECDH-256 Session Key';
    if (call.incomingEphemeralPub) {
      const derived = await deriveCallSessionSecrets(
        ephCall.privateKey,
        call.incomingEphemeralPub,
        call.callId
      );
      callFrameKeyRef.current = derived.frameKeyBytes;
      sasCode = derived.sasCode;
    }

    stream.getTracks().forEach(track=>pc.addTrack(track,stream));

    const remoteMedia = new MediaStream();
    pc.ontrack = (ev) => {
      if(!remoteMedia.getTracks().some(t=>t.id===ev.track.id))remoteMedia.addTrack(ev.track);
      setRemoteStream(new MediaStream(remoteMedia.getTracks()));
    };
    let answerSent=false;
    const localCandidates:RTCIceCandidateInit[]=[];
    const sendCallIce=(candidate:RTCIceCandidateInit)=>{if(wsRef.current?.readyState===WebSocket.OPEN)wsRef.current.send(JSON.stringify({type:'call:ice',targetUid:call.peerUid,callId:call.callId,candidate}));};
    pc.onicecandidate=ev=>{if(ev.candidate){const candidate=ev.candidate.toJSON();if(answerSent)sendCallIce(candidate);else localCandidates.push(candidate);}};

    await pc.setRemoteDescription(new RTCSessionDescription(call.incomingOfferSdp));
    if(!stream.getVideoTracks().length){const video=pc.getTransceivers().find(t=>t.receiver.track.kind==='video');if(video)video.direction='sendrecv';}
    for (const cand of pendingIceCandidatesRef.current) {
      await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(()=>{});
    }
    pendingIceCandidatesRef.current = [];

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    if(pcRef.current!==pc||activeCallRef.current?.callId!==call.callId||acceptingCallRef.current!==call.callId){pc.close();stream.getTracks().forEach(t=>t.stop());return;}
    wsRef.current?.send(
      JSON.stringify({
        type: 'call:answer',
        targetUid: call.peerUid,
        callId: call.callId,
        resumeKey:(resumeCallRef.current={callId:call.callId,peerUid:call.peerUid,key:crypto.randomUUID().replace(/-/g,'')}).key,
        sdp: pc.localDescription,
        ephemeralCallPub: ephCall.publicKeyB64,
      })
    );
    answerSent=true;localCandidates.splice(0).forEach(sendCallIce);

    setActiveCall({
      ...call,
      mediaType: call.mediaType==='video'?'video':'audio',
      status: pc.connectionState==='connected'?'connected':'connecting',
      startedAtMs: pc.connectionState==='connected'?Date.now():null,
      sasCode,
      frameCipherMode,
      isCameraOff: stream.getVideoTracks().length===0,
    });
    }catch{
      if(acceptingCallRef.current===call.callId){
        if(wsRef.current?.readyState===WebSocket.OPEN)wsRef.current.send(JSON.stringify({type:'call:hangup',targetUid:call.peerUid,callId:call.callId}));
        cleanupCallMedia();setActiveCall(null);setAuthError('Could not accept this call. Update PAKSAP on both devices and try again.');
      }
    }
  };

  const declineIncomingCall = () => {
    const call = activeCallRef.current;
    if (call) {
      wsRef.current?.send(
        JSON.stringify({ type: 'call:decline', targetUid: call.peerUid, callId: call.callId })
      );
      void logCallRecord({
        peerUid: call.peerUid,
        peerName: call.peerName,
        mediaType: call.mediaType,
        direction: 'incoming',
        outcome: 'declined',
        durationSeconds: 0,
        sasCode: call.sasCode,
      });
    }
    cleanupCallMedia();
    setActiveCall(null);
  };

  const hangupCall = () => {
    const call = activeCallRef.current;
    if (call) {
      if (roomPeerIdRef.current) {
        wsRef.current?.send(JSON.stringify({ type: 'room:leave' }));
        roomPeerIdRef.current = '';
      } else if (!call.isLoopbackEcho) {
        const socket=wsRef.current;
        if(socket?.readyState===WebSocket.OPEN&&registeredWsRef.current===socket)socket.send(JSON.stringify({type:'call:hangup',targetUid:call.peerUid,callId:call.callId}));
        else if(resumeCallRef.current?.callId===call.callId)endedCallRef.current=resumeCallRef.current;
      }
      const dur = call.startedAtMs ? Math.floor((Date.now() - call.startedAtMs) / 1000) : 0;
      void logCallRecord({
        peerUid: call.peerUid,
        peerName: call.peerName,
        mediaType: call.mediaType,
        direction: call.direction,
        outcome: call.status === 'connected' ? 'connected' : 'missed',
        durationSeconds: dur,
        sasCode: call.sasCode,
      });
    }
    cleanupCallMedia();
    setActiveCall(null);
  };

  // Direct Encrypted Call Room Mode (works both signed-in and guest)
  const startDirectRoom = async (
    roomId: string,
    mediaType: 'audio' | 'video',
    guestName?: string
  ) => {
    cleanupCallMedia();
    const cleanRoom = roomId.trim().replace(/[^a-zA-Z0-9_\-]/g, '');
    if (!cleanRoom || cleanRoom.length > 128) return;
    if (wsRef.current?.readyState !== WebSocket.OPEN) { setAuthError('Connecting to PAKSAP. Please retry in a moment.'); return; }

    const myPeerId = firebaseUser?.uid || `guest_${crypto.randomUUID().replace(/-/g, '')}`;
    roomPeerIdRef.current = myPeerId;
    const bundle = identityBundle || (await getOrCreateIdentityBundle(myPeerId));
    const ephCall = await generateEphemeralCallKey();
    callEphPrivRef.current = ephCall.privateKey;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: mediaType === 'video' ? HD_CAMERA : false,
      });
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch {
        const ctx = new AudioContext();
        stream = ctx.createMediaStreamDestination().stream;
      }
    }
    localStreamRef.current = stream;
    setCameraFacing(cameraFacingOf(stream.getVideoTracks()[0])||'user');
    setLocalStream(stream);

    const pc = new RTCPeerConnection({ iceServers: await refreshCallIce() });
    pcRef.current = pc;
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    if(!stream.getVideoTracks().length)pc.addTransceiver('video',{direction:'sendrecv'});
    const remoteMedia = new MediaStream();
    pc.ontrack = (ev) => {
      if(!remoteMedia.getTracks().some(t=>t.id===ev.track.id))remoteMedia.addTrack(ev.track);
      setRemoteStream(new MediaStream(remoteMedia.getTracks()));
    };
    pc.onicecandidate = (ev) => {
      if (ev.candidate && roomTargetPeerIdRef.current) {
        wsRef.current?.send(
          JSON.stringify({
            type: 'room:signal',
            targetPeerId: roomTargetPeerIdRef.current,
            signal: { kind: 'ice', candidate: ev.candidate.toJSON() },
          })
        );
      }
    };

    setActiveCall({
      callId: cleanRoom,
      peerUid: cleanRoom,
      peerName: `Room ${cleanRoom}`,
      peerPhoto: '',
      mediaType,
      direction: 'outgoing',
      status: 'calling',
      startedAtMs: null,
      sasCode: 'WAITING',
      frameCipherMode: 'DTLS-SRTP + ECDH-256 Room Key',
      isMicMuted: false,
      isCameraOff: stream.getVideoTracks().length===0,
      isScreenSharing: false,
      isSpeakerMuted: false,
    });

    wsRef.current?.send(
      JSON.stringify({
        type: 'room:join',
        roomId: cleanRoom,
        peerId: myPeerId,
        displayName: guestName || profile?.displayName || 'Paksap Peer',
        ecdhKeyPub: ephCall.publicKeyB64,
        identityKeyPub: bundle.identitySignPub,
        keyFingerprint: bundle.keyFingerprint,
      })
    );
  };

  const toggleMic = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const nextMuted = !activeCallRef.current?.isMicMuted;
    stream.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setActiveCall((prev) => (prev ? { ...prev, isMicMuted: nextMuted } : null));
  };

  const cameraSenders=()=>{
    const peers=[pcRef.current,loopbackPcRef.current].filter((pc):pc is RTCPeerConnection=>!!pc);
    return peers.flatMap(pc=>pc.getTransceivers().filter(t=>t.sender.track?.kind==='video'||(t.receiver.track.kind==='video'&&t.direction!=='recvonly'&&t.direction!=='inactive')).map(t=>t.sender));
  };

  const chooseCamera=async(target:CameraFacing,currentFacing:CameraFacing)=>{
    const pc=pcRef.current,call=activeCallRef.current,stream=localStreamRef.current;
    if(!pc||!call||!stream||call.status!=='connected'||cameraOperation.current||screenShareBusyRef.current||screenStreamRef.current)return;
    if(!cameraSenders().length){setCameraNotice('This call has no outgoing video connection. Start a video call first.');return;}
    const operation=Symbol();cameraOperation.current=operation;setCameraSwitching(true);setCameraNotice('');
    const current=()=>cameraOperation.current===operation&&pcRef.current===pc&&activeCallRef.current?.callId===call.callId&&localStreamRef.current===stream;
    try{
      const result=await changeCamera({stream,senders:cameraSenders,currentFacing,targetFacing:target,quality:HD_CAMERA,isCurrent:current});
      if(!current()||result.cancelled)return;
      setCameraFacing(result.facing);setLocalStream(new MediaStream(stream.getTracks()));
      setActiveCall(prev=>prev?.callId===call.callId?{...prev,isCameraOff:!result.track?.enabled}:prev);
      setCameraNotice(result.notice||'');
      if(result.track)for(const connection of [pcRef.current,loopbackPcRef.current])if(connection)void configureVideoQuality(connection);
    }finally{
      if(cameraOperation.current===operation){cameraOperation.current=null;setCameraSwitching(false);}
    }
  };
  const switchCamera=()=>{
    const call=activeCallRef.current,track=localStreamRef.current?.getVideoTracks().find(t=>t.readyState==='live');
    if(!call||call.isCameraOff||!track)return;
    const facing=cameraFacingOf(track)||cameraFacing;
    void chooseCamera(oppositeFacing(facing),facing);
  };
  const toggleCamera = () => {
    const stream = localStreamRef.current,call=activeCallRef.current;
    if (!stream||!call||cameraOperation.current||screenShareBusyRef.current||screenStreamRef.current) return;
    const nextOff = !call.isCameraOff;
    if(!nextOff&&!stream.getVideoTracks().some(t=>t.readyState==='live')){
      void chooseCamera(cameraFacing,cameraFacing);return;
    }
    stream.getVideoTracks().forEach((t) => {t.enabled = !nextOff;});
    setCameraNotice('');
    setActiveCall((prev) => (prev ? { ...prev, isCameraOff: nextOff } : null));
  };

  const toggleSpeaker = () => {
    setActiveCall((prev) => (prev ? { ...prev, isSpeakerMuted: !prev.isSpeakerMuted } : null));
  };

  const negotiatedVideoSenders=()=>[pcRef.current,loopbackPcRef.current].filter((p):p is RTCPeerConnection=>!!p).flatMap(p=>p.getTransceivers().filter(t=>t.receiver.track.kind==='video'&&(t.currentDirection==='sendrecv'||t.currentDirection==='sendonly')).map(t=>t.sender));
  const toggleScreenShare = async () => {
    const pc=pcRef.current,call=activeCallRef.current;
    if(!pc||!call||call.status!=='connected'){setScreenShareNotice('Connect the call before sharing your screen.');return;}
    if(screenShareBusyRef.current||cameraOperation.current)return;
    const senders=negotiatedVideoSenders();
    if(!senders.length){setScreenShareNotice('This call has no negotiated video connection. Start a video call with the other participant.');return;}
    if(!screenStreamRef.current&&screenCaptureKind()==='unavailable'){setScreenShareNotice(screenCaptureHelp());return;}
    const current=()=>pcRef.current===pc&&activeCallRef.current?.callId===call.callId;
    const camera=()=>localStreamRef.current?.getVideoTracks().find(t=>t.readyState==='live')||null;
    const replace=async(track:MediaStreamTrack|null)=>{
      if(!current())throw new Error('The call has ended.');
      const results=await Promise.allSettled(senders.map(sender=>sender.replaceTrack(track)));
      if(results.some(result=>result.status==='rejected'))throw new Error('The screen could not be sent to every call participant.');
    };
    const stop=async()=>{
      const screen=screenStreamRef.current;if(!screen||!current())return;
      screenStreamRef.current=null;screenShareBusyRef.current=true;
      stopScreenCapture(screen);
      const restored=camera();
      try{await replace(restored);}
      catch{if(current())setScreenShareNotice('Screen sharing ended, but the camera could not be restored. Restart the video call if needed.');}
      finally{
        if(current()){
          screenCaptureAbortRef.current?.abort();screenCaptureAbortRef.current=null;
          setLocalStream(localStreamRef.current?new MediaStream(localStreamRef.current.getTracks()):null);
          setActiveCall(prev=>prev?.callId===call.callId?{...prev,isScreenSharing:false,isCameraOff:!restored?.enabled}:prev);
          for(const p of [pcRef.current,loopbackPcRef.current])if(p)void configureVideoQuality(p);
          screenShareBusyRef.current=false;setScreenSharePending(false);
        }
      }
    };
    if(screenStreamRef.current){await stop();return;}
    const controller=new AbortController();screenCaptureAbortRef.current=controller;
    screenShareBusyRef.current=true;setScreenSharePending(true);setScreenShareNotice('');
    let display:MediaStream|null=null;
    try{
      display=await requestScreenCapture(controller.signal);
      const track=display.getVideoTracks()[0];
      if(!current()||controller.signal.aborted||!track||track.readyState!=='live'){stopScreenCapture(display);return;}
      track.contentHint='detail';
      try{await replace(track);}catch(error){await replace(camera()).catch(()=>{});throw error;}
      if(!current()||controller.signal.aborted){stopScreenCapture(display);return;}
      screenStreamRef.current=display;
      track.onended=()=>{void stop();};
      for(const p of [pcRef.current,loopbackPcRef.current])if(p)void configureVideoQuality(p,true,true);
      setLocalStream(new MediaStream([track,...(localStreamRef.current?.getAudioTracks()||[])]));
      setActiveCall(prev=>prev?.callId===call.callId?{...prev,isScreenSharing:true,isCameraOff:false}:prev);
      if(track.readyState!=='live')await stop();
    }catch(error){
      stopScreenCapture(display);
      if(current()&&!controller.signal.aborted&&!(error instanceof DOMException&&error.name==='AbortError'))setScreenShareNotice(error instanceof Error?error.message:'Screen sharing was not started. Select a screen and allow capture when prompted.');
    }finally{
      if(screenCaptureAbortRef.current===controller){screenShareBusyRef.current=false;setScreenSharePending(false);if(!screenStreamRef.current){controller.abort();screenCaptureAbortRef.current=null;}}
    }
  };

  const upgradeToVideo = async () => {
    const call=activeCallRef.current,pc=pcRef.current,local=localStreamRef.current;
    if(!pc||!call||!local||screenShareBusyRef.current||screenStreamRef.current||cameraOperation.current)return;
    const senders=negotiatedVideoSenders();
    if(!senders.length){setScreenShareNotice('Start a video call with this contact to enable video.');return;}
    const operation=Symbol();cameraOperation.current=operation;setCameraSwitching(true);
    let video:MediaStream|null=null;let changed=false;
    const current=()=>cameraOperation.current===operation&&activeCallRef.current?.callId===call.callId&&pcRef.current===pc;
    try{
      video=await navigator.mediaDevices.getUserMedia({video:HD_CAMERA,audio:false});
      const track=video.getVideoTracks()[0];if(!current()||!track)return;
      const previous=local.getVideoTracks().find(t=>t.readyState==='live')||null;
      try{await Promise.all(senders.map(sender=>sender.replaceTrack(track)));}
      catch(error){await Promise.allSettled(senders.map(sender=>sender.replaceTrack(previous)));throw error;}
      if(!current())return;
      for(const old of local.getVideoTracks()){local.removeTrack(old);old.stop();}
      local.addTrack(track);changed=true;
      setCameraFacing(cameraFacingOf(track)||'user');setLocalStream(new MediaStream(local.getTracks()));
      setActiveCall(prev=>prev?.callId===call.callId?{...prev,mediaType:'video',isCameraOff:false}:prev);
      for(const p of [pcRef.current,loopbackPcRef.current])if(p)void configureVideoQuality(p);
      if(!call.isLoopbackEcho&&!roomPeerIdRef.current)wsRef.current?.send(JSON.stringify({type:'call:upgrade_video',targetUid:call.peerUid,callId:call.callId}));
    }catch{if(current())setCameraNotice('Camera access failed. Check your camera permission.');}
    finally{
      if(!changed)video?.getTracks().forEach(t=>t.stop());
      if(cameraOperation.current===operation){cameraOperation.current=null;setCameraSwitching(false);}
    }
  };

  // Blocking, Unblocking, Privacy, Profile, and Key Rotation
  const blockUser = async (params:{targetUid:string;displayName:string;reason:string;report:boolean}) => {
    if(!firebaseUser)return;
    const user=firebaseUser;
    p2pTransportRef.current?.closePeer(params.targetUid);
    await updateOwnedWorkspace(user,w=>({...w,blocked:[...w.blocked.filter(b=>b.blockedUid!==params.targetUid),{ownerId:user.uid,blockedUid:params.targetUid,displayName:params.displayName,reason:params.reason,reported:params.report,createdAt:Date.now()}]}));
  };
  const manageInboxContact=async(contact:ContactEntry,action:'accept'|'spam'|'ignore'):Promise<{ok:boolean;error?:string}>=>{
    if(!firebaseUser||contact.ownerId!==firebaseUser.uid||contact.isEchoBot)return {ok:false,error:'Manage message requests on your primary device.'};
    try{
      const user=firebaseUser,uid=contact.contactUid;
      if(action==='ignore'){
        p2pTransportRef.current?.closePeer(uid);
        await updateOwnedWorkspace(user,w=>({...w,...changeContactInbox(w.contacts,w.ignoredContacts||[],uid,action)}));
        if(activePeerUidRef.current===uid)setActivePeerUid(ECHO_BOT_UID);
      }else{
        if(action==='spam')p2pTransportRef.current?.closePeer(uid);
        await updateOwnedWorkspace(user,w=>({...w,...changeContactInbox(w.contacts,w.ignoredContacts||[],uid,action)}));
      }
      return {ok:true};
    }catch(error){return {ok:false,error:error instanceof Error?error.message:'Could not update message requests.'};}
  };
  const unblockUser = async (blockedUid:string) => {
    if(firebaseUser)await updateOwnedWorkspace(firebaseUser,w=>({...w,blocked:w.blocked.filter(b=>b.blockedUid!==blockedUid)}));
  };

  const updateProfileMedia=async(updates:Partial<Pick<ProfileMedia,'photoUrl'|'coverUrl'|'shared'>>):Promise<{ok:boolean;error?:string}>=>{
    if(!firebaseUser||!profile)return {ok:false,error:'Sign in on your primary device.'};
    try{
      const previous=ownedWorkspaceRef.current?.profileMedia||{photoUrl:'',coverUrl:'',shared:false,revision:0};
      const next={...previous,...updates,revision:Math.max(Date.now(),previous.revision+1)};
      if(!validProfilePicture(next.photoUrl,15000)||!validProfilePicture(next.coverUrl,35000))throw new Error('Invalid profile photo.');
      await updateOwnedWorkspace(firebaseUser,w=>({...w,profileMedia:next}));
      if(next.shared&&profile.privacyPhoto==='nobody'){
        setProfile(await updateOwnedProfile(firebaseUser,{privacyPhoto:'contacts'}));
      }
      const packet=next.shared?next:{...next,photoUrl:'',coverUrl:''};
      let failed=0;
      if(next.shared||previous.shared)for(const c of contactsRef.current){
        if(blockedUidSetRef.current.has(c.contactUid)||deletedPeerRef.current.has(c.contactUid)||isPendingContact(c))continue;
        const result=await sendMessage(PROFILE_MEDIA_PREFIX+JSON.stringify(packet),'profile_media',c.contactUid);if(!result.ok)failed++;
      }
      return {ok:true,...(failed?{error:'Photos saved locally. '+failed+' contacts could not be queued; reconnect and share again.'}:{})};
    }catch(error){return {ok:false,error:error instanceof Error?error.message:'Could not save profile photos.'};}
  };

  const updateProfileInfo = async (updates: { displayName: string; about: string }) => {
    if (!firebaseUser || !profile) return;
    if(!navigator.onLine)throw Error('Connect to the internet to update the shared profile. Your saved profile is still available offline.');
    setProfile(await updateOwnedProfile(firebaseUser,updates));
  };

  const updatePrivacy = async (updates: {
    privacyLastSeen: PrivacyScope;
    privacyPhoto: PrivacyScope;
    privacyAbout: PrivacyScope;
    privacyCalls: CallPrivacyScope;
    readReceipts: boolean;
  }) => {
    if (!firebaseUser) return;
    if(!navigator.onLine)throw Error('Connect to the internet to change shared privacy rules. Local device settings remain available offline.');
    setProfile(await updateOwnedProfile(firebaseUser,updates));
    if(updates.privacyPhoto==='nobody'&&ownedWorkspaceRef.current?.profileMedia?.shared)await updateProfileMedia({shared:false});
  };

  const updatePrivateSettings = async (updates:Partial<UserPrivateSettings>) => {
    if(firebaseUser&&privateSettings)await updateOwnedWorkspace(firebaseUser,w=>({...w,settings:{...w.settings,...updates,ownerId:w.settings.ownerId,email:w.settings.email}}));
  };
  const rotateMyIdentityKeys = async () => {
    throw new Error('Key rotation is unavailable until safe identity recovery and contact migration are verified.');
  };

  const deleteContact = async (contact: ContactEntry): Promise<{ ok: boolean; error?: string }> => {
    if (!firebaseUser || contact.contactUid === ECHO_BOT_UID || contact.ownerId !== firebaseUser.uid) {
      return { ok: false, error: 'Sign in on your primary device to remove this contact.' };
    }
    try {
      deletedPeerRef.current.add(contact.contactUid);
      p2pTransportRef.current?.closePeer(contact.contactUid);
      await updateOwnedWorkspace(firebaseUser,w=>({...w,contacts:w.contacts.filter(c=>c.contactUid!==contact.contactUid),removedContacts:[...new Set([...(w.removedContacts||[]),contact.contactUid])]}));
      setContacts(previous => previous.filter(c => c.contactUid !== contact.contactUid));
      if (activePeerUidRef.current === contact.contactUid) setActivePeerUid(ECHO_BOT_UID);
      return { ok: true };
    } catch (error) {
      deletedPeerRef.current.delete(contact.contactUid);
      return { ok: false, error: error instanceof Error ? error.message : 'Contact could not be removed.' };
    }
  };

  const toggleContactVerified = async (contact:ContactEntry) => {
    if(firebaseUser&&contact.contactUid!==ECHO_BOT_UID)await updateOwnedWorkspace(firebaseUser,w=>({...w,contacts:w.contacts.map(c=>c.contactUid===contact.contactUid?{...c,isVerified:contact.liveKeyFingerprint!==contact.verifiedFingerprint||!c.isVerified,verifiedFingerprint:contact.liveKeyFingerprint||contact.verifiedFingerprint}:c)}));
  };
  const toggleContactMuted = async (contact:ContactEntry) => {
    if(firebaseUser&&contact.contactUid!==ECHO_BOT_UID)await updateOwnedWorkspace(firebaseUser,w=>({...w,contacts:w.contacts.map(c=>c.contactUid===contact.contactUid?{...c,isMuted:!c.isMuted}:c)}));
  };
  const updateContactPictures=async(uids:string[],mode:ContactPictureMode,photo=''):Promise<{ok:boolean;error?:string}>=>{
    const user=firebaseUser;
    if(!user||!uids.length||uids.includes(ECHO_BOT_UID))return {ok:false,error:'Choose contacts on your primary device.'};
    try{
      const patch=contactPicturePatch(mode,photo);
      const selected=new Set(uids);
      await updateOwnedWorkspace(user,w=>({...w,contacts:w.contacts.map(c=>selected.has(c.contactUid)&&c.ownerId===user.uid?{...c,...patch}:c)}));
      return {ok:true};
    }catch(error){return {ok:false,error:error instanceof Error?error.message:'Contact picture could not be updated.'};}
  };
  const updateChatOrganization=async(contact:ContactEntry,patch:Pick<Partial<ContactEntry>,'isPinned'|'isArchived'|'manuallyUnread'>):Promise<{ok:boolean;error?:string}>=>{
    if(!firebaseUser||contact.ownerId!==firebaseUser.uid||contact.isEchoBot)return {ok:false,error:'Update chat organization on your primary device.'};
    try{await updateOwnedWorkspace(firebaseUser,w=>({...w,contacts:w.contacts.map(c=>c.contactUid===contact.contactUid?{...c,...patch}:c)}));return {ok:true};}
    catch{return {ok:false,error:'Could not update the chat on this device.'};}
  };
  const updateConversationDisappearing = async (seconds:number) => {
    if(!validRetentionSeconds(seconds))return;
    if(!firebaseUser||!selectedContact||selectedContact.contactUid===ECHO_BOT_UID){setDisappearingSeconds(seconds);return;}
    const peer=selectedContact.contactUid,owner=firebaseUser.uid;
    try{
      if(isOwnedUser(firebaseUser)&&peer.startsWith('pk_'))await setConversationRetention(firebaseUser,peer,seconds);
      const convId=getDeterministicConvId(owner,peer);
      await updateOwnedWorkspace(firebaseUser,w=>({...w,disappearing:{...w.disappearing,[convId]:seconds}}));
      if(activeUidRef.current===owner&&activePeerUidRef.current===peer)setDisappearingSeconds(seconds);
    }catch{setAuthError('Could not synchronize the disappearing-message setting. Reconnect and try again.');}
  };

  const clearCurrentChat = () => {
    if (!activeUid) return;
    incomingFileManifestsRef.current.clear();fileReceiveGenerationRef.current++;
    if (activePeerUid === ECHO_BOT_UID) {
      const session=sendSessionRef.current;
      void sendQueueRef.current.run(async()=>{
        if(sendSessionRef.current!==session)return;
        {const load=echoLoadRef.current;if(load?.owner===activeUid)await load.ready;
          const id=(isLinkedPcSession?"offline-linked-echo:":"owned-vault:echo:")+activeUid;await saveLocalMessage({id,conversationId:id,ownerId:isLinkedPcSession?id:activeUid,createdAt:0,payload:[]});
          if(!isLinkedPcSession)localStorage.removeItem(`paksap_echo_msgs_${activeUid}`);
        }
        if(sendSessionRef.current===session)setEchoMessages([]);
      }).catch(()=>setAuthError("Could not clear local Echo history."));
    } else {
      p2pTransportRef.current?.closePeer(activePeerUid);
      setMessages([]);
      const conversationId = getDeterministicConvId(activeUid, activePeerUid);
      void Promise.all([clearLocalHistory(conversationId, activeUid), clearLocalFiles(conversationId)]).catch((error) => console.error('Could not clear local chat and file history:', error));
    }
  };

  // --- QR Pairing & Linked Devices Actions ---
  const inspectQrPairing = async (
    pid: string,
    ch: string
  ): Promise<{ ok: boolean; data?: PairingInspectPayload; error?: string }> => {
    if (!firebaseUser) {
      return { ok: false, error: 'Sign in on your mobile device first.' };
    }
    try {
      const idToken = await firebaseUser.getIdToken();
      const resp = await fetch(
        `/api/pairing/inspect?pid=${encodeURIComponent(pid)}&ch=${encodeURIComponent(ch)}`,
        {
          headers: { Authorization: `Bearer ${idToken}` },
        }
      );
      const data = (await resp.json()) as Partial<PairingInspectPayload> & { error?: string };
      if (!resp.ok || !data.pairingId) {
        return { ok: false, error: data.error || 'Could not retrieve PC pairing request.' };
      }
      return {
        ok: true,
        data: {
          pairingId: data.pairingId,
          challenge: ch,
          deviceName: data.deviceName || 'Desktop PC',
          deviceType: data.deviceType || 'desktop',
          browser: data.browser || 'Web Browser',
          approxLocation: data.approxLocation || 'Browser Session',
          pcFingerprint: data.pcFingerprint || '',
          pcEcdhPub: data.pcEcdhPub || '',
          pcSignPub: data.pcSignPub || '',
          pcDeviceId: data.pcDeviceId || '',
          expiresAt: data.expiresAt || Date.now() + 90_000,
        },
      };
    } catch {
      return { ok: false, error: 'Network error inspecting pairing request.' };
    }
  };

  const approveQrPairing = async (
    payload: PairingInspectPayload
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!firebaseUser || !identityBundle || !profile || !privateSettings) {
      return { ok: false, error: 'Authenticated mobile session required.' };
    }
    try {
      const idToken = await firebaseUser.getIdToken();

      // Wrap ONLY authorized sync key material using ECDH(mobilePriv, pcEcdhPub)
      const wrappedKeyBundle = await wrapDeviceKeyBundleForPc({
        pairingId: payload.pairingId,
        pcEcdhPub: payload.pcEcdhPub,
        mobileIdentity: identityBundle,
        material: {
          syncSessionSeed: crypto.randomUUID(),
          linkedAt: Date.now(),
          mobileFingerprint: identityBundle.keyFingerprint,
        },
      });

      // Encrypt workspace snapshot for the new PC using ECDH-derived AES-256-GCM key
      const snapshotData = {
        profile,
        contacts,
        blockedList,
        callHistory,
        echoMessages,
        privateSettings: {
          ownerId: profile.uid,
          email: privateSettings.email,
          securityNotifications: privateSettings.securityNotifications,
          blockUnknownMessages: privateSettings.blockUnknownMessages??false,
          defaultDisappearingSeconds: privateSettings.defaultDisappearingSeconds,
          appLockEnabled: false,
          appLockPinHash: '',
          twoStepEnabled: privateSettings.twoStepEnabled,
          twoStepPinHash: '',
        },
      };
      const encryptedSnapshot = await encryptLinkedWorkspaceSnapshot({
        pairingId: payload.pairingId,
        pcEcdhPub: payload.pcEcdhPub,
        mobileIdentity: identityBundle,
        snapshot: snapshotData,
      });

      const resp = await fetch('/api/pairing/approve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          pairingId: payload.pairingId,
          challenge: payload.challenge,
          wrappedKeyBundle,
          encryptedSnapshot,
          mobileEcdhPub: identityBundle.ecdhPub,
          mobileSignPub: identityBundle.identitySignPub,
          mobileProfile: {
            uid: profile.uid,
            displayName: profile.displayName,
            paksapCode: profile.paksapCode,
          },
        }),
      });

      const resData = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !resData.ok) {
        return { ok: false, error: resData.error || 'Approval rejected by backend.' };
      }

      await refreshServerDevices();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to approve pairing.',
      };
    }
  };

  const rejectQrPairing = async (pid: string, ch: string) => {
    if (!firebaseUser) return;
    try {
      const idToken = await firebaseUser.getIdToken();
      await fetch('/api/pairing/reject', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ pairingId: pid, challenge: ch }),
      });
    } catch {
      // Ignore transient error
    }
  };

  const completePcQrLogin = async (
    payload: PcPairedPollPayload,
    pcIdentity: DeviceIdentityBundle,
    clientMeta: { deviceName: string; browser: string }
  ) => {
    setAuthError('');
    try {
      // Verify Mobile ECDSA signature & unwrap authorized sync seed
      await unwrapDeviceKeyBundleOnPc({
        pairingId: payload.pairingId,
        wrappedBundleJson: payload.wrappedKeyBundle,
        mobileEcdhPub: payload.mobileEcdhPub,
        mobileSignPub: payload.mobileSignPub,
        pcIdentity,
      });

      const decryptedSnap = await decryptLinkedWorkspaceSnapshot<{
        profile?: UserPublicProfile;
        contacts?: ContactEntry[];
        blockedList?: BlockedEntry[];
        callHistory?: CallRecord[];
        echoMessages?: DecryptedMessage[];
        privateSettings?: UserPrivateSettings;
      }>({
        pairingId: payload.pairingId,
        encryptedSnapshotJson: payload.encryptedSnapshot,
        mobileEcdhPub: payload.mobileEcdhPub,
        pcIdentity,
      });

      const hydratedProfile: UserPublicProfile = decryptedSnap?.profile || {
        uid: payload.uid,
        displayName: String(payload.mobileProfile?.displayName || 'Paksap User'),
        paksapCode: String(
          payload.mobileProfile?.paksapCode || generateDeterministicPaksapCode(payload.uid)
        ),
        about: 'Linked PC Device · Independent E2EE Keys',
        photoUrl: '',
        identityKeyPub: pcIdentity.identitySignPub,
        ecdhKeyPub: pcIdentity.ecdhPub,
        keyFingerprint: pcIdentity.keyFingerprint,
        privacyLastSeen: 'everyone',
        privacyPhoto: 'everyone',
        privacyAbout: 'everyone',
        privacyCalls: 'everyone',
        readReceipts: true,
      };

      const hydratedPrivate: UserPrivateSettings = decryptedSnap?.privateSettings || {
        ownerId: payload.uid,
        email: 'linked-pc@paksap.local',
        securityNotifications: true,
        defaultDisappearingSeconds: 0,
        appLockEnabled: false,
        appLockPinHash: '',
        twoStepEnabled: false,
        twoStepPinHash: '',
      };

      const linkedProfile={...hydratedProfile,identityKeyPub:pcIdentity.identitySignPub,ecdhKeyPub:pcIdentity.ecdhPub,keyFingerprint:pcIdentity.keyFingerprint};
      const session:LinkedPcSessionState={
        pcSessionToken:payload.pcSessionToken,sessionExpiresAt:payload.sessionExpiresAt,uid:payload.uid,deviceId:payload.deviceId,
        mobileEcdhPub:payload.mobileEcdhPub,mobileSignPub:payload.mobileSignPub,deviceName:clientMeta.deviceName,browser:clientMeta.browser,
      };
      await rememberOfflineLinked({session,identity:pcIdentity,profile:linkedProfile,settings:hydratedPrivate,contacts:decryptedSnap?.contacts||[],blocked:decryptedSnap?.blockedList||[],calls:decryptedSnap?.callHistory||[]});
      forgetOfflineAccount();
      const echoId='offline-linked-echo:'+payload.uid;
      if(decryptedSnap?.echoMessages?.length)await saveLocalMessage({id:echoId,conversationId:echoId,ownerId:echoId,createdAt:0,payload:decryptedSnap.echoMessages});
      setPcDeviceIdentity(pcIdentity);setProfile(linkedProfile);setPrivateSettings(hydratedPrivate);
      setContacts(decryptedSnap?.contacts||[]);setBlockedList(decryptedSnap?.blockedList||[]);setCallHistory(decryptedSnap?.callHistory||[]);
      setIsAppLocked(Boolean(hydratedPrivate.appLockEnabled&&hydratedPrivate.appLockPinHash));
      setLinkedPcSession(session);

      // Fetch active linked devices using the new PC Bearer token
      const devResp = await fetch('/api/devices', {
        headers: { Authorization: `Bearer ${payload.pcSessionToken}` },
      });
      if (devResp.ok) {
        const devData = (await devResp.json()) as { devices?: LinkedDeviceInfo[] };
        if (Array.isArray(devData.devices)) {
          setLinkedDevices(devData.devices);
        }
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Failed to verify E2EE pairing keys on PC.'
      );
    }
  };

  const revokeLinkedDevice = async (deviceId: string) => {
    if (!firebaseUser) return;
    try {
      const idToken = await firebaseUser.getIdToken();
      const response=await fetch('/api/devices/revoke', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ deviceId }),
      });

      if(!response.ok||!(await response.json()).ok)throw new Error('Could not remove this linked device.');
      // QR-linked devices have independent keys. Revoking their server session
      // must not rotate the account identity and lock every other valid login.
      await refreshServerDevices();
    } catch(error) {
      setAuthError(error instanceof Error?error.message:'Could not remove linked device.');
    }
  };

  const logoutLinkedPc = async () => {
    forgetOfflineLinked();
    if (linkedPcSession) {
      try {
        await fetch('/api/devices/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${linkedPcSession.pcSessionToken}` },
        });
      } catch {
        // Ignore network error on logout
      }
    }
    cleanupCallMedia();
    setActiveCall(null);
    forgetOfflineLinked();setLinkedPcSession(null);
    setPcDeviceIdentity(null);
    setProfile(null);
    setPrivateSettings(null);
    setContacts([]);
    setBlockedList([]);
    setCallHistory([]);
    setEchoMessages([]);
    setLinkedDevices([]);
  };

  return {
    authReady,
    firebaseUser,
    firstPartyAccount: isOwnedUser(firebaseUser),
    signInOwned,
    activeUid,
    isLinkedPcSession,
    linkedPcSession,
    linkedDevices,
    authError,recoveryOwnerId,recoveryFingerprint,recoverPrimaryBrowser,
    dismissAuthError:()=>setAuthError(''),
    signingIn,
    profile:profile&&localProfileMedia?.uid===activeUid?{...profile,photoUrl:localProfileMedia.media.photoUrl,coverUrl:localProfileMedia.media.coverUrl}:profile,
    privateSettings,
    isAppLocked,
    setIsAppLocked,
    contacts: mergedContacts,
    blockedList,
    blockedUidSet,
    callHistory,removeCallHistory,
    presenceMap,
    p2pConnectionMap,
    activePeerUid,
    setActivePeerUid,
    selectedContact,
    messages,
    unreadByPeer,lastAlert,setViewedPeer,dismissAlert,
    disappearingSeconds,
    safetyNumber,
    activeCall,
    localStream,
    remoteStream,
    callStats,
    signOut,
    addContactByCode,
    sendMessage,sendSocial,subscribeSocial,registerIncomingStatusFile,transmitStatusFile,statusConnectionEpoch,statusDiscovery,discoverPublicStatuses,announcePublicStatus,reelDiscovery,discoverReels,checkReels,stopReels,announceReel,reelAuthorReady,registerIncomingReelFile,reactToMessage,editTextMessage,
    sendFile,
    resumeFileTransfer,withdrawVoiceNote,retryMessage,
    downloadFile,
    sendTyping,
    startCall,
    acceptIncomingCall,
    declineIncomingCall,
    hangupCall,callReconnectNotice,
    startDirectRoom,subscribeGroupEvents,sendGroupSignal,groupIceServers,refreshCallIce,signGroupTicket,sendManagedGroupUpdate,
    toggleMic,
    toggleCamera,
    switchCamera,cameraFacing,cameraSwitching,cameraNotice,
    toggleSpeaker,
    toggleScreenShare,screenSharePending,screenShareNotice,
    upgradeToVideo,
    blockUser,manageInboxContact,
    unblockUser,
    updateProfileInfo,
    updateProfileMedia,
    profileMediaShared:localProfileMedia?.uid===activeUid&&localProfileMedia.media.shared,
    updatePrivacy,
    updatePrivateSettings,
    rotateMyIdentityKeys,
    deleteContact,
    toggleContactVerified,
    toggleContactMuted,updateChatOrganization,updateContactPictures,
    updateConversationDisappearing,
    clearCurrentChat,
    inspectQrPairing,
    approveQrPairing,
    rejectQrPairing,
    completePcQrLogin,
    revokeLinkedDevice,
    logoutLinkedPc,
  };
}

