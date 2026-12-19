import {PublicReelsLink} from './components/YouTubeReels';
import {youtubeReelsAllowed} from './services/youtubeReels';
import {useReels} from './hooks/useReels';
import {ReelPanel} from './components/ReelPanel';
import {useConnectivity} from './hooks/useConnectivity';
import {usePromotions} from './hooks/usePromotions';
import {BusinessProfileSettings,PromotionPrivacySettings,PromotionDirectory} from './components/PromotionPanels';
import {useSocialFeatures} from './hooks/useSocialFeatures';
import {ContactLocationPanel,LocationSettings,LocationCard,UpdatesView,StatusPrivacySettings} from './components/SocialPanels';
import {parseCurrentLocation} from './services/socialProtocol';
import {MapPin} from './components/PaksapIcons';
import {CircleDashed} from 'lucide-react';
import {MonogramAvatar} from './components/MonogramAvatar';
import {contactPicture,type ContactPictureMode} from './services/contactPictures';
import {prepareProfilePicture} from './services/profileMedia';
import {isPendingContact,evaluateMessageSafety,safetyNotice} from './services/messageSafety';
import {flushSync} from 'react-dom';
import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  MessageSquare,
  Bell,
  PhoneCall,
  Users,
  Ban,
  Settings,
  Lock,
  Video,
  Search,
  UserPlus,
  Send,
  Mic,
  Square,
  Check,
  CheckCheck,
  ShieldCheck,
  ArrowLeft,
  Copy,
  Link2,
  PhoneIncoming,
  PhoneOutgoing,
  PhoneMissed,
  ShieldAlert,
  Paperclip,
  Download,
  File as FileIcon,
  CloudDownload,
  CloudUpload,
  Image as ImageIcon,
  X,
  Trash2,Pin,Archive,Smile,Share2,Menu,Pencil,MoreHorizontal,Eye,Info,Reply,Clock,LogOut,
} from './components/PaksapIcons';
import {isOwnedUser} from './services/ownedAccountClient';
import {shareText} from './services/shareText';
import {AttachmentViewer} from './components/AttachmentViewer';
import {previewKind} from './services/attachmentPreview';
import type {DecryptedMessage} from './types/paksap';
import {MessageReaction,ReactionPicker} from './components/ReactionPicker';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthConnectionStatus } from './components/AuthOpeningScreen';
const AuthGate = lazy(() => import('./components/AuthGate').then(module => ({ default: module.AuthGate })));
const AppLockScreen = lazy(() => import('./components/AppLockScreen').then(module => ({ default: module.AppLockScreen })));
const CallOverlay = lazy(() => import('./components/CallOverlay').then(module => ({ default: module.CallOverlay })));
const SafetyCodeModal = lazy(() => import('./components/SafetyCodeModal').then(module => ({ default: module.SafetyCodeModal })));
const BlockModal = lazy(() => import('./components/BlockModal').then(module => ({ default: module.BlockModal })));
const AddContactModal = lazy(() => import('./components/AddContactModal').then(module => ({ default: module.AddContactModal })));
const ContactInfoDrawer = lazy(() => import('./components/ContactInfoDrawer').then(module => ({ default: module.ContactInfoDrawer })));
const SettingsView = lazy(() => import('./components/SettingsView').then(module => ({ default: module.SettingsView })));
const LinkDeviceScannerModal = lazy(() => import('./components/LinkDeviceScannerModal').then(module => ({ default: module.LinkDeviceScannerModal })));
const GroupCallsPanel=lazy(()=>import('./components/GroupCallsPanel').then(module=>({default:module.GroupCallsPanel})));
const ChatExportDialog=lazy(()=>import('./components/ChatExportDialog').then(module=>({default:module.ChatExportDialog})));
const QuickBackupPanel=lazy(()=>import('./components/BackupPanel').then(module=>({default:module.BackupPanel})));
import {conversationMessages,messageSearchText,copyChatText} from './services/chatExport';
import {useChatWallpaper} from './hooks/useChatWallpaper';
import {chatWallpaperStyle} from './components/ChatWallpaperSettings';
import {readThemePreference,persistThemePreference,type ThemePreference} from './services/themePreference';
import {installAppBackNavigation,closeBrowserApp} from './services/appNavigation';
import {useAppBackLayer} from './hooks/useAppBackLayer';
import { usePaksapEngine } from './hooks/usePaksapEngine';
import { applyWhatsAppPrivacyMask } from './services/paksapPrivacy';

type NavTab = 'chats' | 'reels' | 'updates' | 'calls' | 'contacts' | 'blocked' | 'settings';

function parseRoomFromHash(): string {
  const hash = window.location.hash || '';
  const match = hash.match(/room=([a-zA-Z0-9_\-]+)/);
  return match ? match[1] : '';
}

function parseFileMessagePayload(plaintext: string): { name: string; size: number; mimeType: string } | null {
  const prefix = 'PAKSAP_FILE_V1:';
  if (!plaintext.startsWith(prefix)) return null;
  try {
    const value = JSON.parse(plaintext.slice(prefix.length)) as { name?: unknown; size?: unknown; mimeType?: unknown; version?: unknown };
    if ((value.version === 1 || value.version === 2) && typeof value.name === 'string' && Number.isSafeInteger(value.size) && Number(value.size) > 0) {
      return { name: value.name, size: Number(value.size), mimeType: typeof value.mimeType === 'string' ? value.mimeType : 'application/octet-stream' };
    }
  } catch { /* invalid attachment manifest */ }
  return null;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`;
}

function parseVoiceMessagePayload(plaintext: string): { mimeType: string; data: string } | null {
  const prefix = 'PAKSAP_VOICE_V1:';
  if (!plaintext.startsWith(prefix)) return null;
  try {
    const parsed = JSON.parse(plaintext.slice(prefix.length)) as { mimeType?: unknown; data?: unknown };
    if (
      typeof parsed.mimeType === 'string' &&
      parsed.mimeType.startsWith('audio/') &&
      typeof parsed.data === 'string' &&
      /^[A-Za-z0-9+/=_-]+$/.test(parsed.data)
    ) {
      return { mimeType: parsed.mimeType, data: parsed.data };
    }
  } catch {
    // Treat malformed encrypted payloads as unavailable audio.
  }
  return null;
}

function PaksapWorkspace() {
  const engine = usePaksapEngine();
  const online=useConnectivity();
  const offlineNotice=!online?<div role="status" className="ps-offline-notice"><span aria-hidden="true"/> Offline · saved data is available. New deliveries wait for internet.</div>:null;
  const social=useSocialFeatures({owner:engine.activeUid&&engine.profile&&engine.privateSettings&&!engine.isAppLocked?engine.activeUid:'',contacts:engine.contacts,blocked:engine.blockedUidSet,presence:engine.presenceMap,send:engine.sendSocial,subscribe:engine.subscribeSocial,connectionEpoch:engine.statusConnectionEpoch,discovery:engine.statusDiscovery,discoverPublic:engine.discoverPublicStatuses,announcePublic:engine.announcePublicStatus,registerIncomingStatusFile:engine.registerIncomingStatusFile,transmitStatusFile:engine.transmitStatusFile,downloadFile:engine.downloadFile});
  const promotions=usePromotions(!engine.isAppLocked&&engine.activeUid&&engine.profile&&isOwnedUser(engine.firebaseUser)?engine.firebaseUser:undefined,online);
  const reels=useReels({owner:engine.activeUid&&engine.profile&&engine.privateSettings&&!engine.isAppLocked?engine.activeUid:'',name:engine.profile?.displayName||'',ready:!!engine.privateSettings&&!engine.isLinkedPcSession,online,policy:{audience:'contacts'},viewPolicy:'everyone',contacts:engine.contacts,blocked:engine.blockedUidSet,connectionEpoch:engine.statusConnectionEpoch,discovery:engine.reelDiscovery,send:engine.sendSocial,subscribe:engine.subscribeSocial,announce:engine.announceReel,authorReady:engine.reelAuthorReady,discover:engine.discoverReels,check:engine.checkReels,stop:engine.stopReels,registerIncoming:engine.registerIncomingReelFile,transmit:engine.transmitStatusFile});
  const [showLocation,setShowLocation]=useState(false);
  useEffect(()=>{setShowLocation(false);},[engine.activePeerUid,engine.activeUid,engine.isAppLocked]);


  const wallpaper=useChatWallpaper(engine.isAppLocked?'':engine.activeUid||'');
  const [appearance,setAppearance]=useState<ThemePreference>(readThemePreference);
  useEffect(()=>{
    const media=matchMedia('(prefers-color-scheme: dark)');
    const apply=()=>{const resolved=appearance==='system'?(media.matches?'dark':'light'):appearance;document.documentElement.dataset.paksapTheme=resolved;document.documentElement.classList.toggle('dark',resolved==='dark');document.querySelector('meta[name=theme-color]')?.setAttribute('content',resolved==='light'?'#ffffff':'#0b1422');};
    apply();persistThemePreference(appearance);media.addEventListener('change',apply);
    return()=>media.removeEventListener('change',apply);
  },[appearance]);
  const [navTab, setNavTab] = useState<NavTab>('chats');
  const [profileFocus,setProfileFocus]=useState(0);
  const openMyProfile=()=>{setShowWorkspaceMenu(false);setProfileFocus(v=>v+1);setNavTab('settings');};
  const [quickAction,setQuickAction]=useState('');
  const [selectedMessageIds,setSelectedMessageIds]=useState<string[]>([]);
  const [selectingMessages,setSelectingMessages]=useState(false);
  const [previewMessage,setPreviewMessage]=useState<DecryptedMessage|null>(null);
  const [forwardTexts,setForwardTexts]=useState<string[]|null>(null);
  const [forwardTargets,setForwardTargets]=useState<string[]>([]);
  const [forwardBusy,setForwardBusy]=useState(false);
  const [forwardError,setForwardError]=useState('');
  useEffect(()=>setForwardError(''),[forwardTexts]);
  const longPress=useRef<{timer:number;x:number;y:number}|null>(null);
  const cancelLongPress=()=>{if(longPress.current)window.clearTimeout(longPress.current.timer);longPress.current=null;};
  const toggleMessage=(id:string)=>setSelectedMessageIds(v=>v.includes(id)?v.filter(x=>x!==id):[...v,id]);
  useEffect(()=>{setQuickAction('');setPreviewMessage(null);setSelectingMessages(false);setSelectedMessageIds([]);setForwardTexts(null);setForwardTargets([]);cancelLongPress();},[engine.activePeerUid,engine.activeUid,engine.isAppLocked,navTab]);
  useEffect(()=>()=>cancelLongPress(),[]);

  const [searchQuery, setSearchQuery] = useState('');
  const [callFilter,setCallFilter]=useState<'all'|'missed'|'incoming'|'outgoing'>('all');
  const [callDeleteBusy,setCallDeleteBusy]=useState(false);
  const [callHistoryNotice,setCallHistoryNotice]=useState('');
  const [unreadOnly,setUnreadOnly]=useState(false);
  const [inboxFilter,setInboxFilter]=useState<'normal'|'request'|'spam'>('normal');
  const [archivedOnly,setArchivedOnly]=useState(false);
  const [chatSearchOpen,setChatSearchOpen]=useState(false);
  const [chatSearch,setChatSearch]=useState('');
  const [showChatExport,setShowChatExport]=useState(false);
  const [quickBackup,setQuickBackup]=useState<'backup'|'restore'|null>(null);
  const [showWorkspaceMenu,setShowWorkspaceMenu]=useState(false);
  const [selectingContacts,setSelectingContacts]=useState(false);
  const [selectedContacts,setSelectedContacts]=useState<string[]>([]);
  const [bulkBusy,setBulkBusy]=useState(false);
  const [forwardContacts,setForwardContacts]=useState(false);
  const [inviteCode,setInviteCode]=useState(()=>{const raw=new URLSearchParams(location.hash.slice(1)).get('connect')||'';return /^PK-[A-Z0-9]{6,39}$/.test(raw.toUpperCase())?raw.toUpperCase():'';});
  const inviteAttempt=useRef('');
  useEffect(()=>{const read=()=>{const raw=new URLSearchParams(location.hash.slice(1)).get('connect')||'';if(/^PK-[A-Z0-9]{6,39}$/.test(raw.toUpperCase())){inviteAttempt.current='';setInviteCode(raw.toUpperCase());}};window.addEventListener('hashchange',read);return()=>window.removeEventListener('hashchange',read);},[]);

  useEffect(()=>{setSelectingContacts(false);setSelectedContacts([]);setShowWorkspaceMenu(false);setForwardContacts(false);},[navTab,engine.activeUid,engine.isAppLocked,inboxFilter]);
  useEffect(()=>{
    if(!inviteCode||!engine.activeUid||!engine.profile||engine.isAppLocked||!engine.firebaseUser)return;
    const key=engine.activeUid+':'+inviteCode;
    if(inviteAttempt.current===key)return;
    inviteAttempt.current=key;
    const existing=engine.contacts.find(c=>c.paksapCode===inviteCode&&!c.isEchoBot);
    const connect=existing?(engine.setActivePeerUid(existing.contactUid),Promise.resolve({ok:true,error:undefined})):engine.addContactByCode(inviteCode);
    void connect.then(result=>{
      if(result.ok){setNavTab('chats');setMobileShowChat(true);setInviteCode('');const hash=new URLSearchParams(location.hash.slice(1));hash.delete('connect');history.replaceState(history.state,'',location.pathname+location.search+(hash.size?'#'+hash.toString():''));}
      else setActionStatus(result.error||'Invitation could not be opened. Use Connect to try again.');
    }).catch(()=>setActionStatus('Invitation could not be opened.'));
  },[inviteCode,engine.activeUid,engine.profile,engine.isAppLocked,engine.firebaseUser]);
  useEffect(()=>{if(!engine.authError||!engine.activeUid||!engine.profile||!engine.privateSettings)return;const timer=window.setTimeout(engine.dismissAuthError,5000);return()=>clearTimeout(timer);},[engine.authError,engine.activeUid,engine.profile,engine.privateSettings]);
  const [actionStatus,setActionStatus]=useState('');
  const chatSearchRef=useRef<HTMLInputElement>(null);
  useEffect(()=>{setChatSearchOpen(false);setChatSearch('');setShowChatExport(false);setActionStatus('');},[engine.activePeerUid,engine.activeUid,engine.isAppLocked]);
  useEffect(()=>{if(engine.isAppLocked||!engine.activeUid)setQuickBackup(null);},[engine.isAppLocked,engine.activeUid]);
  useEffect(()=>{if(chatSearchOpen)chatSearchRef.current?.focus();},[chatSearchOpen]);
  useEffect(()=>{if(!actionStatus)return;const timer=window.setTimeout(()=>setActionStatus(''),3500);return()=>clearTimeout(timer);},[actionStatus]);
  const draftKey=JSON.stringify([engine.activeUid,engine.activePeerUid]);
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const draftsRef=useRef<Record<string,string>>({});
  const composerText=drafts[draftKey]||'';
  const setComposerText=(text:string)=>{
    draftsRef.current={...draftsRef.current,[draftKey]:text};
    setDrafts(draftsRef.current);
  };
  type UnsentText={id:string;text:string;error:string};
  const [unsentTexts,setUnsentTexts]=useState<Record<string,UnsentText[]>>({});
  const [preparingTexts,setPreparingTexts]=useState<Record<string,number>>({});
  const draftSessionRef=useRef({owner:engine.activeUid,locked:engine.isAppLocked});
  if(draftSessionRef.current.owner!==engine.activeUid||draftSessionRef.current.locked!==engine.isAppLocked)
    draftSessionRef.current={owner:engine.activeUid,locked:engine.isAppLocked};
  useEffect(()=>{draftsRef.current={};setDrafts({});setUnsentTexts({});setPreparingTexts({});},[engine.activeUid,engine.isAppLocked]);
  const unsent=unsentTexts[draftKey]||[];
  const removeUnsent=(id:string)=>setUnsentTexts(prev=>({...prev,[draftKey]:(prev[draftKey]||[]).filter(item=>item.id!==id)}));
  const [editingMessage,setEditingMessage]=useState<{id:string;text:string}|null>(null);
  const [reactionMessage,setReactionMessage]=useState('');
  const [messageActionBusy,setMessageActionBusy]=useState(false);
  useEffect(()=>{setEditingMessage(null);setReactionMessage('');setMessageActionBusy(false);},[draftKey,engine.isAppLocked]);
  const [composerError, setComposerError] = useState('');
  useEffect(()=>setComposerError(''),[draftKey,engine.isAppLocked]);
  const [isSending, setIsSending] = useState(false);
  const [fileProgress, setFileProgress] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerInputRef=useRef<HTMLTextAreaElement>(null);
  const [emojiOpen,setEmojiOpen]=useState(false);
  useEffect(()=>setEmojiOpen(false),[draftKey,engine.isAppLocked]);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceDraft,setVoiceDraft]=useState<{key:string;payload:string}|null>(null);
  const voiceScopeRef=useRef(draftKey);
  voiceScopeRef.current=engine.isAppLocked?'':draftKey;
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceTimerRef = useRef<number | null>(null);
  useEffect(()=>{
    setVoiceDraft(null);
    if(voiceTimerRef.current!==null)window.clearTimeout(voiceTimerRef.current);
    const recorder=mediaRecorderRef.current;
    if(recorder?.state==='recording'){recorder.onstop=null;recorder.stop();}
    voiceStreamRef.current?.getTracks().forEach(track=>track.stop());
    voiceStreamRef.current=null;setIsRecordingVoice(false);
  },[draftKey,engine.isAppLocked]);
  const [mobileShowChat, setMobileShowChat] = useState(false);

  const [showInfoDrawer, setShowInfoDrawer] = useState(false);
  useEffect(()=>{setShowInfoDrawer(false);},[engine.activePeerUid,navTab,engine.isAppLocked]);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [groupInvite]=useState(()=>new URLSearchParams(window.location.hash.replace(/^#/, '')).get('group')||'');
  const [showGroups,setShowGroups]=useState(Boolean(groupInvite));
  const [groupCallActive,setGroupCallActive]=useState(false);
  useEffect(()=>{if(engine.isAppLocked||(!engine.activeUid&&!groupInvite))setShowGroups(false);},[engine.isAppLocked,engine.activeUid,groupInvite]);
  const [showLinkScanner, setShowLinkScanner] = useState(false);
  const [blockModalState, setBlockModalState] = useState<{ open: boolean; report: boolean }>({
    open: false,
    report: false,
  });
  const [copiedCode, setCopiedCode] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const messageCanvasRef=useRef<HTMLDivElement>(null);
  const typingTimeoutRef = useRef<number | null>(null);
  const initialRoomCode = useMemo(() => parseRoomFromHash(), []);
  const [wideLayout,setWideLayout]=useState(()=>matchMedia('(min-width: 960px)').matches);
  useEffect(()=>{if(!mobileShowChat&&!wideLayout)setShowInfoDrawer(false);},[mobileShowChat,wideLayout]);
  useEffect(()=>{const query=matchMedia('(min-width: 960px)');const update=()=>setWideLayout(query.matches);query.addEventListener('change',update);return()=>query.removeEventListener('change',update);},[]);
  useEffect(()=>{
    const update=()=>engine.setViewedPeer(!engine.isAppLocked&&document.visibilityState==='visible'&&navTab!=='settings'&&navTab!=='updates'&&navTab!=='reels'&&(wideLayout||mobileShowChat)?engine.activePeerUid:'');
    const leave=()=>engine.setViewedPeer('');
    update();document.addEventListener('visibilitychange',update);window.addEventListener('pagehide',leave);return()=>{document.removeEventListener('visibilitychange',update);window.removeEventListener('pagehide',leave);};
  },[engine.activePeerUid,engine.isAppLocked,navTab,wideLayout,mobileShowChat,engine.setViewedPeer]);
  useEffect(()=>{if(!engine.lastAlert)return;const timer=window.setTimeout(engine.dismissAlert,6500);return()=>clearTimeout(timer);},[engine.lastAlert,engine.dismissAlert]);
  const unreadTotal=engine.contacts.filter(c=>!isPendingContact(c)).reduce((sum,c)=>sum+Math.max(engine.unreadByPeer[c.contactUid]||0,c.manuallyUnread?1:0),0);


  useEffect(() => {
    const canvas=messageCanvasRef.current;
    if(!chatSearchOpen&&canvas)canvas.scrollTop=canvas.scrollHeight;
  }, [engine.messages.length, engine.activePeerUid,chatSearchOpen]);

  useEffect(()=>{
    // Only a focused text entry with a substantially occluded visual viewport
    // is treated as a keyboard. An unfocused/stale viewport must never shorten
    // the workspace or leave a blank strip beneath the navigation.
    const viewport=window.visualViewport;
    const root=document.documentElement;
    const update=()=>{
      const field=document.activeElement;
      const editing=field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement &&
        !field.readOnly && !['button','checkbox','radio','range','file','color','submit','reset','hidden'].includes(field.type)) ||
        (field instanceof HTMLElement && field.isContentEditable);
      const keyboard=viewport&&editing&&window.innerWidth<960&&Math.abs(viewport.scale-1)<0.01&&window.innerHeight-viewport.height>100;
      if(keyboard)root.style.setProperty('--paksap-keyboard-height',Math.floor(viewport.height)+'px');
      else root.style.removeProperty('--paksap-keyboard-height');
    };
    update();viewport?.addEventListener('resize',update);viewport?.addEventListener('scroll',update);
    window.addEventListener('resize',update);window.addEventListener('pageshow',update);
    document.addEventListener('focusin',update);document.addEventListener('focusout',update);
    document.addEventListener('visibilitychange',update);
    return()=>{
      viewport?.removeEventListener('resize',update);viewport?.removeEventListener('scroll',update);
      window.removeEventListener('resize',update);window.removeEventListener('pageshow',update);
      document.removeEventListener('focusin',update);document.removeEventListener('focusout',update);
      document.removeEventListener('visibilitychange',update);
      root.style.removeProperty('--paksap-keyboard-height');
    };
  },[]);
  useEffect(()=>{
    const field=composerInputRef.current;
    if(field){field.style.height='auto';field.style.height=Math.min(field.scrollHeight,112)+'px';}
  },[composerText,draftKey,mobileShowChat,wideLayout,showInfoDrawer]);

  useEffect(() => () => {
    if (voiceTimerRef.current !== null) window.clearTimeout(voiceTimerRef.current);
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state === 'recording') {
      recorder.onstop = null;
      recorder.stop();
    }
    voiceStreamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  const [exitPrompt,setExitPrompt]=useState(false);
  const openExit=()=>{
    const native=(window as Window&{PaksapNavigation?:{exitApp:()=>void}}).PaksapNavigation;
    if(native){native.exitApp();return;}
    setExitPrompt(true);
  };
  const resetHome=()=>{
    setNavTab('chats');setMobileShowChat(false);setShowInfoDrawer(false);
    setInboxFilter('normal');setUnreadOnly(false);setArchivedOnly(false);setSearchQuery('');
  };
  // Each Back closes only the foremost app surface. A repeated Back on the
  // home screen is a no-op, not logout, history deletion, or app termination.
  useAppBackLayer(true,0,()=>{
    if(!engine.authReady||engine.isAppLocked||!engine.activeUid)return false;
    if(previewMessage){setPreviewMessage(null);return true;}
    if(forwardTexts){if(!forwardBusy)setForwardTexts(null);return true;}
    if(forwardContacts){if(!bulkBusy)setForwardContacts(false);return true;}
    if(quickBackup){setQuickBackup(null);return true;}
    if(showChatExport){setShowChatExport(false);return true;}
    if(showLinkScanner){setShowLinkScanner(false);return true;}
    if(blockModalState.open){setBlockModalState({open:false,report:false});return true;}
    if(showSafetyModal){setShowSafetyModal(false);return true;}
    if(showAddModal){setShowAddModal(false);return true;}
    if(showGroups&&!groupCallActive){setShowGroups(false);return true;}
    if(showInfoDrawer){setShowInfoDrawer(false);return true;}
    if(showLocation){setShowLocation(false);return true;}
    if(showWorkspaceMenu){setShowWorkspaceMenu(false);return true;}
    if(quickAction){setQuickAction('');return true;}
    if(reactionMessage){setReactionMessage('');return true;}
    if(editingMessage){if(!messageActionBusy)setEditingMessage(null);return true;}
    if(emojiOpen){setEmojiOpen(false);return true;}
    if(selectingMessages){setSelectingMessages(false);setSelectedMessageIds([]);return true;}
    if(selectingContacts){setSelectingContacts(false);setSelectedContacts([]);return true;}
    if(chatSearchOpen){setChatSearchOpen(false);setChatSearch('');return true;}
    if(navTab==='reels'){setNavTab('settings');return true;}
    if(navTab==='settings'){resetHome();return true;}
    if(isRecordingVoice){setActionStatus('Finish or cancel your voice recording before leaving the chat.');return true;}
    if(mobileShowChat){setMobileShowChat(false);return true;}
    if(navTab!=='chats'||inboxFilter!=='normal'||unreadOnly||archivedOnly||searchQuery){resetHome();return true;}
    return false;
  });
  useAppBackLayer(exitPrompt,200,()=>{setExitPrompt(false);return true;});
  useEffect(()=>installAppBackNavigation(),[]);
  const exitControls=<>
    {exitPrompt&&<div className="fixed inset-0 z-[120] bg-black/70 p-4 flex items-center justify-center"><section role="dialog" aria-modal="true" data-paksap-action="exit" aria-label="Exit PAKSAP" className="w-full max-w-sm bg-[#111B21] text-[#E9EDEF] p-5 rounded-2xl border border-[#34505b] space-y-4"><h2 className="font-semibold text-lg">{(engine.activeCall||groupCallActive)?'Keep your call running?':'Exit PAKSAP?'}</h2><p className="text-sm text-[#AEBAC1]">{(engine.activeCall||groupCallActive)?'Go back to your home screen or keep this tab open. Your call will stay open while the device supports background media.':'Your encrypted data and account stay on this device. Active transfers may be interrupted.'}</p>
      {(engine.activeCall||groupCallActive)?<div className="flex flex-col gap-2"><button type="button" onClick={()=>{setExitPrompt(false);window.dispatchEvent(new Event('paksap:call-background'));}} className="min-h-11 rounded-lg bg-[var(--ps-primary)] text-[var(--ps-on-primary)] font-semibold">Keep call running</button><button type="button" onClick={()=>{setExitPrompt(false);if(engine.activeCall)engine.hangupCall();if(groupCallActive)window.dispatchEvent(new Event('paksap:call-end'));setShowGroups(false);resetHome();closeBrowserApp();}} className="min-h-11 rounded-lg border border-[var(--ps-danger)] text-[var(--ps-danger)]">End call and exit</button><button type="button" onClick={()=>setExitPrompt(false)} className="min-h-10 text-[var(--ps-muted)]">Cancel</button></div>:
      <div className="flex gap-2"><button type="button" onClick={()=>setExitPrompt(false)} className="flex-1 min-h-11 rounded-lg bg-[#202C33]">Cancel</button><button type="button" onClick={()=>{setExitPrompt(false);setShowGroups(false);resetHome();closeBrowserApp();}} className="flex-1 min-h-11 rounded-lg bg-[#00A884] text-[#0B141A] font-semibold">Exit app</button></div>}</section></div>}

  </>;

  const openingPhase = engine.signingIn ? 'sign-in' : !engine.authReady ? 'startup' :
    engine.firebaseUser && (!engine.profile || !engine.privateSettings) && !engine.authError ? 'workspace' : null;

  // Unauthenticated state (still supports Direct Room CallOverlay if guest joined)
  if (
    openingPhase ||
    (!engine.firebaseUser && !engine.linkedPcSession) ||
    !engine.profile ||
    !engine.privateSettings ||
    !engine.activeUid
  ) {
    return (
      <>
        <Suspense fallback={<main className="min-h-[100dvh] bg-[var(--ps-canvas)] p-6"><AuthConnectionStatus phase={openingPhase||'startup'} onRetry={()=>window.location.reload()}/></main>}><AuthGate
          onSignInOwned={engine.signInOwned}
          onJoinDirectRoom={(roomCode, name, mediaType) =>
            void engine.startDirectRoom(roomCode, mediaType, name)
          }
          onPcPaired={engine.completePcQrLogin}
          initialRoomCode={initialRoomCode}
          authError={engine.authError}
          recoveryOwnerId={engine.recoveryOwnerId}
          accountUser={isOwnedUser(engine.firebaseUser)?engine.firebaseUser:undefined}
          onRecoverPrimary={engine.recoveryFingerprint&&isOwnedUser(engine.firebaseUser)?engine.recoverPrimaryBrowser:undefined}
          onRecoverySignOut={engine.firebaseUser&&engine.authError?engine.signOut:undefined}
          signingIn={Boolean(openingPhase)}
          openingPhase={openingPhase}
        /></Suspense>
        {engine.activeCall && (
          <Suspense fallback={null}>
            <CallOverlay
          call={engine.activeCall}
          localStream={engine.localStream}
          remoteStream={engine.remoteStream}
          callStats={engine.callStats}
          onAcceptCall={(v) => void engine.acceptIncomingCall(v)}
          onDeclineCall={engine.declineIncomingCall}
          onHangup={engine.hangupCall} reconnectNotice={engine.callReconnectNotice}
          onToggleMic={engine.toggleMic}
          onToggleCamera={engine.toggleCamera}
          onSwitchCamera={engine.switchCamera} cameraFacing={engine.cameraFacing} cameraSwitching={engine.cameraSwitching} cameraNotice={engine.cameraNotice}
          onToggleSpeaker={engine.toggleSpeaker}
          onToggleScreenShare={() => void engine.toggleScreenShare()} screenSharePending={engine.screenSharePending} screenShareFeedback={engine.screenShareNotice}
          onUpgradeToVideo={() => void engine.upgradeToVideo()}
        />
          </Suspense>
        )}
      </>
    );
  }

  // App Screen Lock Screen
  if (
    engine.isAppLocked &&
    engine.privateSettings.appLockEnabled &&
    engine.privateSettings.appLockPinHash
  ) {
    return (
      <><Suspense fallback={<div className="min-h-screen bg-[#0B141A]" />}><AppLockScreen
        uid={engine.activeUid}
        expectedHash={engine.privateSettings.appLockPinHash}
        onUnlock={() => engine.setIsAppLocked(false)}
        onSignOut={() => void engine.signOut()}
      /></Suspense>{engine.activeCall&&<Suspense fallback={null}><CallOverlay call={engine.activeCall} localStream={engine.localStream} remoteStream={engine.remoteStream} callStats={engine.callStats} onAcceptCall={v=>void engine.acceptIncomingCall(v)} onDeclineCall={engine.declineIncomingCall} onHangup={engine.hangupCall} reconnectNotice={engine.callReconnectNotice} onToggleMic={engine.toggleMic} onToggleCamera={engine.toggleCamera} onToggleSpeaker={engine.toggleSpeaker} onToggleScreenShare={()=>void engine.toggleScreenShare()} onUpgradeToVideo={()=>void engine.upgradeToVideo()}/></Suspense>}</>
    );
  }

  const activeContact = engine.selectedContact;
  const isPending=Boolean(activeContact?.inbox);
  const requestCount=engine.contacts.filter(c=>c.inbox==='request').length;
  const spamCount=engine.contacts.filter(c=>c.inbox==='spam').length;
  const isBlockedByMe = activeContact ? engine.blockedUidSet.has(activeContact.contactUid) : false;

  const maskedActive = applyWhatsAppPrivacyMask({
    profile: activeContact
      ? {
          uid: activeContact.contactUid,
          displayName: activeContact.alias,
          paksapCode: activeContact.paksapCode,
          about: activeContact.about || '',
          photoUrl: activeContact.photoUrl || '',
          identityKeyPub: activeContact.identityKeyPub || '',
          ecdhKeyPub: activeContact.ecdhKeyPub || '',
          keyFingerprint: activeContact.verifiedFingerprint,
          privacyLastSeen: activeContact.privacyLastSeen || 'everyone',
          privacyPhoto: activeContact.privacyPhoto || 'everyone',
          privacyAbout: activeContact.privacyAbout || 'everyone',
          privacyCalls: activeContact.privacyCalls || 'everyone',
          readReceipts: activeContact.readReceipts ?? true,
        }
      : null,
    isBlocked: isBlockedByMe,
    viewerIsKnownContact: !isPending,
  });

  const maskedActivePhoto=contactPicture(activeContact,activeContact?.isEchoBot?'/paksap-icon-192.png?v=3':maskedActive.photoUrl,Boolean(engine.privateSettings?.hideContactPictures),isBlockedByMe);
  const setContactPicture=async(uids:string[],mode:ContactPictureMode,file?:File)=>{
    try{const photo=mode==='custom'&&file?await prepareProfilePicture(file,'photoUrl'):'';
      const r=await engine.updateContactPictures(uids,mode,photo);
      const message=r.ok?(mode==='hidden'?'Contact pictures hidden.':mode==='custom'?'Custom contact picture saved.':mode==='original'?'Original profile picture restored.':'Global picture preference restored.'):r.error||'Could not update contact picture.';
      setActionStatus(message);return {ok:r.ok,message};
    }catch(e){const message=e instanceof Error?e.message:'Could not prepare contact picture.';setActionStatus(message);return {ok:false,message};}
  };
  const activePresence = activeContact ? engine.presenceMap[activeContact.contactUid] : undefined;
  const activeStatusLine = isPending ? (activeContact?.inbox==='spam'?'Spam · notifications muted':'Message request') : isBlockedByMe
    ? 'Blocked contact'
    : activeContact?.isEchoBot
    ? 'online · E2EE WebRTC test line'
    : activePresence?.typing
    ? 'typing...'
    : !activePresence ? 'Checking connection…'
    : activePresence.hidden || !maskedActive.canSeeLastSeen ? 'Status unavailable'
    : activePresence.online ? 'Online' : 'Offline';

  const pendingMessageLabel=activeContact?.isEchoBot||activePresence?.online?'Sending…':activePresence&&!activePresence.hidden?'Offline':engine.p2pConnectionMap[activeContact?.contactUid||'']==='failed'?'Offline or unavailable':'Waiting for contact';

  const keyChangedWarning = Boolean(
    engine.privateSettings.securityNotifications &&
      activeContact &&
      !activeContact.isEchoBot &&
      activeContact.verifiedFingerprint &&
      activeContact.liveKeyFingerprint &&
      activeContact.verifiedFingerprint !== activeContact.liveKeyFingerprint
  );

  const currentMessages=activeContact?conversationMessages(engine.messages,engine.activeUid,activeContact.contactUid):[];
  const visibleMessages=currentMessages.filter(m=>!chatSearch.trim()||messageSearchText(m).toLocaleLowerCase().includes(chatSearch.trim().toLocaleLowerCase()));
  const copyMessage=async (text:string)=>{try{await copyChatText(text);setActionStatus('Copied to clipboard.');}catch{setActionStatus('Clipboard unavailable. Select the message text to copy it.');}};
  const filteredContacts = engine.contacts.filter(
    (c) =>
      (navTab==='chats'?(inboxFilter==='normal'?!c.inbox:c.inbox===inboxFilter):!c.inbox) &&
      (navTab!=='chats'||inboxFilter!=='normal'||Boolean(c.isArchived)===archivedOnly) &&
      (navTab!=='chats'||inboxFilter!=='normal'||!unreadOnly||Boolean(engine.unreadByPeer[c.contactUid])||c.manuallyUnread) &&
      (c.alias.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.paksapCode.toLowerCase().includes(searchQuery.toLowerCase()))
  ).sort((a,b)=>Number(Boolean(b.isPinned))-Number(Boolean(a.isPinned)));

  const selectable=filteredContacts.filter(c=>!c.isEchoBot&&!c.inbox);
  const picked=engine.contacts.filter(c=>selectedContacts.includes(c.contactUid)&&!c.isEchoBot);
  const toggleSelected=(uid:string)=>setSelectedContacts(prev=>prev.includes(uid)?prev.filter(x=>x!==uid):[...prev,uid]);
  const sharedContactsText=()=>picked.map(c=>c.alias+' · '+c.paksapCode+'\n'+location.origin+'/#connect='+encodeURIComponent(c.paksapCode)).join('\n\n');
  const bulkDelete=async()=>{
    if(!picked.length||!confirm('Remove '+picked.length+' selected contact(s)? Local chat history stays saved.'))return;
    setBulkBusy(true);let done=0;
    try{for(const c of picked){const result=await engine.deleteContact(c);if(result.ok)done++;}setActionStatus(done+' of '+picked.length+' contacts removed.');setSelectedContacts([]);setSelectingContacts(false);}
    finally{setBulkBusy(false);}
  };
  const bulkArchive=async()=>{
    setBulkBusy(true);let done=0;try{for(const c of picked){const r=await engine.updateChatOrganization(c,{isArchived:!archivedOnly});if(r.ok)done++;}setActionStatus(done+' chats updated.');setSelectedContacts([]);setSelectingContacts(false);}finally{setBulkBusy(false);}
  };
  const bulkShare=async()=>{const result=await shareText({title:'PAKSAP contacts',text:sharedContactsText()});setActionStatus(result==='copied'?'Contact links copied.':result==='unavailable'?'Sharing unavailable.':'Choose an app to share contacts.');};
  const forwardSelected=async(uid:string)=>{
    // Each contact card is a bounded text message with an exact PAKSAP ID.
    setBulkBusy(true);let sent=0;try{for(const c of picked){const r=await engine.sendMessage(c.alias+' · '+c.paksapCode+'\n'+location.origin+'/#connect='+encodeURIComponent(c.paksapCode),'text',uid);if(r.ok)sent++;}setActionStatus(sent+' contact links queued.');setForwardContacts(false);setSelectedContacts([]);setSelectingContacts(false);}finally{setBulkBusy(false);}
  };

  const manageRequest=async(action:'accept'|'spam'|'ignore')=>{
    if(!activeContact)return;
    if(action==='ignore'&&!confirm('Stop receiving new messages from this person? They will not appear in your blocked contacts. You can reconnect manually using their PAKSAP ID.'))return;
    const r=await engine.manageInboxContact(activeContact,action);
    if(!r.ok){setComposerError(r.error||'Could not update this conversation.');return;}
    setShowInfoDrawer(false);
    setInboxFilter(action==='spam'?'spam':'normal');setUnreadOnly(false);setArchivedOnly(false);setNavTab('chats');
    if(action==='ignore')setMobileShowChat(false);
    setActionStatus(action==='accept'?'Message request accepted.':action==='spam'?'Moved to spam.':'Future messages declined.');
  };
  const filteredCalls = engine.callHistory.filter(call=>callFilter==='all'||(callFilter==='missed'?['missed','declined','silenced'].includes(call.outcome):call.direction===callFilter)).filter((call) =>
    call.peerName.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    // Read the synchronous draft, not a render snapshot. A second submit of
    // the same draft sees the already-empty value, even within one React batch.
    const text=draftsRef.current[draftKey]||'';
    if (!text.trim() || isBlockedByMe || isRecordingVoice || engine.isAppLocked) return;
    if(e.nativeEvent instanceof KeyboardEvent && e.nativeEvent.isComposing)return;
    const decision=evaluateMessageSafety(text);
    if(decision!=='allow'){setEmojiOpen(false);setComposerError(safetyNotice(decision));composerInputRef.current?.focus({preventScroll:true});return;}
    if(text.trim().length>2000){setComposerError('Messages cannot exceed 2,000 characters.');return;}
    const session=draftSessionRef.current,peer=engine.activePeerUid,key=draftKey,id=crypto.randomUUID();
    // Clear accepted text immediately. The engine independently serializes
    // encryption/persistence; a later result may never touch this draft.
    flushSync(()=>setComposerText(''));
    setPreparingTexts(prev=>({...prev,[key]:(prev[key]||0)+1}));
    composerInputRef.current?.focus({preventScroll:true});
    setEmojiOpen(false);setComposerError('');
    if(typingTimeoutRef.current)window.clearTimeout(typingTimeoutRef.current);
    engine.sendTyping(false);
    const failed=(error:string)=>{
      if(draftSessionRef.current!==session)return;
      setUnsentTexts(previous=>({...previous,[key]:[...(previous[key]||[]),{id,text,error}]}));
    };
    try {
      const result = await engine.sendMessage(text,'text',peer);
      if(!result.ok)failed(result.error||'Message could not be sent. Edit or retry it below.');
    } catch(error) {
      failed(error instanceof Error?error.message:'Message could not be sent.');
    }finally{if(draftSessionRef.current===session)setPreparingTexts(prev=>({...prev,[key]:Math.max(0,(prev[key]||0)-1)}));}
  };

  const handleFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || isSending || isBlockedByMe) return;
    setIsSending(true);
    setFileProgress(0);
    setComposerError('');
    try {
      const result = await engine.sendFile(file, setFileProgress);
      if (!result.ok) setComposerError(result.error || 'File could not be sent.');
    } catch (error) {
      setComposerError(error instanceof Error ? error.message : 'File could not be sent.');
    } finally {
      setIsSending(false);
      setFileProgress(null);
    }
  };

  const handleFileDownload = async (plaintext: string) => {
    setComposerError('');
    const result = await engine.downloadFile(plaintext);
    if (!result.ok) setComposerError(result.error || 'File could not be downloaded.');
  };

  const startVoiceRecording = async () => {
    if (isRecordingVoice || isSending || isBlockedByMe) return;
    const recordingKey=draftKey;
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('Voice recording is not supported by this browser or device.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if(voiceScopeRef.current!==recordingKey){stream.getTracks().forEach(track=>track.stop());return;}
      setVoiceDraft(null);
      voiceStreamRef.current = stream;
      voiceChunksRef.current = [];
      const mimeCandidates = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];
      const selectedMime = mimeCandidates.find((mime) => MediaRecorder.isTypeSupported(mime));
      const recorder = selectedMime
        ? new MediaRecorder(stream, { mimeType: selectedMime, audioBitsPerSecond: 48000 })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) voiceChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        setComposerError('The microphone recording failed. Please try again.');
        stream.getTracks().forEach((track) => track.stop());
        voiceStreamRef.current = null;
        setIsRecordingVoice(false);
      };
      recorder.onstop = async () => {
        if (voiceTimerRef.current !== null) window.clearTimeout(voiceTimerRef.current);
        voiceTimerRef.current = null;
        stream.getTracks().forEach((track) => track.stop());
        voiceStreamRef.current = null;
        setIsRecordingVoice(false);
        const blob = new Blob(voiceChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        voiceChunksRef.current = [];
        if (!blob.size) {
          setComposerError('No audio was recorded.');
          return;
        }
        if (blob.size > 250000) {
          setComposerError('Voice note is too large. Please record a shorter note (maximum 20 seconds).');
          return;
        }
        try {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const value = String(reader.result || '');
              const comma = value.indexOf(',');
              if (comma < 0) reject(new Error('Could not encode the voice note.'));
              else resolve(value.slice(comma + 1));
            };
            reader.onerror = () => reject(new Error('Could not read the recorded audio.'));
            reader.readAsDataURL(blob);
          });
          const voicePayload = `PAKSAP_VOICE_V1:${JSON.stringify({
            mimeType: blob.type || 'audio/webm',
            data: base64,
          })}`;
          if(voiceScopeRef.current===recordingKey)setVoiceDraft({key:recordingKey,payload:voicePayload});
        } catch (error) {
          setComposerError(error instanceof Error ? error.message : 'Voice note could not be sent.');
        }
      };
      recorder.start(250);
      setComposerError('');
      setIsRecordingVoice(true);
      voiceTimerRef.current = window.setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, 20000);
    } catch (error) {
      setComposerError(error instanceof Error ? error.message : 'Microphone permission was denied.');
      voiceStreamRef.current?.getTracks().forEach((track) => track.stop());
      voiceStreamRef.current = null;
      setIsRecordingVoice(false);
    }
  };

  const stopVoiceRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state === 'recording') recorder.stop();
  };

  const sendVoiceDraft=async()=>{
    if(!voiceDraft||voiceDraft.key!==voiceScopeRef.current||isSending||isBlockedByMe)return;
    setIsSending(true);setComposerError('');
    try{
      const result=await engine.sendMessage(voiceDraft.payload,'voice_note');
      if(result.ok)setVoiceDraft(null);
      else setComposerError(result.error||'Voice note could not be sent.');
    }finally{setIsSending(false);}
  };
  const cancelRecording=()=>{
    const recorder=mediaRecorderRef.current;
    if(recorder?.state==='recording'){recorder.onstop=null;recorder.stop();}
    if(voiceTimerRef.current!==null)window.clearTimeout(voiceTimerRef.current);
    voiceStreamRef.current?.getTracks().forEach(track=>track.stop());
    voiceChunksRef.current=[];setIsRecordingVoice(false);setVoiceDraft(null);
  };

  const handleComposerChange = (val: string) => {
    setComposerError('');
    setComposerText(val);
    engine.sendTyping(val.trim().length > 0);
    if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = window.setTimeout(() => {
      engine.sendTyping(false);
    }, 1800);
  };

  const insertEmoji=(emoji:string)=>{
    const input=composerInputRef.current;
    if(!input)return;
    const start=input.selectionStart??composerText.length,end=input.selectionEnd??start;
    const next=composerText.slice(0,start)+emoji+composerText.slice(end);
    if(next.length>2000)return;
    handleComposerChange(next);
    input.focus({preventScroll:true});
    requestAnimationFrame(()=>{if(composerInputRef.current===input)input.setSelectionRange(start+emoji.length,start+emoji.length);});
  };

  const handleCopyMyCode = async () => {
    try {
      await copyChatText(engine.profile!.paksapCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      setActionStatus('Clipboard unavailable. Select your PAKSAP ID to copy it.');
    }
  };

  const handleShareMyCode=async()=>{
    const text='Connect with me on PAKSAP. My ID: '+engine.profile!.paksapCode+'\n'+window.location.origin+'/#connect='+encodeURIComponent(engine.profile!.paksapCode);
    const result=await shareText({title:'Connect on PAKSAP',text});
    if(result==='copied')setActionStatus('Invitation copied. Paste it into any app.');
    else if(result==='opened')setActionStatus('Choose an app to share your invitation.');
    else if(result==='unavailable'){setActionStatus('Sharing unavailable. Copy your ID to send it manually.');}
  };

  const liveSharingActive=social.enabled||Object.keys(social.shares).length>0;
  const navItems: { id: NavTab; label: string; icon: React.ReactNode }[] = [
    { id: 'chats', label: 'Chats', icon: <MessageSquare className="w-5 h-5" /> },
    { id: 'updates', label: 'Updates', icon: <CircleDashed className="w-5 h-5" /> },
    { id: 'calls', label: 'Calls', icon: <PhoneCall className="w-5 h-5" /> },
    { id: 'contacts', label: 'Contacts', icon: <Users className="w-5 h-5" /> },
    { id: 'blocked', label: 'Blocked', icon: <Ban className="w-5 h-5" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-5 h-5" /> },
  ];

  return (
    <div className="paksap-workspace w-full bg-[#0B141A] text-[#E9EDEF] flex flex-col min-[960px]:flex-row overflow-hidden">
      {actionStatus&&<div role="status" className="fixed bottom-[max(100px,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-[80] w-max max-w-[90vw] rounded-xl bg-[#17383d] text-[#f1fffd] border border-[#396169] px-4 py-3 text-sm shadow-lg">{actionStatus}</div>}
      {engine.lastAlert&&!engine.isAppLocked&&<div role="status" className="fixed z-[60] top-[max(12px,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 w-[min(92%,24rem)] bg-[#202C33] border border-[#34505b] rounded-xl shadow-xl flex items-center gap-2 p-3"><Bell className="w-5 h-5 shrink-0 text-[#00A884]"/><button className="flex-1 min-w-0 text-left text-sm" onClick={()=>{engine.setActivePeerUid(engine.lastAlert!.peerUid);setNavTab('chats');setMobileShowChat(true);engine.dismissAlert();}}>New encrypted message</button><button className="text-xs text-[#AEBAC1] shrink-0" onClick={engine.dismissAlert}>Dismiss</button></div>}
      {engine.authError&&<div role="alert" className="fixed z-[70] top-4 left-1/2 -translate-x-1/2 w-[min(90vw,32rem)] rounded-lg bg-[#44232A] border border-[#EA4335] px-4 py-3 text-sm shadow-xl flex gap-3 items-center"><span className="flex-1">{engine.authError}</span><button aria-label="Dismiss alert" onClick={engine.dismissAuthError} className="min-w-9 min-h-9 grid place-items-center shrink-0"><X size={19}/></button></div>}
      {exitControls}
      {Object.entries(social.requests).filter(([,r])=>r.direction==='incoming').slice(0,1).map(([peer])=><button key={peer} type="button" className="ps-location-alert" onClick={()=>{setNavTab('chats');engine.setActivePeerUid(peer);setMobileShowChat(true);setShowLocation(true);}}><MapPin size={20}/><span className="flex-1 text-left">Location request from {engine.contacts.find(c=>c.contactUid===peer)?.alias||'a contact'}. View request.</span></button>)}


      {/* Desktop Left Navigation Rail */}
      <aside className="hidden min-[960px]:flex w-[68px] shrink-0 bg-[#202C33] border-r border-[#2A3942] flex-col items-center justify-between py-4">
        <div className="flex flex-col items-center gap-4 w-full">
          <img src="/paksap-icon-192.png" alt="PAKSAP" className="w-12 h-12 object-contain paksap-brand-mark"/>

          <nav className="flex flex-col items-center gap-2 w-full px-2">
            {navItems.map((item) => {
              const active = navTab === item.id || (navTab==='reels'&&item.id==='settings');
              return (
                <button
                  key={item.id}
                  data-nav={item.id} aria-current={active?'page':undefined}
                  onClick={() => {
                    setNavTab(item.id);
                    setMobileShowChat(false);
                  }}
                  title={item.id==='settings'&&liveSharingActive?'Settings · live location sharing active':item.label}
                  aria-label={item.label}
                  className={`w-11 h-11 rounded-xl flex items-center justify-center transition-colors relative ${
                    active
                      ? 'bg-[#2A3942] text-[#00A884]'
                      : 'text-[#8696A0] hover:text-[#E9EDEF] hover:bg-[#2A3942]/60'
                  }`}
                >
                  <span className="paksap-nav-glyph" aria-hidden="true">{item.icon}{item.id==='settings'&&liveSharingActive&&<span className="ps-live-nav-dot" title="Live location sharing active"/>}</span>
                  {item.id==='chats'&&requestCount>0&&<span className="paksap-request-dot" title={requestCount+' pending requests'} aria-label={requestCount+' pending requests'}/>}{item.id === 'chats' && unreadTotal > 0 && <span className="absolute top-0 right-0 text-[10px] bg-[#00A884] text-[#0B141A] rounded-full min-w-4 px-1">{Math.min(unreadTotal,99)}</span>}
                  {item.id === 'blocked' && engine.blockedList.length > 0 && (
                    <span className="absolute top-1.5 right-1.5 text-[10px] font-mono text-[#EA4335]">
                      {engine.blockedList.length}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex flex-col items-center gap-3">
          {engine.privateSettings.appLockEnabled && (
            <button
              onClick={() => engine.setIsAppLocked(true)}
              title="Lock Paksap"
              aria-label="Lock Paksap"
              className="w-10 h-10 rounded-xl flex items-center justify-center text-[#8696A0] hover:text-[#E9EDEF] hover:bg-[#2A3942]"
            >
              <Lock className="w-4 h-4" />
            </button>
          )}
          <button
            onClick={() => setNavTab('settings')}
            title={engine.profile.displayName}
            className="w-9 h-9 rounded-full bg-[#111B21] border border-[#2A3942] overflow-hidden flex items-center justify-center text-xs font-semibold text-[#E9EDEF]"
          >
            {engine.profile.photoUrl ? (
              <img
                src={engine.profile.photoUrl}
                alt={engine.profile.displayName}
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              <MonogramAvatar name={engine.profile.displayName}/>
            )}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      {navTab === 'reels' ? <ReelPanel reels={reels} onBack={()=>setNavTab('settings')} allowSponsors={promotions.settings?.view.scope==='worldwide'}/> : navTab === 'updates' ? <UpdatesView social={social} contacts={engine.contacts} name={engine.profile.displayName} photo={engine.profile.photoUrl} offlineNotice={offlineNotice} promotionSection={<><a href="https://chatgpt.com/" target="_blank" rel="noreferrer" className="ps-social-secondary">Open ChatGPT (your own account)</a><PublicReelsLink allowed={youtubeReelsAllowed(reels.ready,reels.online,reels.privacy.view)}/><PromotionDirectory promotions={promotions} blocked={engine.blockedUidSet} onProfile={openMyProfile} onContact={async listing=>{
        if(engine.blockedUidSet.has(listing.uid))return {ok:false,error:'Unblock this contact before opening the chat.'};
        const existing=engine.contacts.find(c=>c.contactUid===listing.uid);
        const result=existing?(engine.setActivePeerUid(existing.contactUid),{ok:true}):await engine.addContactByCode(listing.code);
        if(result.ok){setNavTab('chats');setMobileShowChat(true);}return result;
      }}/></>}/> : navTab === 'settings' ? (
        <Suspense fallback={<div className="flex-1 flex items-center justify-center text-[#AEBAC1]">Loading settings...</div>}>
          <SettingsView
          businessSettings={<BusinessProfileSettings promotions={promotions}/>}
          locationSettings={<>{offlineNotice}<StatusPrivacySettings social={social}/><button type="button" className="ps-social-secondary" onClick={()=>setNavTab('reels')}>Manage saved reels</button><PromotionPrivacySettings promotions={promotions}/><LocationSettings social={social} contactCount={engine.contacts.filter(c=>social.canShare(c.contactUid)).length}/></>}
          profileFocus={profileFocus}
          appearance={appearance} onAppearanceChange={setAppearance} wallpaperImage={wallpaper.image} wallpaperLoading={wallpaper.loading} onWallpaperChange={wallpaper.change}
          profile={engine.profile}
          privateSettings={engine.privateSettings}
          blockedList={engine.blockedList}
          linkedDevices={engine.linkedDevices}
          isLinkedPcSession={engine.isLinkedPcSession}
          pcSessionExpiresAt={engine.linkedPcSession?.sessionExpiresAt}
          onOpenLinkScanner={() => setShowLinkScanner(true)}
          onRevokeDevice={engine.revokeLinkedDevice}
          onPcLogout={engine.logoutLinkedPc}
          onUpdateProfile={engine.updateProfileInfo}
          onUpdateProfileMedia={engine.updateProfileMedia} profileMediaShared={Boolean(engine.profileMediaShared)}
          onUpdatePrivacy={engine.updatePrivacy}
          onUpdatePrivateSettings={engine.updatePrivateSettings}
          onUnblockUser={engine.unblockUser}
          firstPartyAccount={engine.firstPartyAccount}
          accountUser={isOwnedUser(engine.firebaseUser)?engine.firebaseUser:undefined}
          onRotateIdentityKeys={engine.rotateMyIdentityKeys}
          onLockNow={() => engine.setIsAppLocked(true)}
          onSignOut={engine.signOut}
          />
        </Suspense>
      ) : (
        <div className="paksap-chat-workspace flex-1 flex min-w-0 min-h-0 overflow-hidden" data-contact-open={Boolean(activeContact&&showInfoDrawer)}>
          {/* Middle Sidebar List */}
          <section
            className={`${
              mobileShowChat ? 'hidden min-[960px]:flex' : 'flex'
            } paksap-sidebar w-full min-[960px]:w-[min(32vw,340px)] shrink-0 bg-[#111B21] border-r border-[#2A3942] flex-col min-h-0`}
          >
            <header className="paksap-workspace-header">
              <h1 className="paksap-workspace-title" title={navTab==='chats'?'Paksap':navTab==='calls'?'Encrypted Calls':navTab==='contacts'?'Contacts':'Blocked Peers'}>
                {navTab==='chats'?<><img src="/paksap-icon-192.png?v=3" alt="" className="paksap-workspace-logo"/><span>Paksap</span></>:
                  <span>{navTab==='calls'?'Encrypted Calls':navTab==='contacts'?'Contacts':'Blocked Peers'}</span>}
              </h1>

              <div className="paksap-header-actions">
              <a href="/downloads.html" aria-label="Download PAKSAP apps" title="Download Paksap apps" className="paksap-header-download"><Download size={18}/><span>Download</span></a>
              <button type="button" aria-label="Workspace menu" aria-expanded={showWorkspaceMenu} onClick={()=>setShowWorkspaceMenu(v=>!v)} className="paksap-header-menu"><Menu size={22}/></button>
              {showWorkspaceMenu&&<div role="menu" className="absolute z-50 top-full right-0 mt-2 w-60 max-h-[65dvh] overflow-auto p-1 bg-[#202C33] border border-[#34505b] rounded-xl shadow-2xl">
                <div className="px-3 py-2 border-b border-[#34505b] text-xs text-[#AEBAC1]"><p className="font-semibold">My Paksap ID{engine.isLinkedPcSession?' · Linked device':''}</p><p className="font-mono text-[#00A884] break-all mt-1">{engine.profile.paksapCode}</p></div>
                <button role="menuitem" type="button" onClick={()=>{setShowWorkspaceMenu(false);void handleCopyMyCode();}} className="w-full flex gap-2 text-left items-center p-3 rounded-lg hover:bg-[#2A3942]"><Copy size={17}/> Copy my ID</button>
                <button role="menuitem" type="button" onClick={()=>{setShowWorkspaceMenu(false);void handleShareMyCode();}} className="w-full flex gap-2 text-left items-center p-3 rounded-lg hover:bg-[#2A3942]"><Share2 size={17}/> Share my ID</button>
                {!engine.isLinkedPcSession&&<><button role="menuitem" type="button" onClick={()=>{setShowWorkspaceMenu(false);setQuickBackup('backup');}} className="w-full flex gap-2 text-left items-center p-3 rounded-lg hover:bg-[#2A3942]"><CloudUpload size={17}/> Back up</button><button role="menuitem" type="button" onClick={()=>{setShowWorkspaceMenu(false);setQuickBackup('restore');}} className="w-full flex gap-2 text-left items-center p-3 rounded-lg hover:bg-[#2A3942]"><CloudDownload size={17}/> Restore</button><button role="menuitem" type="button" onClick={()=>{setShowWorkspaceMenu(false);setShowLinkScanner(true);}} className="w-full flex gap-2 text-left items-center p-3 rounded-lg hover:bg-[#2A3942]"><Link2 size={17}/> Link device</button></>}
                {(navTab==='contacts'||navTab==='chats')&&<button role="menuitem" type="button" onClick={()=>{setShowWorkspaceMenu(false);setSelectingContacts(true);}} className="w-full flex gap-2 text-left items-center p-3 rounded-lg hover:bg-[#2A3942]"><Check size={17}/> Select contacts</button>}
                <button role="menuitem" type="button" aria-label="Exit PAKSAP" onClick={()=>{setShowWorkspaceMenu(false);openExit();}} className="w-full flex gap-2 text-left items-center p-3 rounded-lg hover:bg-[#2A3942]"><LogOut size={17}/> Exit Paksap</button>
                <button role="menuitem" type="button" onClick={()=>setShowWorkspaceMenu(false)} className="w-full flex gap-2 text-left items-center p-3 rounded-lg hover:bg-[#2A3942]"><X size={17}/> Close</button>
              </div>}
              <button
                onClick={() => setShowAddModal(true)}
                aria-label="Connect" title="Connect"
                className="paksap-header-connect"
              >
                <UserPlus size={21}/>
              </button>
              <button type="button" onClick={openMyProfile} aria-label="Open My Profile" title="My Profile" className="paksap-header-profile bg-[#183C37] text-[#9AF0CF] grid place-items-center overflow-hidden font-semibold focus-visible:ring-2 focus-visible:ring-[#42dbc0]">
                {engine.profile.photoUrl?<img src={engine.profile.photoUrl} alt="" className="w-full h-full object-cover" referrerPolicy="no-referrer"/>:<MonogramAvatar name={engine.profile.displayName}/>}
              </button></div>
            </header>
            {offlineNotice}

            {navTab==='calls'&&<div className="px-3 pt-3"><button disabled={Boolean(engine.activeCall)} onClick={()=>setShowGroups(true)} className="w-full min-h-11 flex items-center justify-center gap-2 bg-[#183C37] border border-[#327B69] rounded-lg text-sm font-semibold text-[#9AF0CF] disabled:opacity-40"><Users size={18}/> Group calls</button></div>}
            {/* Search Bar */}
            <div className="p-3 border-b border-[#2A3942]">
              <div className="flex items-center gap-2.5 px-3 py-2 bg-[#202C33] rounded-lg">
                <Search className="w-4 h-4 text-[#8696A0] shrink-0" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  aria-label="Search chats and contacts"
                  placeholder="Search name or Paksap code"
                  className="w-full min-w-0 bg-transparent text-base sm:text-sm text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none"
                />
              </div>
            </div>

            {navTab==='chats'&&<div className="p-3 border-b border-[#2A3942] space-y-2">
              <div className="flex gap-2 flex-wrap" aria-label="Chat filters"><button type="button" aria-pressed={inboxFilter==='normal'&&!unreadOnly&&!archivedOnly} onClick={()=>{setInboxFilter('normal');setUnreadOnly(false);setArchivedOnly(false);}} className={'min-h-9 rounded-full px-4 text-xs font-medium '+(inboxFilter==='normal'&&!unreadOnly&&!archivedOnly?'bg-[#42dbc0] text-[#0B141A]':'bg-[#202C33]')}>All</button><button type="button" aria-pressed={inboxFilter==='normal'&&unreadOnly&&!archivedOnly} onClick={()=>{setInboxFilter('normal');setUnreadOnly(true);setArchivedOnly(false);}} className={'min-h-9 rounded-full px-4 text-xs font-medium '+(inboxFilter==='normal'&&unreadOnly&&!archivedOnly?'bg-[#42dbc0] text-[#0B141A]':'bg-[#202C33]')}>Unread{unreadTotal>0?' ('+Math.min(unreadTotal,99)+')':''}</button><button type="button" aria-pressed={inboxFilter==='normal'&&archivedOnly} onClick={()=>{setInboxFilter('normal');setArchivedOnly(true);setUnreadOnly(false);}} className={'min-h-9 rounded-full px-3 text-xs font-medium '+(inboxFilter==='normal'&&archivedOnly?'bg-[#42dbc0] text-[#0B141A]':'bg-[#202C33]')}>Archive</button><button type="button" disabled={Boolean(engine.activeCall)} onClick={()=>setShowGroups(true)} className="min-h-9 rounded-full px-3 text-xs font-medium bg-[#202C33] disabled:opacity-40">Group calls</button><button type="button" aria-pressed={inboxFilter==='request'} onClick={()=>{setInboxFilter('request');setMobileShowChat(false);}} className={'min-h-9 rounded-full px-3 text-xs font-medium '+(inboxFilter==='request'?'bg-[#42dbc0] text-[#0B141A]':'bg-[#202C33]')+(requestCount>0&&inboxFilter!=='request'?' paksap-request-pulse':'')}>Requests{requestCount?' ('+requestCount+')':''}</button><button type="button" aria-pressed={inboxFilter==='spam'} onClick={()=>{setInboxFilter('spam');setMobileShowChat(false);}} className={'min-h-9 rounded-full px-3 text-xs font-medium '+(inboxFilter==='spam'?'bg-[#42dbc0] text-[#0B141A]':'bg-[#202C33]')}>Spam{spamCount?' ('+spamCount+')':''}</button></div>
            </div>}
            {(navTab==='chats'||navTab==='contacts')&&<div className="px-3 py-2 flex flex-wrap items-center gap-2 border-b border-[#2A3942]">
              {!selectingContacts?<button type="button" disabled={inboxFilter!=='normal'} onClick={()=>setSelectingContacts(true)} className="px-3 py-2 rounded-lg bg-[#202C33] text-xs font-medium">Select contacts</button>:<>
                <span className="text-xs font-semibold">{picked.length} selected</span>
                <button type="button" onClick={()=>setSelectedContacts(selectable.every(c=>selectedContacts.includes(c.contactUid))?[]:selectable.map(c=>c.contactUid))} className="px-2 py-2 rounded-lg bg-[#202C33] text-xs">{selectable.length&&selectable.every(c=>selectedContacts.includes(c.contactUid))?'Deselect all':'Select all'}</button>
                <button aria-label="Cancel contact selection" type="button" onClick={()=>{setSelectingContacts(false);setSelectedContacts([]);}} className="p-2"><X size={18}/></button>
                {picked.length>0&&<><button type="button" disabled={!engine.firebaseUser} onClick={()=>void setContactPicture(picked.map(c=>c.contactUid),'hidden')} className="min-h-10 px-2 text-xs rounded-lg border border-[#34505b]">Hide pictures</button><button type="button" disabled={!engine.firebaseUser} onClick={()=>void setContactPicture(picked.map(c=>c.contactUid),'original')} className="min-h-10 px-2 text-xs rounded-lg border border-[#34505b]">Restore pictures</button><button disabled={bulkBusy||!engine.firebaseUser} type="button" onClick={()=>void bulkDelete()} className="p-2 rounded-lg text-red-200" aria-label="Delete selected contacts"><Trash2 size={18}/></button><button type="button" onClick={()=>void bulkShare()} className="p-2 rounded-lg" aria-label="Share selected contacts"><Share2 size={18}/></button><button type="button" onClick={()=>setForwardContacts(true)} className="p-2 rounded-lg" aria-label="Forward selected contacts"><Send size={18}/></button>{navTab==='chats'&&<button type="button" disabled={bulkBusy||!engine.firebaseUser} onClick={()=>void bulkArchive()} className="p-2 rounded-lg" aria-label="Archive selected chats"><Archive size={18}/></button>}</>}
              </>}
            </div>}
            {/* List Body */}
            <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[#2A3942]/60">
              {navTab==='chats'&&!filteredContacts.length&&<p className="p-5 text-sm text-[#AEBAC1]">{inboxFilter==='spam'?'No spam conversations.':inboxFilter==='request'?'No pending message requests.':archivedOnly?'No archived chats.':unreadOnly?'No unread chats.':searchQuery?'No matching contacts.':'Use Connect to start a new conversation.'}</p>}
              {navTab === 'chats' &&
                filteredContacts.map((c) => {
                  const isSelected = activeContact?.contactUid === c.contactUid;
                  const blocked = engine.blockedUidSet.has(c.contactUid);
                  const masked = applyWhatsAppPrivacyMask({
                    profile: {
                      uid: c.contactUid,
                      displayName: c.alias,
                      paksapCode: c.paksapCode,
                      about: c.about || '',
                      photoUrl: c.photoUrl || '',
                      identityKeyPub: c.identityKeyPub || '',
                      ecdhKeyPub: c.ecdhKeyPub || '',
                      keyFingerprint: c.verifiedFingerprint,
                      privacyLastSeen: c.privacyLastSeen || 'everyone',
                      privacyPhoto: c.privacyPhoto || 'everyone',
                      privacyAbout: c.privacyAbout || 'everyone',
                      privacyCalls: c.privacyCalls || 'everyone',
                      readReceipts: c.readReceipts ?? true,
                    },
                    isBlocked: blocked,
                    viewerIsKnownContact: !c.inbox,
                  });

                  const visiblePhoto=contactPicture(c,c.isEchoBot?'/paksap-icon-192.png?v=3':masked.photoUrl,Boolean(engine.privateSettings?.hideContactPictures),blocked);
                  return (
                    <button
                      key={c.contactUid}
                      aria-pressed={selectingContacts?selectedContacts.includes(c.contactUid):undefined}
                      onClick={() => {
                        if(selectingContacts){if(!c.isEchoBot)toggleSelected(c.contactUid);return;}
                        engine.setActivePeerUid(c.contactUid);
                        if(c.manuallyUnread)void engine.updateChatOrganization(c,{manuallyUnread:false});
                        setMobileShowChat(true);
                      }}
                      className={`w-full px-4 py-3.5 flex items-center gap-3.5 text-left transition-colors ${
                        isSelected ? 'bg-[#2A3942]/70' : 'hover:bg-[#182229]'
                      }`}
                    >
                      {selectingContacts&&!c.isEchoBot&&<span className={"w-5 h-5 shrink-0 border rounded grid place-items-center "+(selectedContacts.includes(c.contactUid)?'bg-[#00A884] text-[#0B141A]':'border-[#8696A0]')}>{selectedContacts.includes(c.contactUid)&&<Check size={14}/>}</span>}
                      <div className="w-11 h-11 rounded-full bg-[#202C33] border border-[#2A3942] overflow-hidden flex items-center justify-center text-sm font-semibold text-[#E9EDEF] shrink-0">
                        {visiblePhoto ? (
                          <img
                            src={visiblePhoto}
                            alt={c.alias}
                            className="w-full h-full object-cover"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <MonogramAvatar name={c.alias}/>
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium text-[#E9EDEF] truncate">
                            {c.isPinned&&<Pin size={12} className="inline mr-1 text-[#00A884]"/>}{c.alias}
                          </span>
                          <span className="text-[11px] font-mono text-[#8696A0] shrink-0">
                            {c.paksapCode}
                          </span>
                          {(!!engine.unreadByPeer[c.contactUid]||c.manuallyUnread)&&<span className="bg-[#00A884] rounded-full px-2 text-xs text-[#0B141A] font-semibold shrink-0">{Math.min(Math.max(engine.unreadByPeer[c.contactUid]||0,c.manuallyUnread?1:0),99)}</span>}
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-[#8696A0] mt-0.5 truncate">
                          {blocked ? (
                            <span className="text-[#EA4335]">Blocked</span>
                          ) : (
                            <>
                              <Lock className="w-3 h-3 text-[#00A884] shrink-0" />
                              <span className="truncate">
                                {c.isEchoBot
                                  ? 'Real WebRTC & AES-256-GCM test line'
                                  : engine.presenceMap[c.contactUid] && !engine.presenceMap[c.contactUid]?.hidden ? (engine.presenceMap[c.contactUid].online?'Online':'Offline') : masked.about || 'End-to-end encrypted'}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}

              {navTab === 'calls' && (
                <>
                  <div className="px-3 pt-3 pb-2 border-b border-[#2A3942] space-y-2">
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter call history">{(['all','missed','incoming','outgoing'] as const).map(filter=><button key={filter} type="button" aria-pressed={callFilter===filter} onClick={()=>setCallFilter(filter)} className={`rounded-full px-3 py-2 text-xs capitalize border ${callFilter===filter?'bg-[#183C37] border-[#327B69] text-[#9AF0CF]':'bg-[#202C33] border-[#2A3942] text-[#AEBAC1]'}`}>{filter}</button>)}</div>
                    {!engine.isLinkedPcSession&&engine.callHistory.length>0&&<button type="button" disabled={callDeleteBusy} onClick={async()=>{
                      if(!window.confirm('Clear all call history on this device? Chats and contacts will not be deleted.'))return;
                      setCallDeleteBusy(true);try{const result=await engine.removeCallHistory();setCallHistoryNotice(result.ok?'Call history cleared.':result.error||'Unable to clear history.');}finally{setCallDeleteBusy(false);}
                    }} className="w-full py-2.5 inline-flex items-center justify-center gap-2 rounded-lg border border-red-400/30 text-[#EA4335] text-xs font-medium"><Trash2 size={16}/> Clear call history</button>}
                    {callHistoryNotice&&<p role="status" className="text-xs text-[#AEBAC1]">{callHistoryNotice}</p>}
                  </div>

                  {filteredCalls.length === 0 ? (
                    <div className="p-6 text-center space-y-3">
                      <p className="text-xs text-[#8696A0]">
                        {engine.callHistory.length?'No calls match this filter.':'No call history on this device yet.'}
                      </p>
                      <button
                        onClick={() => void engine.startCall('video')}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C]"
                      >
                        <Video className="w-3.5 h-3.5" />
                        Test Video Call
                      </button>
                    </div>
                  ) : (
                    filteredCalls.map((call) => {
                      const blocked = engine.blockedUidSet.has(call.peerUid)||!engine.contacts.some(c=>c.contactUid===call.peerUid)&&call.peerUid!=='echo_vault_bot';
                      return (
                        <div
                          key={call.id}
                          className="px-3 sm:px-4 py-3.5 flex items-center justify-between gap-1.5 hover:bg-[#182229]"
                        >
                          <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
                            <div className="w-9 h-9 rounded-full bg-[#202C33] flex items-center justify-center shrink-0">
                              {call.outcome === 'missed' ||
                              call.outcome === 'declined' ||
                              call.outcome === 'silenced' ? (
                                <PhoneMissed className="w-4 h-4 text-[#EA4335]" />
                              ) : call.direction === 'incoming' ? (
                                <PhoneIncoming className="w-4 h-4 text-[#00A884]" />
                              ) : (
                                <PhoneOutgoing className="w-4 h-4 text-[#00A884]" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-[#E9EDEF] truncate">
                                {call.peerName}
                              </p>
                              <div className="flex items-center gap-1.5 text-xs text-[#8696A0] tabular-nums">
                                <span>{call.outcome}</span>
                                <span aria-hidden="true">·</span>
                                <span>{call.durationSeconds}s</span>
                                <time className="truncate" title={new Date(call.createdAtMs).toLocaleString()}>{new Date(call.createdAtMs).toLocaleDateString(undefined,{month:'short',day:'numeric'})}</time>
                                {call.sasCode && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono">{call.sasCode}</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              disabled={blocked}
                              onClick={() => {
                                engine.setActivePeerUid(call.peerUid);
                                void engine.startCall('audio',call.peerUid);
                              }}
                              data-paksap-action="call" aria-label={`Voice call ${call.peerName}`}
                              className="p-2 text-[#00A884] hover:bg-[#202C33] rounded-lg disabled:opacity-30"
                            >
                              <PhoneCall className="w-4 h-4" />
                            </button>
                            <button
                              disabled={blocked}
                              onClick={() => {
                                engine.setActivePeerUid(call.peerUid);
                                void engine.startCall('video',call.peerUid);
                              }}
                              data-paksap-action="call" aria-label={`Video call ${call.peerName}`}
                              className="p-2 text-[#00A884] hover:bg-[#202C33] rounded-lg disabled:opacity-30"
                            >
                              <Video className="w-4 h-4" />
                            </button>
                            {!engine.isLinkedPcSession&&<button type="button" disabled={callDeleteBusy} aria-label={`Delete call with ${call.peerName}`} title="Delete call record" onClick={async()=>{
                              setCallDeleteBusy(true);try{const result=await engine.removeCallHistory(call.id);setCallHistoryNotice(result.ok?'Call record deleted.':result.error||'Unable to delete call.');}finally{setCallDeleteBusy(false);}
                            }} className="p-2 text-[#8696A0] hover:text-[#EA4335] rounded-lg"><Trash2 size={16}/></button>}
                          </div>
                        </div>
                      );
                    })
                  )}
                </>
              )}

              {navTab === 'contacts' && (
                <div className="p-4 space-y-4">
                  <div className="bg-[#0B141A] border border-[#2A3942] rounded-xl p-4 space-y-2.5">
                    <p className="text-xs text-[#8696A0]">Share your Paksap Code</p>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-[#00A884]">
                        {engine.profile.paksapCode}
                      </span>
                      <button
                        onClick={() => void handleCopyMyCode()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#202C33] rounded-md text-xs text-[#E9EDEF] hover:bg-[#2A3942]"
                      >
                        {copiedCode ? (
                          <Check className="w-3.5 h-3.5 text-[#00A884]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedCode ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <button type="button" onClick={()=>void handleShareMyCode()} className="w-full min-h-11 flex items-center justify-center gap-2 rounded-lg bg-[#202C33] text-sm"><Share2 size={16}/> Share my ID</button>
                  </div>

                  <button
                    onClick={() => setShowAddModal(true)}
                    className="w-full py-2.5 px-3 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs font-semibold text-[#E9EDEF] hover:bg-[#2A3942] flex items-center justify-center gap-2"
                  >
                    <Link2 className="w-4 h-4 text-[#00A884]" />
                    Create Encrypted Call Room Link
                  </button>

                  <div className="divide-y divide-[#2A3942]">
                    {filteredContacts.map((c) => (
                      <button
                        key={c.contactUid}
                        aria-pressed={selectingContacts?selectedContacts.includes(c.contactUid):undefined}
                        onClick={() => {
                          if(selectingContacts){if(!c.isEchoBot)toggleSelected(c.contactUid);return;}
                          engine.setActivePeerUid(c.contactUid);
                          setNavTab('chats');
                          setMobileShowChat(true);
                        }}
                        className="w-full py-3 flex items-center justify-between text-left hover:bg-[#182229] px-2 rounded-lg"
                      >
                        {selectingContacts&&!c.isEchoBot&&<span className={"w-5 h-5 shrink-0 mr-2 border rounded grid place-items-center "+(selectedContacts.includes(c.contactUid)?'bg-[#00A884] text-[#0B141A]':'border-[#8696A0]')}>{selectedContacts.includes(c.contactUid)&&<Check size={14}/>}</span>}
                        <span className="w-10 h-10 mr-3 shrink-0 rounded-full overflow-hidden flex items-center justify-center">{(()=>{const photo=contactPicture(c,c.isEchoBot?'/paksap-icon-192.png?v=3':applyWhatsAppPrivacyMask({profile:{uid:c.contactUid,displayName:c.alias,paksapCode:c.paksapCode,about:c.about||'',photoUrl:c.photoUrl||'',identityKeyPub:c.identityKeyPub||'',ecdhKeyPub:c.ecdhKeyPub||'',keyFingerprint:c.verifiedFingerprint,privacyLastSeen:c.privacyLastSeen||'everyone',privacyPhoto:c.privacyPhoto||'everyone',privacyAbout:c.privacyAbout||'everyone',privacyCalls:c.privacyCalls||'everyone',readReceipts:c.readReceipts??true},isBlocked:engine.blockedUidSet.has(c.contactUid),viewerIsKnownContact:!c.inbox}).photoUrl,Boolean(engine.privateSettings?.hideContactPictures),engine.blockedUidSet.has(c.contactUid));return photo?<img src={photo} alt="" className="w-full h-full object-cover" referrerPolicy="no-referrer"/>:<MonogramAvatar name={c.alias}/>;})()}</span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-[#E9EDEF]">{c.alias}</p>
                          <p className="text-xs font-mono text-[#8696A0]">{c.paksapCode}</p>
                        </div>
                        {c.isVerified && <ShieldCheck className="w-4 h-4 text-[#00A884]" />}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {navTab === 'blocked' && (
                <div className="p-4 space-y-3">
                  {engine.blockedList.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#8696A0] border border-dashed border-[#2A3942] rounded-lg">
                      No blocked contacts.
                    </div>
                  ) : (
                    engine.blockedList.map((b) => (
                      <div
                        key={b.blockedUid}
                        className="p-3 bg-[#0B141A] border border-[#2A3942] rounded-lg flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#E9EDEF] truncate">
                            {b.displayName}
                          </p>
                          <p className="text-xs text-[#8696A0] truncate">
                            {b.reported ? 'Reported & Blocked' : 'Blocked'}
                            {b.reason ? ` · ${b.reason}` : ''}
                          </p>
                        </div>
                        <button
                          onClick={() => void engine.unblockUser(b.blockedUid)}
                          className="px-3 py-1.5 bg-[#202C33] text-xs font-medium text-[#E9EDEF] rounded-md hover:bg-[#2A3942] shrink-0"
                        >
                          Unblock
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Active Chat & Call Stage */}
          <main
            className={`${
              mobileShowChat ? 'flex' : 'hidden min-[960px]:flex'
            } paksap-main-chat flex-1 flex-col min-w-0 min-h-0 bg-[#0B141A] relative`}
          >
            {activeContact ? (
              <>
                {/* Chat Top Bar */}
                <header className="paksap-chat-header px-2 sm:px-4 py-2.5 bg-[#202C33] border-b border-[#2A3942] flex items-center justify-between gap-1 sm:gap-4 shrink-0 min-w-0">
                  <div className="flex-1 flex items-center gap-1.5 sm:gap-3 min-w-0">
                    <button
                      onClick={() => setMobileShowChat(false)}
                      data-paksap-action="back" aria-label="Back to chats"
                      className="min-[960px]:hidden shrink-0 p-1.5 text-[#8696A0] hover:text-[#E9EDEF]"
                    >
                      <ArrowLeft className="w-5 h-5" />
                    </button>

                    <button
                      aria-controls="paksap-contact-info"
                      aria-expanded={showInfoDrawer}
                      onClick={() => setShowInfoDrawer((prev) => !prev)}
                      className="flex-1 flex items-center gap-1.5 sm:gap-3 min-w-0 overflow-hidden text-left"
                    >
                      <div className="w-10 h-10 rounded-full bg-[#111B21] border border-[#2A3942] overflow-hidden flex items-center justify-center text-sm font-semibold text-[#E9EDEF] shrink-0">
                        {maskedActivePhoto ? (
                          <img
                            src={maskedActivePhoto}
                            alt={activeContact.alias}
                            className="w-full h-full object-cover"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <MonogramAvatar name={activeContact.alias}/>
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h2 className="text-sm font-semibold text-[#E9EDEF] truncate">
                            {activeContact.alias}
                          </h2>
                          {activeContact.isVerified && (
                            <ShieldCheck className="w-3.5 h-3.5 text-[#00A884] shrink-0" />
                          )}
                        </div>
                        <p
                          className={`text-xs truncate ${
                            isBlockedByMe
                              ? 'text-[#EA4335]'
                              : activePresence?.typing
                              ? 'text-[#00A884]'
                              : 'text-[#8696A0]'
                          }`}
                        >
                          {activeStatusLine || activeContact.paksapCode}
                        </p>
                      </div>
                    </button>
                  </div>

                  <div className="flex items-center gap-0.5 sm:gap-1.5 shrink-0">
                    <button
                      disabled={isBlockedByMe||isPending}
                      onClick={() => void engine.startCall('video')}
                      data-paksap-action="call" aria-label="Start encrypted video call"
                      title={isBlockedByMe ? 'Unblock contact to call' : 'Video Call'}
                      className="min-w-[34px] sm:min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-[#E9EDEF] hover:bg-[#2A3942] disabled:opacity-30 transition-colors"
                    >
                      <Video className="w-4 h-4 text-[#00A884]" />
                    </button>

                    <button
                      disabled={isBlockedByMe||isPending}
                      onClick={() => void engine.startCall('audio')}
                      data-paksap-action="call" aria-label="Start encrypted voice call"
                      title={isBlockedByMe ? 'Unblock contact to call' : 'Voice Call'}
                      className="min-w-[34px] sm:min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-[#E9EDEF] hover:bg-[#2A3942] disabled:opacity-30 transition-colors"
                    >
                      <PhoneCall className="w-4 h-4 text-[#00A884]" />
                    </button>

                    <button
                      onClick={() => setShowSafetyModal(true)}
                      aria-label="Verify security code"
                      title="Verify Security Code"
                      className="min-w-[34px] sm:min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-[#8696A0] hover:text-[#E9EDEF] hover:bg-[#2A3942] transition-colors"
                    >
                      <Lock className="w-4 h-4" />
                    </button>


                  </div>
                </header>
                <div className="min-[960px]:hidden">{offlineNotice}</div>

                <div className="shrink-0 border-b border-[#2A3942] bg-[#15232b] px-2 py-1.5">
                  <div className="flex gap-1 flex-wrap items-center">
                    <button type="button" aria-expanded={chatSearchOpen} onClick={()=>{setChatSearchOpen(v=>!v);setChatSearch('');}} className="min-h-10 px-2.5 rounded-lg flex items-center gap-1.5 text-xs hover:bg-[#2A3942]"><Search size={16} className="text-[#42dbc0]"/> Find</button>
                    <button type="button" onClick={()=>setShowChatExport(true)} className="min-h-10 px-2.5 rounded-lg flex items-center gap-1.5 text-xs hover:bg-[#2A3942]"><ImageIcon size={16} className="text-[#42dbc0]"/> Copy & save chat</button>
                    <button type="button" aria-label="Open contact info" aria-controls="paksap-contact-info" aria-expanded={showInfoDrawer} onClick={()=>setShowInfoDrawer(true)} className="min-h-10 px-2.5 rounded-lg flex items-center gap-1.5 text-xs hover:bg-[#2A3942]"><Users size={16} className="text-[#42dbc0]"/> Contact</button>
                    {social.canShare(activeContact.contactUid)&&<button type="button" aria-label="Location sharing" aria-expanded={showLocation} onClick={()=>setShowLocation(v=>!v)} className="min-h-10 px-2.5 rounded-lg flex items-center gap-1.5 text-xs hover:bg-[#2A3942]"><MapPin size={17} className="text-[var(--ps-accent)]"/> {social.remoteLocation(activeContact.contactUid,'profile')?'Live location':'Location'}</button>}
                    {liveSharingActive&&<button type="button" className="ps-live-inline" onClick={()=>{setNavTab('settings');setMobileShowChat(false);}} aria-label="Manage active live location sharing"><span/> Sharing on</button>}
                  </div>
                  {social.canShare(activeContact.contactUid)&&(showLocation||social.requests[activeContact.contactUid]?.direction==='incoming'||!!social.shares[activeContact.contactUid]||!!social.remoteLocation(activeContact.contactUid,'chat'))&&<div className="ps-chat-location-panel"><ContactLocationPanel social={social} contact={activeContact} compact sendCurrent={text=>engine.sendMessage(text,'text',activeContact.contactUid)}/></div>}
                  {selectingMessages&&<div role="group" aria-label="Selected messages" className="flex flex-wrap items-center gap-2 p-2 text-xs">
                    <span>{selectedMessageIds.length} selected</span><button type="button" onClick={()=>setSelectedMessageIds(visibleMessages.filter(m=>m.msgType==='text'&&m.expiresAtMs===0&&!m.retention).map(m=>m.id))} className="min-h-9 px-2 border border-[#34505b] rounded">Select all text</button>
                    <button type="button" disabled={!selectedMessageIds.length} onClick={()=>void copyMessage(currentMessages.filter(m=>selectedMessageIds.includes(m.id)&&m.msgType==='text'&&m.expiresAtMs===0&&!m.retention).map(m=>m.plaintext).join('\n\n'))} className="min-h-9 px-2 border border-[#34505b] rounded">Copy selected</button>
                    <button type="button" disabled={!selectedMessageIds.length||isPending||isBlockedByMe} onClick={()=>{setForwardTexts(currentMessages.filter(m=>selectedMessageIds.includes(m.id)&&m.msgType==='text'&&m.expiresAtMs===0&&!m.retention).map(m=>m.plaintext));setForwardTargets([]);}} className="min-h-9 px-2 border border-[#34505b] rounded">Forward selected</button>
                    <button type="button" onClick={()=>{setSelectingMessages(false);setSelectedMessageIds([]);}} className="min-h-9 px-2">Cancel</button>
                  </div>}
                  {chatSearchOpen&&<div className="flex items-center gap-2 p-1"><input ref={chatSearchRef} aria-label="Find messages in this chat" value={chatSearch} onChange={e=>setChatSearch(e.target.value)} onKeyDown={e=>{if(e.key==='Escape'){setChatSearchOpen(false);setChatSearch('');}}} placeholder="Find messages in this chat" className="min-w-0 flex-1 min-h-10 rounded-lg px-3 bg-[#0B141A] border border-[#34505b] text-base"/><span role="status" className="shrink-0 text-xs">{visibleMessages.length} found</span><button className="p-2" aria-label="Clear chat search" onClick={()=>{setChatSearch('');setChatSearchOpen(false);}}><X size={18}/></button></div>}
                </div>
                {/* Encrypted Message Canvas */}
                <div
                  ref={messageCanvasRef}
                  className="paksap-message-canvas paksap-chat-wallpaper flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden px-2 sm:px-4 lg:px-10 py-4 space-y-3"
                  data-custom={!!wallpaper.image}
                  style={chatWallpaperStyle(wallpaper.image)}
                >
                  {/* End-to-end encryption verification */}
                  <div className="flex justify-center pb-2">
                    <button
                      onClick={() => setShowSafetyModal(true)}
                      className="max-w-lg text-center px-4 py-2.5 bg-[#182229] border border-[#2A3942] rounded-lg text-xs text-[#8696A0] hover:border-[#00A884]/50 transition-colors leading-relaxed"
                    >
                      <Lock className="w-3 h-3 text-[#00A884] inline mr-1.5 -mt-0.5" />
                      End-to-end encrypted · Verify safety code
                    </button>
                  </div>

                  {keyChangedWarning && (
                    <div className="flex justify-center">
                      <div className="max-w-full min-w-0 sm:max-w-md px-4 py-2 bg-[#202C33] border border-[#D97706]/50 rounded-lg text-xs text-[#E9EDEF] flex items-center gap-2">
                        <ShieldAlert className="w-4 h-4 text-[#D97706] shrink-0" />
                        <span>
                          Your security code with {activeContact.alias} changed. Tap lock icon to
                          verify.
                        </span>
                      </div>
                    </div>
                  )}

                  {chatSearch.trim()&&!visibleMessages.length&&<p className="mx-auto w-fit max-w-full rounded-lg bg-[#182229] px-4 py-3 text-sm text-center text-[#AEBAC1]">No matching messages in this chat.</p>}
                  {visibleMessages.map((m) => {
                    const isMine = m.senderUid === engine.activeUid;
                    const hasValidMessageTime =
                      Number.isFinite(m.createdAtMs) && m.createdAtMs > 0;
                    const messageDate = new Date(hasValidMessageTime ? m.createdAtMs : 0);
                    // Browser locale/timezone is deliberately used so sender and recipient
                    // each see the same instant expressed in their own local timezone.
                    const timeStr = hasValidMessageTime
                      ? messageDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                      : '—';
                    const fullLocalTimestamp = hasValidMessageTime
                      ? messageDate.toLocaleString()
                      : 'Timestamp unavailable';
                    const voicePayload = m.msgType === 'voice_note'
                      ? parseVoiceMessagePayload(m.plaintext)
                      : null;

                    if (m.msgType === 'key_notice') {
                      return (
                        <div key={m.id} className="flex justify-center py-1">
                          <div className="max-w-full min-w-0 sm:max-w-lg px-4 py-2 bg-[#182229] border border-[#2A3942] rounded-lg text-xs text-[#8696A0] text-center leading-relaxed">
                            {m.plaintext}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={m.id}
                        className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          onContextMenu={e=>{if((e.target as HTMLElement).closest('button,input,textarea,a,audio,video'))return;e.preventDefault();setQuickAction(m.id);}}
                          onPointerDown={e=>{if(e.pointerType!=='touch'||(e.target as HTMLElement).closest('button,input,textarea,a,audio,video'))return;cancelLongPress();longPress.current={x:e.clientX,y:e.clientY,timer:window.setTimeout(()=>{setQuickAction(m.id);longPress.current=null;},550)};}}
                          onPointerMove={e=>{const p=longPress.current;if(p&&Math.hypot(e.clientX-p.x,e.clientY-p.y)>10)cancelLongPress();}}
                          onPointerUp={cancelLongPress} onPointerCancel={cancelLongPress}
                          className={`paksap-message-bubble min-w-0 max-w-[92%] sm:max-w-md px-3 py-2.5 rounded-xl border ${
                            isMine
                              ? 'bg-[#005C4B] border-[#00A884]/30 text-[#E9EDEF]'
                              : 'bg-[#202C33] border-[#2A3942] text-[#E9EDEF]'
                          }`}
                        >
                          {selectingMessages&&m.msgType==='text'&&m.expiresAtMs===0&&!m.retention&&<label className="flex items-center gap-2 mb-2 text-xs"><input type="checkbox" checked={selectedMessageIds.includes(m.id)} onChange={()=>toggleMessage(m.id)} className="w-5 h-5 accent-[#00A884]"/> Select message</label>}
                          {m.msgType === 'file' ? (
                            (() => {
                              const attachment = parseFileMessagePayload(m.plaintext);
                              return attachment ? (
                                <div className="flex items-center gap-3 min-w-0 max-w-full">
                                  <div className="w-10 h-10 rounded-lg bg-[#2A3942] flex items-center justify-center shrink-0"><FileIcon className="w-5 h-5" /></div>
                                  <div className="min-w-0 flex-1">
                                    <p className="text-sm font-medium break-all">{attachment.name}</p>
                                    <p className="text-[11px] text-[#AEBAC1]">{formatFileSize(attachment.size)}</p>
                                    {isMine && m.fileTransferComplete === false ? (
                                      <span className="mt-1 inline-flex items-center gap-1 text-xs text-[#AEBAC1]"><Clock size={14}/> Sends automatically when connected</span>
                                    ) : (
                                      <div className="flex flex-wrap gap-3">{previewKind(attachment.mimeType,attachment.size)&&m.verifiedSignature&&!isPending&&<button type="button" onClick={()=>setPreviewMessage(m)} className="min-h-9 inline-flex items-center gap-1 text-xs text-[#53BDEB]"><Eye size={16}/> Open</button>}<button type="button" onClick={() => void handleFileDownload(m.plaintext)} className="min-h-9 inline-flex items-center gap-1 text-xs text-[#53BDEB]"><Download className="w-3.5 h-3.5" /> Download</button></div>
                                    )}
                                  </div>
                                </div>
                              ) : <p className="text-sm text-[#8696A0]">Attachment information is invalid.</p>;
                            })()
                          ) : m.msgType === 'voice_note' ? (
                            m.voiceRecallState==='withdrawn'?(
                              <p className="text-sm italic text-[#AEBAC1]">{isMine?'Voice withdrawn on responding device':'Voice note withdrawn'}</p>
                            ):voicePayload ? (
                              <audio
                                controls
                                preload="metadata"
                                className="w-56 max-w-full min-w-0 h-10"
                                src={`data:${voicePayload.mimeType};base64,${voicePayload.data}`}
                              />
                            ) : (
                              <p className="text-sm text-[#8696A0]">Voice message could not be decoded on this device.</p>
                            )
                          ) : m.msgType==='text'&&parseCurrentLocation(m.plaintext)?<LocationCard fix={parseCurrentLocation(m.plaintext)!} title="Current location"/> : (
                            <p className="text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                              {m.msgType==='text'?m.plaintext.split(/(https?:\/\/[^\s]+)/g).map((part,i)=>{
                                try{const url=new URL(part);if(url.origin===location.origin&&url.pathname==='/'&&/^PK-[A-Z0-9]{6,39}$/i.test(new URLSearchParams(url.hash.slice(1)).get('connect')||''))return <a key={i} href={url.href} className="underline text-[#9AF0CF]" onClick={e=>{e.preventDefault();inviteAttempt.current='';setInviteCode(new URLSearchParams(url.hash.slice(1)).get('connect')!.toUpperCase());}}>Open contact invitation</a>;}catch{}
                                return <React.Fragment key={i}>{part}</React.Fragment>;
                              }):m.plaintext}
                            </p>
                          )}
                          {m.msgType==='text'&&m.reaction&&<MessageReaction value={m.reaction}/>}
                          {m.msgType==='text'&&isMine&&m.status==='queued'&&evaluateMessageSafety(m.plaintext)!=='allow'&&<p role="status" className="text-xs mt-1 font-medium text-[var(--ps-danger)]">Not sent: safety check. Edit this message to retry.</p>}
                          {m.msgType==='text'&&m.edited&&<span className="text-[11px] block text-[#AEBAC1] mt-1">Edited</span>}
                          {m.msgType==='text'&&isMine&&m.editState==='requested'&&<p className="text-xs text-[#AEBAC1] mt-1">Edit requested · awaiting recipient</p>}
                          {m.msgType==='text'&&isMine&&m.editState==='not-confirmed'&&<p className="text-xs text-[#AEBAC1] mt-1">Edit not confirmed · original message kept</p>}
                          {editingMessage?.id===m.id&&<form className="mt-2 flex flex-col gap-2 min-w-0" onSubmit={async e=>{e.preventDefault();if(messageActionBusy)return;setMessageActionBusy(true);try{const r=await engine.editTextMessage(m.id,editingMessage.text);if(r.ok)setEditingMessage(null);else setComposerError(r.error||'Edit could not be requested.');}finally{setMessageActionBusy(false);}}}>
                            <textarea aria-label="Edit message text" autoFocus maxLength={2000} rows={3} value={editingMessage.text} onChange={e=>setEditingMessage({id:m.id,text:e.target.value})} className="min-w-0 w-full p-2 rounded-md bg-[#111B21] text-[#E9EDEF] outline-none border border-[#4B635F]"/>
                            <div className="flex flex-wrap gap-2"><button disabled={messageActionBusy||!editingMessage.text.trim()} className="rounded-md px-3 py-2 bg-[#42dbc0] text-[#0B141A] text-xs disabled:opacity-40" type="submit">Save edit</button><button type="button" onClick={()=>setEditingMessage(null)} className="text-xs px-2 py-2">Cancel</button></div>
                          </form>}
                          {reactionMessage===m.id&&!isMine&&!isPending&&m.verifiedSignature&&!m.retention&&<ReactionPicker busy={messageActionBusy} onSelect={async value=>{
                            setMessageActionBusy(true);setComposerError('');
                            try{const result=await engine.reactToMessage(m.id,value);if(result.ok)setReactionMessage(current=>current===m.id?'':current);else setComposerError(result.error||'Reaction failed.');}
                            finally{setMessageActionBusy(false);}
                          }}/>}
                          {m.msgType==='voice_note'&&isMine&&m.voiceRecallState==='requested'&&<p className="text-xs mt-2 text-[#AEBAC1]">Withdrawal requested · awaiting recipient confirmation</p>}
                          {m.msgType==='voice_note'&&isMine&&m.voiceRecallState==='not-confirmed'&&<p className="text-xs mt-2 text-[#AEBAC1]">Withdrawal not confirmed · recording may still be available</p>}
                          {m.msgType==='voice_note'&&!m.retention&&isMine&&m.status!=='read'&&!m.voiceRecallState&&<button type="button" onClick={async()=>{
                            if(!window.confirm('Cancel delivery or request withdrawal of this voice note? A recipient may already have a copy.'))return;
                            const result=await engine.withdrawVoiceNote(m.id);
                            if(!result.ok)setComposerError(result.error||'Could not withdraw recording.');
                          }} className="mt-2 text-xs underline min-h-9 text-[#E9EDEF]">Withdraw voice note</button>}
                          <div className="flex flex-wrap items-center justify-end gap-1.5 mt-1 text-[11px] text-[#8696A0] tabular-nums">
                            {m.msgType==='text'&&!isPending&&!activeContact.isEchoBot&&!isMine&&m.verifiedSignature&&!m.retention&&<button type="button" aria-label="React to message" aria-expanded={reactionMessage===m.id} title="React to message" onClick={()=>setReactionMessage(reactionMessage===m.id?'':m.id)} className="min-w-9 min-h-9 flex items-center justify-center rounded-md text-[#E9EDEF] hover:bg-black/20"><Smile size={18}/></button>}
                            {m.msgType==='text'&&!isPending&&!activeContact.isEchoBot&&isMine&&m.status!=='read'&&m.editState!=='requested'&&editingMessage?.id!==m.id&&<button type="button" aria-label="Edit message before read" title="Edit message before read" onClick={()=>setEditingMessage({id:m.id,text:m.plaintext})} className="min-w-9 min-h-9 flex items-center justify-center rounded-md text-[#E9EDEF] hover:bg-black/20"><Pencil size={17}/></button>}
                            {m.msgType==='text'&&m.expiresAtMs===0&&!m.retention&&<button type="button" aria-label="Copy message" title="Copy message" onClick={()=>void copyMessage(m.plaintext)} className="min-w-9 min-h-9 flex items-center justify-center rounded-md text-[#E9EDEF] hover:bg-black/20 focus-visible:ring-2 focus-visible:ring-[#42dbc0]"><Copy size={16} strokeWidth={2.25}/><span className="text-[11px] ml-1">Copy</span></button>}
                            <button type="button" aria-label="Message actions" aria-expanded={quickAction===m.id} onClick={()=>setQuickAction(v=>v===m.id?'':m.id)} className="min-w-9 min-h-9 grid place-items-center rounded-md text-[#E9EDEF] hover:bg-black/20"><MoreHorizontal size={19}/></button>
                            {(m.expiresAtMs > 0 || m.retention==='seen') && <span>· {m.retention==='seen'?'After seen':'Ephemeral'}</span>}
                            <time dateTime={hasValidMessageTime ? messageDate.toISOString() : undefined} title={fullLocalTimestamp}>{timeStr}</time>
                            {isMine && (
                              <span className="inline-flex items-center">
                                {m.voiceRecallState ? null : m.status === 'queued' ? (
                                  <span title="Saved on this device; PAKSAP sends automatically when both devices can connect" className="inline-flex items-center gap-1"><Check className="w-3.5 h-3.5 shrink-0" /> {pendingMessageLabel}</span>
                                ) : m.status === 'read' && engine.profile?.readReceipts ? (
                                  <CheckCheck className="w-3.5 h-3.5 text-[#53BDEB]" />
                                ) : m.status === 'delivered' || m.status === 'read' ? (
                                  <CheckCheck className="w-3.5 h-3.5 text-[#8696A0]" />
                                ) : (
                                  <Check className="w-3.5 h-3.5 text-[#8696A0]" />
                                )}
                              </span>
                            )}
                          </div>
                          {quickAction===m.id&&<div role="group" aria-label="Quick message actions" className="mt-2 flex flex-wrap gap-1 p-2 rounded-lg bg-[#111B21] border border-[#34505b]">
                            {m.msgType==='text'&&m.expiresAtMs===0&&!m.retention&&<>
                              <button type="button" onClick={()=>{void copyMessage(m.plaintext);setQuickAction('');}} className="min-h-10 px-2 flex items-center gap-1 text-xs"><Copy size={16}/> Copy</button>
                              {!isPending&&!isBlockedByMe&&<><button type="button" onClick={()=>{setComposerText('> '+m.plaintext.split('\n').join('\n> ')+'\n\n');setQuickAction('');composerInputRef.current?.focus();}} className="min-h-10 px-2 flex gap-1 items-center text-xs"><Reply size={16}/> Reply with quote</button><button type="button" onClick={()=>{setForwardTexts([m.plaintext]);setForwardTargets([]);setQuickAction('');}} className="min-h-10 px-2 flex gap-1 items-center text-xs"><Send size={16}/> Forward</button></>}
                              <button type="button" onClick={()=>{setSelectingMessages(true);toggleMessage(m.id);setQuickAction('');}} className="min-h-10 px-2 flex items-center gap-1 text-xs"><Check size={16}/> Select</button>
                              <button type="button" onClick={()=>{void shareText({title:'PAKSAP message',text:m.plaintext}).then(r=>setActionStatus(r==='copied'?'Copied to clipboard.':r==='unavailable'?'Sharing unavailable.':'Choose an app to share.'));setQuickAction('');}} className="min-h-10 px-2 flex items-center gap-1 text-xs"><Share2 size={16}/> Share</button>
                            </>}
                            {m.msgType==='file'&&m.verifiedSignature&&!isPending&&<><button type="button" onClick={()=>{setPreviewMessage(m);setQuickAction('');}} className="min-h-10 px-2 flex items-center gap-1 text-xs"><Eye size={16}/> Open</button><button type="button" onClick={()=>{void handleFileDownload(m.plaintext);setQuickAction('');}} className="min-h-10 px-2 flex items-center gap-1 text-xs"><Download size={16}/> Save</button></>}
                            <button type="button" onClick={()=>{setActionStatus('Message: '+m.status+' · '+fullLocalTimestamp+(m.verifiedSignature?' · Signature verified':''));setQuickAction('');}} className="min-h-10 px-2 flex items-center gap-1 text-xs"><Info size={16}/> Message info</button>
                            <button type="button" aria-label="Close message actions" onClick={()=>setQuickAction('')} className="min-h-10 px-2 text-xs"><X size={17}/></button>
                          </div>}
                        </div>
                      </div>
                    );
                  })}
                  <div ref={messagesEndRef} />
                </div>

                {/* Composer OR WhatsApp Blocked Contact Banner */}
                {isPending&&!isBlockedByMe ? (
                  <section aria-label="Message request actions" className="px-3 py-3 bg-[#202C33] border-t border-[#34505b] space-y-2 shrink-0">
                    <p className="text-sm font-semibold">{activeContact.inbox==='spam'?'Spam conversation':'Message request'}</p>
                    <p className="text-xs text-[#AEBAC1]">Accept before replying, receiving attachments or taking calls. Declining does not add this person to your block list.</p>
                    <div className="flex flex-wrap gap-2"><button onClick={()=>void manageRequest('accept')} className="px-3 py-2 rounded-lg bg-[#42dbc0] text-[#0B141A] text-sm font-semibold">Accept</button>
                    {activeContact.inbox!=='spam'&&<button onClick={()=>void manageRequest('spam')} className="px-3 py-2 rounded-lg bg-[#111B21] text-sm">Mark as spam</button>}
                    <button onClick={()=>void manageRequest('ignore')} className="px-3 py-2 rounded-lg bg-[#111B21] text-sm">Don't receive again</button>
                    <button onClick={()=>setBlockModalState({open:true,report:false})} className="px-3 py-2 rounded-lg bg-[#3A2024] text-red-200 text-sm">Block</button></div>
                  </section>
                ) : isBlockedByMe ? (
                  <div className="px-4 py-3.5 bg-[#202C33] border-t border-[#2A3942] flex items-center justify-center">
                    <button
                      onClick={() => void engine.unblockUser(activeContact.contactUid)}
                      className="text-xs text-[#8696A0] hover:text-[#E9EDEF] transition-colors"
                    >
                      You blocked this contact.{' '}
                      <span className="text-[#00A884] font-semibold">Tap to unblock.</span>
                    </button>
                  </div>
                ) : (
                  <>{(preparingTexts[draftKey]||0)>0&&<p role="status" className="shrink-0 text-xs bg-[var(--ps-surface)] text-[var(--ps-muted)] px-3 py-1">Encrypting {preparingTexts[draftKey]} {preparingTexts[draftKey]===1?'message':'messages'}…</p>}<form
                    onSubmit={handleSend}
                    className="paksap-composer relative w-full min-w-0 shrink-0 px-2 sm:px-4 py-3 bg-[#202C33] border-t border-[#2A3942] flex items-center gap-1.5 sm:gap-3"
                  >
                    {voiceDraft?.key===draftKey&&(()=>{
                      const preview=parseVoiceMessagePayload(voiceDraft.payload);
                      return preview?<div className="absolute bottom-full left-2 right-2 z-20 rounded-t-xl border border-[#38525B] bg-[#182229] p-3">
                        <p className="text-xs font-medium text-[#E9EDEF] mb-2">Preview recording before sending</p>
                        <audio controls preload="metadata" className="w-full max-w-full h-10" src={`data:${preview.mimeType};base64,${preview.data}`}/>
                        <div className="flex flex-wrap items-center gap-2 mt-2">
                          <button type="button" disabled={isSending} onClick={()=>setVoiceDraft(null)} className="px-3 py-2 rounded-lg text-red-200 bg-[#3A2024] text-xs">Delete</button>
                          <button type="button" disabled={isSending} onClick={()=>void startVoiceRecording()} className="px-3 py-2 rounded-lg bg-[#2A3942] text-xs">Re-record</button>
                          <button type="button" disabled={isSending} onClick={()=>void sendVoiceDraft()} className="ml-auto px-3 py-2 rounded-lg bg-[#00A884] text-[#0B141A] text-xs font-semibold">Send voice</button>
                        </div>
                      </div>:null;
                    })()}
                    {isRecordingVoice&&<button type="button" onClick={cancelRecording} className="absolute bottom-full left-2 z-20 px-3 py-2 rounded-lg bg-[#3A2024] text-red-200 text-xs">Cancel recording</button>}
                    {fileProgress !== null && (
                      <div className="absolute bottom-full left-2 right-2 sm:left-4 sm:right-4 z-10 rounded-lg bg-[#182229] px-3 py-2 text-xs text-[#E9EDEF]">
                        Preparing encrypted local file: {fileProgress}%
                        <div className="mt-1 h-1.5 rounded bg-[#2A3942] overflow-hidden"><div className="h-full bg-[#00A884] transition-all" style={{ width: `${fileProgress}%` }} /></div>
                      </div>
                    )}
                    {composerError && (
                      <div role="alert" className="absolute bottom-full left-2 right-2 sm:left-4 sm:right-4 z-10 rounded-lg border border-red-500/40 bg-[#3A2024] px-3 py-2 text-xs text-red-200">
                        <div className="flex items-center gap-2"><span className="flex-1">{composerError}</span><button type="button" aria-label="Dismiss composer error" onClick={()=>setComposerError('')} className="p-1"><X size={17}/></button></div>
                      </div>
                    )}
                    {emojiOpen&&<section aria-label="Emoji picker" className="absolute bottom-full left-2 right-2 z-30 rounded-t-xl border border-[#2A3942] bg-[#202C33] p-2 shadow-xl">
                      <div className="flex items-center justify-between px-1 text-[#E9EDEF] text-sm font-semibold"><span>Emoji</span><button type="button" aria-label="Close emoji picker" onClick={()=>setEmojiOpen(false)} className="min-h-9 min-w-9 grid place-items-center"><X size={19}/></button></div>
                      <div className="grid grid-cols-6 sm:grid-cols-10 gap-1 max-h-[35dvh] overflow-y-auto">
                        {['😀','😂','😊','😍','🥰','😎','😅','🤔','😭','😢','😡','😮','👍','👎','👏','🙏','🙌','🤝','❤️','💚','🔥','🎉','✨','✅','👋','💯','🥳','🤗','😴','🤩','😁','🤣','😇','😉','🌟','🎂'].map(emoji=><button type="button" key={emoji} aria-label={'Insert '+emoji} onPointerDown={e=>{if(document.activeElement===composerInputRef.current)e.preventDefault();}} onClick={()=>insertEmoji(emoji)} className="paksap-emoji min-w-0 min-h-10 rounded-md text-2xl text-[#E9EDEF] hover:bg-[#2A3942]">{emoji}</button>)}
                      </div>
                    </section>}
                    <input ref={fileInputRef} type="file" className="hidden" onChange={handleFileSelected} />
                    <button type="button" aria-label="Open emoji picker" aria-expanded={emojiOpen} title="Emoji" onPointerDown={e=>{if(document.activeElement===composerInputRef.current)e.preventDefault();}} onClick={()=>setEmojiOpen(open=>!open)} className="paksap-composer-tool w-10 h-11 shrink-0 rounded-lg flex items-center justify-center text-[#E9EDEF] hover:bg-[#2A3942]">
                      <Smile className="w-6 h-6" strokeWidth={2}/>
                    </button>
                    <button
                      type="button"
                      onClick={() => {setEmojiOpen(false);fileInputRef.current?.click();}}
                      disabled={isSending || isRecordingVoice}
                      aria-label="Attach file"
                      title="Attach any file type (limited by available device storage)"
                      className="paksap-composer-tool w-10 h-11 shrink-0 rounded-lg flex items-center justify-center bg-[#2A3942] text-[#E9EDEF] hover:bg-[#354751] disabled:opacity-40"
                    >
                      <Paperclip className="w-5 h-5" />
                    </button>
                    <button
                      type="button"
                      onClick={()=>{setEmojiOpen(false);void (isRecordingVoice?stopVoiceRecording():startVoiceRecording());}}
                      disabled={isSending}
                      aria-label={isRecordingVoice ? 'Stop and review voice note' : 'Record voice note'}
                      title={isRecordingVoice ? 'Stop and review voice note' : 'Record voice note (up to 20 seconds)'}
                      className={`paksap-composer-tool w-10 h-11 shrink-0 rounded-lg flex items-center justify-center transition-colors disabled:opacity-40 ${
                        isRecordingVoice ? 'bg-red-600 text-white' : 'bg-[#2A3942] text-[#E9EDEF] hover:bg-[#354751]'
                      }`}
                    >
                      {isRecordingVoice ? <Square className="w-4 h-4" /> : <Mic className="w-5 h-5" />}
                    </button>
                    <textarea
                      ref={composerInputRef}
                      rows={1}
                      aria-label="Type a message"
                      enterKeyHint="send"
                      autoComplete="off"
                      onKeyDown={e=>{
                        if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){
                          e.preventDefault();e.currentTarget.form?.requestSubmit();
                        }
                      }}
                      maxLength={2000}
                      value={composerText}
                      onChange={(e) => handleComposerChange(e.target.value)}
                      placeholder="Message"
                      className="paksap-message-input flex-1 min-w-0 w-0 min-h-11 max-h-28 resize-none px-2 sm:px-4 py-2.5 bg-[#2A3942] rounded-lg text-base sm:text-sm text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:ring-1 focus:ring-[#00A884]"
                    />
                    <button
                      type="submit"
                      onPointerDown={e=>{if(document.activeElement===composerInputRef.current)e.preventDefault();}}
                      disabled={!composerText.trim() || isRecordingVoice}
                      aria-label="Send encrypted message"
                      className="paksap-composer-tool w-11 h-11 shrink-0 bg-[#00A884] text-[#0B141A] rounded-lg font-semibold flex items-center justify-center hover:bg-[#06CF9C] disabled:opacity-40 transition-colors"
                    >
                      <Send className="w-5 h-5" strokeWidth={2.25}/>
                    </button>
                  </form>
                  {unsent.length>0&&<section aria-label="Unsent messages" role="status" className="shrink-0 max-h-40 overflow-y-auto border-t border-[var(--ps-line)] bg-[var(--ps-surface)] px-3 py-2 space-y-2">
                    {unsent.map(item=><div key={item.id} className="rounded-lg border border-red-500/40 px-3 py-2 text-xs space-y-1">
                      <p className="font-semibold text-[var(--ps-text)]">Not sent · {item.error}</p>
                      <p className="break-words text-[var(--ps-muted)] max-h-12 overflow-y-auto">{item.text}</p>
                      <div className="flex flex-wrap gap-2"><button type="button" disabled={!!composerText} onClick={()=>{if(draftsRef.current[draftKey])return;setComposerText(item.text);setComposerError('');removeUnsent(item.id);composerInputRef.current?.focus({preventScroll:true});}} className="rounded-lg px-2 py-2 bg-[var(--ps-primary)] text-[var(--ps-on-primary)] disabled:opacity-40">Edit and resend</button><button type="button" onClick={()=>removeUnsent(item.id)} className="px-2 py-2 text-[var(--ps-muted)]">Discard</button></div>
                    </div>)}
                    {!!composerText&&<p className="text-xs text-[var(--ps-muted)]">Finish your current draft before editing an unsent message.</p>}
                  </section>}</>
                )}
              </>
            ) : (
              <div className="paksap-chat-wallpaper flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4" data-custom={!!wallpaper.image} style={chatWallpaperStyle(wallpaper.image)}>
                <img
                  src="/paksap-icon-512.png?v=3"
                  alt="Paksap encrypted vault"
                  className="w-24 h-24 object-contain paksap-brand-mark"
                  referrerPolicy="no-referrer"
                />
                <h2 className="text-xl font-semibold text-[#E9EDEF]">Paksap End-to-End Encrypted</h2>
                <p className="text-xs text-[#8696A0] max-w-sm leading-relaxed">
                  Select a conversation or connect via a Paksap Code to start encrypted messaging,
                  voice calls, or HD video calls.
                </p>
              </div>
            )}
          </main>

          {/* Right Slide-Over Contact Info & Blocking Drawer */}
          {activeContact && showInfoDrawer && (
            <Suspense fallback={<aside className="paksap-contact-drawer bg-[#111B21] p-4 text-sm"><button className="min-h-11 px-2 rounded-lg bg-[#202C33]" onClick={()=>setShowInfoDrawer(false)}>Back to chat</button><p className="mt-4" role="status">Loading contact info…</p></aside>}>
              <ContactInfoDrawer
              isOpen={showInfoDrawer}
              onClose={() => setShowInfoDrawer(false)}
              contact={activeContact}
              locationPanel={<ContactLocationPanel social={social} contact={activeContact}/>}              maskedPhotoUrl={maskedActivePhoto}
              maskedCoverUrl={!isBlockedByMe&&!isPending&&activeContact.privacyPhoto!=='nobody'&&activeContact.localPictureMode!=='hidden'&&(!engine.privateSettings.hideContactPictures||activeContact.localPictureMode==='original')?activeContact.coverUrl||'':''}
              onContactPicture={!activeContact.isEchoBot&&engine.firebaseUser?(mode,file)=>setContactPicture([activeContact.contactUid],mode,file):undefined}
              maskedAbout={maskedActive.about}
              isBlockedByMe={isBlockedByMe}
              disappearingSeconds={engine.disappearingSeconds}
              onChangeDisappearing={(s) => void engine.updateConversationDisappearing(s)}
              onToggleMute={() => void engine.toggleContactMuted(activeContact)}
              onTogglePin={activeContact.isEchoBot||!engine.firebaseUser?undefined:async()=>{const r=await engine.updateChatOrganization(activeContact,{isPinned:!activeContact.isPinned});if(!r.ok)setActionStatus(r.error||'Could not pin chat.');}}
              onToggleArchive={activeContact.isEchoBot||!engine.firebaseUser?undefined:async()=>{const r=await engine.updateChatOrganization(activeContact,{isArchived:!activeContact.isArchived});if(r.ok){setShowInfoDrawer(false);setArchivedOnly(!activeContact.isArchived);setMobileShowChat(false);}else setActionStatus(r.error||'Could not archive chat.');}}
              onMarkUnread={activeContact.isEchoBot||!engine.firebaseUser?undefined:async()=>{const r=await engine.updateChatOrganization(activeContact,{manuallyUnread:true});if(r.ok){setShowInfoDrawer(false);setMobileShowChat(false);engine.setActivePeerUid('echo_vault_bot');}else setActionStatus(r.error||'Could not mark unread.');}}
              onOpenSafetyCode={() => setShowSafetyModal(true)}
              onStartVoiceCall={() => void engine.startCall('audio')}
              onStartVideoCall={() => void engine.startCall('video')}
              onOpenBlockModal={(report) => setBlockModalState({ open: true, report })}
              onUnblock={() => void engine.unblockUser(activeContact.contactUid)}
              onClearChat={engine.clearCurrentChat}
              onMarkSpam={activeContact.isEchoBot||isBlockedByMe||isPending?undefined:()=>void manageRequest('spam')}
              onDeclineMessages={activeContact.isEchoBot||isBlockedByMe?undefined:()=>void manageRequest('ignore')}
              onDeleteContact={activeContact.isEchoBot || !engine.firebaseUser ? undefined : async () => {
                if (!window.confirm('Remove this contact? Local history stays on this device and queued delivery pauses until you reconnect the contact.')) return;
                const result = await engine.deleteContact(activeContact);
                if (result.ok) setShowInfoDrawer(false);
                else setComposerError(result.error || 'Contact could not be removed.');
              }}
              />
            </Suspense>
          )}
        </div>
      )}

      {/* Mobile Bottom Tab Navigation (Hidden when inside mobile chat view) */}
      {(!mobileShowChat || navTab === 'settings'||navTab==='updates'||navTab==='reels') && (
        <nav className="paksap-mobile-nav min-[960px]:hidden shrink-0 w-full z-30 bg-[#202C33] border-t border-[#2A3942] grid grid-cols-6">
          {navItems.map((item) => {
            const active = navTab === item.id || (navTab==='reels'&&item.id==='settings');
            return (
              <button
                key={item.id}
                data-nav={item.id} aria-current={active?'page':undefined}
                onClick={() => {setNavTab(item.id);setMobileShowChat(false);}}
                className={`relative min-w-0 flex flex-col items-center justify-center gap-1 ${
                  active ? 'text-[#00A884]' : 'text-[#8696A0]'
                }`}
              >
                <span className="paksap-nav-glyph" aria-hidden="true">{item.icon}{item.id==='settings'&&liveSharingActive&&<span className="ps-live-nav-dot" title="Live location sharing active"/>}</span>
                {item.id==='chats'&&requestCount>0&&<span className="paksap-request-dot" title={requestCount+' pending requests'} aria-label={requestCount+' pending requests'}/>}{item.id==='chats'&&unreadTotal>0&&<span className="absolute top-1 right-2 rounded-full bg-[#00A884] text-[#0B141A] text-[10px] px-1">{Math.min(unreadTotal,99)}</span>}
                <span className="text-[10px] font-medium">{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {previewMessage&&engine.messages.some(m=>m.id===previewMessage.id)&&previewMessage.verifiedSignature&&activeContact&&!engine.isAppLocked&&!isPending&&!isBlockedByMe&&(previewMessage.senderUid===activeContact.contactUid||previewMessage.recipientUid===activeContact.contactUid)&&<AttachmentViewer key={previewMessage.id} descriptor={previewMessage.plaintext} sender={previewMessage.senderUid} recipient={previewMessage.recipientUid} name={parseFileMessagePayload(previewMessage.plaintext)?.name||'Attachment'} onClose={()=>setPreviewMessage(null)} onDownload={()=>void handleFileDownload(previewMessage.plaintext)}/>}
      {forwardTexts&&<div className="fixed inset-0 z-[93] bg-black/70 flex items-center justify-center p-4"><section role="dialog" aria-modal="true" aria-label="Forward messages" className="w-full max-w-md max-h-[85dvh] overflow-auto bg-[#111B21] border border-[#34505b] rounded-xl p-4">
        <header className="flex justify-between gap-2 items-center"><h2 className="font-semibold">Forward {forwardTexts.length} text messages</h2><button type="button" disabled={forwardBusy} aria-label="Close forward messages" onClick={()=>setForwardTexts(null)} className="p-2"><X/></button></header>
        <p className="text-xs text-[#AEBAC1] my-2">New encrypted messages will be sent to the selected contacts.</p>
        {engine.contacts.filter(c=>!c.isEchoBot&&!c.inbox&&!engine.blockedUidSet.has(c.contactUid)).map(c=><label key={c.contactUid} className="flex items-center gap-3 p-3 border-b border-[#34505b]"><input type="checkbox" checked={forwardTargets.includes(c.contactUid)} disabled={forwardBusy} onChange={()=>setForwardTargets(v=>v.includes(c.contactUid)?v.filter(x=>x!==c.contactUid):[...v,c.contactUid])} className="w-5 h-5 accent-[#00A884]"/><span className="min-w-0 break-words">{c.alias}</span></label>)}
        {forwardError&&<p role="alert" className="rounded-lg bg-[var(--ps-danger-surface)] text-[var(--ps-danger)] p-3 text-sm">{forwardError}</p>}
        <button type="button" disabled={forwardBusy||!forwardTargets.length||!forwardTexts.length} onClick={async()=>{const rejected=forwardTexts.map(text=>evaluateMessageSafety(text)).find(decision=>decision!=='allow');if(rejected){setForwardError(safetyNotice(rejected));return;}setForwardBusy(true);let success=0;let lastError='';const total=forwardTexts.length*forwardTargets.length;try{for(const target of forwardTargets)for(const text of forwardTexts){const r=await engine.sendMessage(text.length<=1989?'Forwarded:\n'+text:text,'text',target);if(r.ok)success++;else lastError=r.error||'A message could not be sent.';}setActionStatus(success+' of '+total+' messages queued.'+(lastError?' '+lastError:''));setForwardTexts(null);setSelectingMessages(false);setSelectedMessageIds([]);}finally{setForwardBusy(false);}}} className="mt-3 min-h-11 w-full rounded-lg bg-[#00A884] text-[#0B141A] font-semibold disabled:opacity-40">{forwardBusy?'Queuing…':'Forward to '+forwardTargets.length+' contacts'}</button>
      </section></div>}
      {forwardContacts&&<div className="fixed inset-0 z-[90] bg-black/70 flex items-center justify-center p-4"><section role="dialog" aria-label="Forward contacts" className="w-full max-w-md max-h-[85dvh] overflow-auto bg-[#111B21] border border-[#34505b] rounded-xl p-4"><header className="flex items-center justify-between mb-2"><h2 className="font-semibold">Forward {picked.length} contacts</h2><button type="button" aria-label="Close forward contacts" onClick={()=>setForwardContacts(false)} className="p-2"><X/></button></header>{engine.contacts.filter(c=>!c.isEchoBot&&!c.inbox&&!engine.blockedUidSet.has(c.contactUid)).map(c=><button type="button" disabled={bulkBusy} key={c.contactUid} onClick={()=>void forwardSelected(c.contactUid)} className="w-full p-3 text-left border-b border-[#34505b] rounded-lg hover:bg-[#202C33]">{c.alias}</button>)}</section></div>}
      {quickBackup&&!engine.isLinkedPcSession&&!engine.isAppLocked&&<Suspense fallback={null}><QuickBackupPanel ownerId={engine.profile.uid} initialMode={quickBackup} onClose={()=>setQuickBackup(null)}/></Suspense>}
      {showChatExport&&activeContact&&!engine.isAppLocked&&<Suspense fallback={null}><ChatExportDialog messages={currentMessages} me={engine.activeUid} peer={activeContact.contactUid} name={activeContact.alias} onClose={()=>setShowChatExport(false)}/></Suspense>}
      {/* Modals & Live Call Viewport */}
      <Suspense fallback={null}>
        {activeContact && showSafetyModal && (
          <SafetyCodeModal
            isOpen={showSafetyModal}
            onClose={() => setShowSafetyModal(false)}
            peerName={activeContact.alias}
            myUid={engine.activeUid}
            peerUid={activeContact.contactUid}
            safetyNumber={engine.safetyNumber}
            isVerified={activeContact.isVerified}
            onToggleVerified={() => void engine.toggleContactVerified(activeContact)}
          />
        )}

        {activeContact && blockModalState.open && (
          <BlockModal
            isOpen={blockModalState.open}
            onClose={() => setBlockModalState({ open: false, report: false })}
            peerName={activeContact.alias}
            initialReport={blockModalState.report}
            onConfirm={async ({ reason, report }) => {
              await engine.blockUser({
                targetUid: activeContact.contactUid,
                displayName: activeContact.alias,
                reason,
                report,
              });
            }}
          />
        )}

        {showAddModal && (
          <AddContactModal
            isOpen={showAddModal}
            onClose={() => setShowAddModal(false)}
            myPaksapCode={engine.profile.paksapCode}
            onAddByCode={async (code,alias)=>{const result=await engine.addContactByCode(code,alias);if(result.ok){setNavTab('chats');setMobileShowChat(true);}return result;}}
            onStartDirectRoom={(roomId, mediaType) =>
              void engine.startDirectRoom(roomId, mediaType)
            }
          />
        )}

        {showLinkScanner && (
          <LinkDeviceScannerModal
            isOpen={showLinkScanner}
            onClose={() => setShowLinkScanner(false)}
            onInspectQr={engine.inspectQrPairing}
            onApprovePairing={engine.approveQrPairing}
            onRejectPairing={engine.rejectQrPairing}
          />
        )}
      </Suspense>

      {showGroups&&engine.activeUid&&!engine.isAppLocked&&!engine.activeCall&&<Suspense fallback={null}><GroupCallsPanel onCallActiveChange={setGroupCallActive} key={engine.activeUid} owner={engine.activeUid} ownerName={engine.profile.displayName} contacts={engine.contacts.filter(c=>!c.isEchoBot&&!c.inbox&&!engine.blockedUidSet.has(c.contactUid)).map(c=>({uid:c.contactUid,name:c.alias}))} signTicket={engine.signGroupTicket} queueUpdate={engine.sendManagedGroupUpdate} initialInvite={groupInvite} onClose={()=>setShowGroups(false)} send={engine.sendGroupSignal} subscribe={engine.subscribeGroupEvents} iceServers={engine.groupIceServers} refreshIceServers={engine.refreshCallIce}/></Suspense>}

      {engine.activeCall && (
          <Suspense fallback={null}>
            <CallOverlay
        call={{...engine.activeCall,peerPhoto:(()=>{const c=engine.contacts.find(x=>x.contactUid===engine.activeCall?.peerUid);return c?contactPicture(c,c.isEchoBot?'/paksap-icon-192.png?v=3':applyWhatsAppPrivacyMask({profile:{uid:c.contactUid,displayName:c.alias,paksapCode:c.paksapCode,about:c.about||'',photoUrl:c.photoUrl||'',identityKeyPub:c.identityKeyPub||'',ecdhKeyPub:c.ecdhKeyPub||'',keyFingerprint:c.verifiedFingerprint,privacyLastSeen:c.privacyLastSeen||'everyone',privacyPhoto:c.privacyPhoto||'everyone',privacyAbout:c.privacyAbout||'everyone',privacyCalls:c.privacyCalls||'everyone',readReceipts:c.readReceipts??true},isBlocked:engine.blockedUidSet.has(c.contactUid),viewerIsKnownContact:!c.inbox}).photoUrl,Boolean(engine.privateSettings?.hideContactPictures),engine.blockedUidSet.has(c.contactUid)):'';})()}}
        localStream={engine.localStream}
        remoteStream={engine.remoteStream}
        callStats={engine.callStats}
        onAcceptCall={(v) => void engine.acceptIncomingCall(v)}
        onDeclineCall={engine.declineIncomingCall}
        onHangup={engine.hangupCall} reconnectNotice={engine.callReconnectNotice}
        onToggleMic={engine.toggleMic}
        onToggleCamera={engine.toggleCamera}
          onSwitchCamera={engine.switchCamera} cameraFacing={engine.cameraFacing} cameraSwitching={engine.cameraSwitching} cameraNotice={engine.cameraNotice}
        onToggleSpeaker={engine.toggleSpeaker}
        onToggleScreenShare={() => void engine.toggleScreenShare()} screenSharePending={engine.screenSharePending} screenShareFeedback={engine.screenShareNotice}
        onUpgradeToVideo={() => void engine.upgradeToVideo()}
        onOpenChat={engine.contacts.some(c=>c.contactUid===engine.activeCall?.peerUid)?()=>{
          flushSync(()=>{setNavTab('chats');setMobileShowChat(true);setShowInfoDrawer(false);engine.setActivePeerUid(engine.activeCall!.peerUid);});
          composerInputRef.current?.focus({preventScroll:true});
        }:undefined}
      />
          </Suspense>
        )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <PaksapWorkspace />
    </ErrorBoundary>
  );
}
