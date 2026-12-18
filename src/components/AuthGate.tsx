import {useAppBackLayer} from '../hooks/useAppBackLayer';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import {
  Lock,
  Video,
  PhoneCall,
  ShieldCheck,
  ArrowRight,
  KeyRound,
  QrCode,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Smartphone,
  Monitor,
  CloudDownload,
  Copy,
  Check,
} from './PaksapIcons';
import {
  createEphemeralPcDeviceIdentity,
  detectClientDeviceInfo,
  DeviceIdentityBundle,
} from '../crypto/paksapCrypto';
import {BackupPanel} from './BackupPanel';
import {AccountForm} from './AccountForm';
import {AuthConnectionStatus,type OpeningPhase} from './AuthOpeningScreen';
import {AccountSessions} from './AccountSessions';
import type {OwnedUser} from '../services/ownedAccountClient';

export interface PcPairedPollPayload {
  pairingId: string;
  pcSessionToken: string;
  sessionExpiresAt: number;
  uid: string;
  deviceId: string;
  wrappedKeyBundle: string;
  encryptedSnapshot: string;
  mobileEcdhPub: string;
  mobileSignPub: string;
  mobileProfile?: Record<string, unknown>;
}

interface AuthGateProps {
  onSignInGoogle: (useLegacy?:boolean) => Promise<void>;
  onSignInOwned?: (input:{username:string;password:string;displayName?:string},register:boolean)=>Promise<boolean>;
  legacyGoogle?: boolean;
  onJoinDirectRoom: (roomCode: string, displayName: string, mediaType: 'audio' | 'video') => void;
  onPcPaired: (
    payload: PcPairedPollPayload,
    pcIdentity: DeviceIdentityBundle,
    clientMeta: { deviceName: string; browser: string }
  ) => Promise<void>;
  initialRoomCode?: string;
  authError?: string;
  recoveryOwnerId?:string;
  accountUser?:OwnedUser;
  onRecoverPrimary?:(password?:string)=>Promise<void>;
  onRecoverySignOut?:()=>Promise<void>;
  signingIn?: boolean;
  openingPhase?:OpeningPhase|null;
}

type QrPairingStatus = 'loading' | 'pending' | 'scanned' | 'approved' | 'rejected' | 'expired' | 'error';

export const AuthGate: React.FC<AuthGateProps> = ({
  onSignInGoogle,
  onSignInOwned,
  legacyGoogle=true,
  onJoinDirectRoom,
  onPcPaired,
  initialRoomCode,
  authError,
  recoveryOwnerId,onRecoverySignOut,accountUser,onRecoverPrimary,
  signingIn,openingPhase,
}) => {
  const [showPrimaryRecovery,setShowPrimaryRecovery]=useState(false);
  const [confirmPrimaryRecovery,setConfirmPrimaryRecovery]=useState(false);
  const [recoveryPassword,setRecoveryPassword]=useState('');
  const [showBackup,setShowBackup]=useState<'backup'|'restore'|null>(null);
  const embedded=/PAKSAPAndroid\/|PAKSAPDesktop\//.test(navigator.userAgent);
  const installed=embedded||window.matchMedia('(display-mode: standalone)').matches||(navigator as Navigator&{standalone?:boolean}).standalone===true;
  const [showCompanion,setShowCompanion]=useState(!installed||!!initialRoomCode);
  const companionVisible=showCompanion&&!openingPhase;
  const [rightTab, setRightTab] = useState<'qr' | 'room'>(initialRoomCode ? 'room' : 'qr');
  useAppBackLayer(true,20,()=>{
    if(showPrimaryRecovery){if(!signingIn){setShowPrimaryRecovery(false);setConfirmPrimaryRecovery(false);setRecoveryPassword('');}return true;}
    if(showCompanion&&rightTab==='room'){setRightTab('qr');return true;}
    if(installed&&showCompanion){setShowCompanion(false);return true;}
    return false;
  });
  const androidApkUrl = '/downloads.html#android';
  const iosInstallUrl = import.meta.env.VITE_IOS_INSTALL_URL?.trim() || '/downloads.html#ios';
  const [guestName, setGuestName] = useState('');
  const [roomInput, setRoomInput] = useState(initialRoomCode || '');

  // QR Login State (kept strictly in component memory, never persisted to localStorage)
  const [qrStatus, setQrStatus] = useState<QrPairingStatus>('loading');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrPayloadText, setQrPayloadText] = useState('');
  const [qrError, setQrError] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(90);
  const [copiedPayload, setCopiedPayload] = useState(false);

  const pairingSessionRef = useRef<{
    pairingId: string;
    browserBindToken: string;
    expiresAt: number;
    pcIdentity: DeviceIdentityBundle;
    deviceName: string;
    browser: string;
    claimed: boolean;
  } | null>(null);
  const pairingWsRef = useRef<WebSocket | null>(null);
  const pairingGeneration = useRef(0);
  const pollingSession = useRef<string | null>(null);
  const pollNowRef = useRef<() => Promise<void>>(async () => {});
  const onPairedRef = useRef(onPcPaired);
  onPairedRef.current = onPcPaired;

  const initQrPairing = useCallback(async () => {
    const generation = ++pairingGeneration.current;
    pairingSessionRef.current = null;
    setQrPayloadText('');
    if (pairingWsRef.current) {
      pairingWsRef.current.close();
      pairingWsRef.current = null;
    }

    setQrStatus('loading');
    setQrError('');
    setQrDataUrl('');
    setSecondsLeft(90);

    try {
      const pcIdentity = await createEphemeralPcDeviceIdentity();
      const info = detectClientDeviceInfo();

      const resp = await fetch('/api/pairing/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pcDeviceId: pcIdentity.deviceId,
          deviceName: info.deviceName,
          deviceType: info.deviceType,
          browser: info.browser,
          approxLocation: info.approxLocation,
          pcEcdhPub: pcIdentity.ecdhPub,
          pcSignPub: pcIdentity.identitySignPub,
          pcFingerprint: pcIdentity.keyFingerprint,
        }),
      });

      const data = (await resp.json()) as {
        pairingId?: string;
        browserBindToken?: string;
        expiresAt?: number;
        qrPayload?: string;
        error?: string;
      };

      if (generation !== pairingGeneration.current) return;
      if (!resp.ok || !data.pairingId || !data.browserBindToken || !data.qrPayload || !data.expiresAt) {
        setQrStatus('error');
        setQrError(data.error || 'Could not initialize QR pairing.');
        return;
      }

      const QRCode = (await import('qrcode')).default;
      const dataUrl = await QRCode.toDataURL(data.qrPayload, {
        width: 220,
        margin: 1,
        color: { dark: '#0B141A', light: '#FFFFFF' },
      });

      if (generation !== pairingGeneration.current) return;
      pairingSessionRef.current = {
        pairingId: data.pairingId,
        browserBindToken: data.browserBindToken,
        expiresAt: data.expiresAt,
        pcIdentity,
        deviceName: info.deviceName,
        browser: info.browser,
        claimed: false,
      };

      setQrPayloadText(data.qrPayload);
      setQrDataUrl(dataUrl);
      setSecondsLeft(Math.max(1, Math.ceil((data.expiresAt - Date.now()) / 1000)));
      setQrStatus('pending');

      // Open WebSocket listener for instant phone scan/approval notifications
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      pairingWsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'pairing:subscribe',
            pairingId: data.pairingId,
            browserBindToken: data.browserBindToken,
          })
        );
      };

      ws.onmessage = (ev) => {
        if (generation !== pairingGeneration.current) return;
        try {
          const msg = JSON.parse(ev.data as string) as { type?: string; pairingId?: string };
          if (msg.pairingId !== data.pairingId) return;
          if (msg.type === 'pairing:scanned') {
            setQrStatus((prev) => (prev === 'pending' ? 'scanned' : prev));
          } else if (msg.type === 'pairing:rejected') {
            setQrStatus('rejected');
          } else if (msg.type === 'pairing:approved') {
            void pollNowRef.current();
          }
        } catch {
          // Ignore malformed WS message
        }
      };
    } catch {
      if (generation !== pairingGeneration.current) return;
      setQrStatus('error');
      setQrError('Network error while generating QR login code.');
    }
  }, []);

  const pollPairingNow = useCallback(async () => {
    const sess = pairingSessionRef.current;
    if (!sess || sess.claimed || pollingSession.current === sess.pairingId) return;
    pollingSession.current = sess.pairingId;

    try {
      const resp = await fetch(`/api/pairing/poll?pid=${encodeURIComponent(sess.pairingId)}`, {
        headers: {
          'X-Paksap-Bind': sess.browserBindToken,
        },
      });

      if (pairingSessionRef.current !== sess) return;
      if (resp.status === 410 || resp.status === 404) {
        setQrStatus('expired');
        return;
      }
      if (!resp.ok) return;

      const data = (await resp.json()) as {
        status?: string;
        pcSessionToken?: string;
        sessionExpiresAt?: number;
        uid?: string;
        deviceId?: string;
        wrappedKeyBundle?: string;
        encryptedSnapshot?: string;
        mobileEcdhPub?: string;
        mobileSignPub?: string;
        mobileProfile?: Record<string, unknown>;
      };

      if (pairingSessionRef.current !== sess) return;
      if (data.status === 'expired') {
        setQrStatus('expired');
      } else if (data.status === 'rejected') {
        setQrStatus('rejected');
      } else if (data.status === 'scanned') {
        setQrStatus('scanned');
      } else if (
        data.status === 'approved' &&
        data.pcSessionToken &&
        data.uid &&
        data.deviceId &&
        data.wrappedKeyBundle &&
        data.mobileEcdhPub &&
        data.mobileSignPub
      ) {
        sess.claimed = true;
        setQrStatus('approved');
        if (pairingWsRef.current) {
          pairingWsRef.current.close();
          pairingWsRef.current = null;
        }
        await onPairedRef.current(
          {
            pairingId: sess.pairingId,
            pcSessionToken: data.pcSessionToken,
            sessionExpiresAt: data.sessionExpiresAt || Date.now() + 3_600_000,
            uid: data.uid,
            deviceId: data.deviceId,
            wrappedKeyBundle: data.wrappedKeyBundle,
            encryptedSnapshot: data.encryptedSnapshot || '',
            mobileEcdhPub: data.mobileEcdhPub,
            mobileSignPub: data.mobileSignPub,
            mobileProfile: data.mobileProfile,
          },
          sess.pcIdentity,
          { deviceName: sess.deviceName, browser: sess.browser }
        );
      }
    } catch {
      if (pairingSessionRef.current === sess && sess.claimed) {
        setQrError('Unable to finish linking. Generate a new QR code and try again.');
        setQrStatus('error');
      }
    } finally {
      if (pollingSession.current === sess.pairingId) pollingSession.current = null;
    }
  }, []);
  pollNowRef.current = pollPairingNow;

  useEffect(() => {
    if (companionVisible && rightTab === 'qr') {
      void initQrPairing();
    }
    return () => {
      ++pairingGeneration.current;
      pairingSessionRef.current = null;
      if (pairingWsRef.current) {
        pairingWsRef.current.close();
        pairingWsRef.current = null;
      }
    };
  }, [rightTab, initQrPairing,companionVisible]);

  useEffect(() => {
    if (!companionVisible||rightTab !== 'qr') return;
    if (qrStatus !== 'pending' && qrStatus !== 'scanned') return;

    const countdownTimer = window.setInterval(() => {
      const sess = pairingSessionRef.current;
      if (!sess) return;
      const remaining = Math.max(0, Math.ceil((sess.expiresAt - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining <= 0) {
        setQrStatus('expired');
      }
    }, 1000);

    const pollTimer = window.setInterval(() => {
      void pollPairingNow();
    }, 2000);

    return () => {
      window.clearInterval(countdownTimer);
      window.clearInterval(pollTimer);
    };
  }, [rightTab, qrStatus, pollPairingNow,companionVisible]);

  const handleRoomJoin = (mediaType: 'audio' | 'video') => {
    const cleanRoom = roomInput.trim().replace(/[^a-zA-Z0-9_\-]/g, '');
    if (!cleanRoom) return;
    onJoinDirectRoom(cleanRoom, guestName.trim() || 'Guest Device', mediaType);
  };

  const handleCopyPayload = async () => {
    if (!qrPayloadText) return;
    try {
      await navigator.clipboard.writeText(qrPayloadText);
      setCopiedPayload(true);
      setTimeout(() => setCopiedPayload(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const formattedCountdown = `${Math.floor(secondsLeft / 60)
    .toString()
    .padStart(2, '0')}:${(secondsLeft % 60).toString().padStart(2, '0')}`;

  return (
    <div className="min-h-dvh bg-[#0B141A] text-[#E9EDEF] flex flex-col" data-installed-shell={installed?"true":"false"}>
      {/* Top Bar Contract: 3 zones */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 lg:px-10 py-4 border-b border-[#2A3942] bg-[#111B21]">
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <img src="/paksap-icon-192.png" alt="PAKSAP logo" className="w-12 h-12 object-contain shrink-0 paksap-brand-mark" />
          <span className="text-lg font-bold tracking-tight text-[#E9EDEF] font-display">
            Paksap
          </span>
        </div>

        {!installed&&<nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#8696A0]">
          <a href="#crypto" className="hover:text-[#E9EDEF] transition-colors whitespace-nowrap shrink-0">
            Encryption
          </a>
          <a href="#calls" className="hover:text-[#E9EDEF] transition-colors whitespace-nowrap shrink-0">
            Voice & Video
          </a>
          <a href="#privacy" className="hover:text-[#E9EDEF] transition-colors whitespace-nowrap shrink-0">
            Linked Devices
          </a>
        </nav>}

        <div className="flex flex-wrap items-center gap-2">{!installed&&<a href="/downloads.html" className="px-3 py-2 rounded-lg text-sm font-semibold text-[#42dbc0] border border-[#34505b]">Downloads</a>}<button onClick={()=>setShowBackup('restore')} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold text-[#42dbc0] border border-[#34505b]"><CloudDownload size={16}/> Restore backup</button><button
          onClick={() => accountUser?document.getElementById('account-logins')?.scrollIntoView({behavior:'smooth'}): onSignInOwned ? document.getElementById('paksap-account-form')?.scrollIntoView({behavior:'smooth'}) : void onSignInGoogle()}
          disabled={signingIn}
          className="px-4 py-2 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
        >
          {accountUser?'Manage logins':signingIn ? 'Connecting...' : 'Sign In'}
        </button></div>
      </header>
      {showBackup&&<BackupPanel ownerId={accountUser?.uid||recoveryOwnerId} initialMode={showBackup} onClose={()=>setShowBackup(null)}/>}

      <main className={`flex-1 min-w-0 w-full mx-auto px-3 sm:px-6 py-8 grid grid-cols-1 gap-8 items-start ${installed?(companionVisible?"max-w-5xl lg:grid-cols-12":"max-w-lg"):"max-w-6xl lg:py-14 lg:grid-cols-12"}`}>
        {/* Left Hero Column */}
        <div className={`min-w-0 flex flex-col justify-between space-y-8 ${!installed||companionVisible?"lg:col-span-7":""}`}>
          <div className="space-y-5">
            {!installed&&<div className="flex flex-wrap items-center gap-2 text-xs text-[#00A884] font-medium">
              <Lock className="w-3.5 h-3.5" />
              <span>Private messages</span>
              <span aria-hidden="true">·</span>
              <span>Secure calls</span>

            </div>}

            <h1 className="text-3xl lg:text-5xl font-bold tracking-tight text-[#E9EDEF] leading-tight text-balance">
              {installed?"Welcome to PAKSAP":"Private video calls, voice calls, and messaging locked on your device."}
            </h1>

            <p className="text-base text-[#8696A0] max-w-xl leading-relaxed">
              {onSignInOwned ? 'Sign in with a Paksap account. Link your other devices with a one-time QR code.' : 'Sign in with Google on a phone or desktop, or approve a one-time QR code from an authenticated device.'}
            </p>

            {!installed&&<div className="flex flex-wrap gap-2 text-sm"><a href={androidApkUrl} className="inline-flex items-center gap-2 rounded-lg px-3 py-2 bg-[#202C33] border border-[#34505b] text-[#59e1c4] font-semibold"><Smartphone size={16}/> Get Android app</a><a href={iosInstallUrl} className="inline-flex items-center gap-2 rounded-lg px-3 py-2 bg-[#202C33] border border-[#34505b] text-[#59e1c4] font-semibold"><Smartphone size={16}/> iPhone / iPad</a><a href="/downloads.html" className="inline-flex items-center gap-2 rounded-lg px-3 py-2 bg-[#202C33] border border-[#34505b] text-[#59e1c4] font-semibold"><Monitor size={16}/> PC apps</a></div>}
            {openingPhase&&<AuthConnectionStatus key={openingPhase} phase={openingPhase} onRetry={()=>window.location.reload()}/>}
            {authError&&<div role="alert" className="flex gap-2 p-3 rounded-lg border border-[#ff8181]/50 bg-[#3A2024] text-[#ffb8b8] text-sm break-words"><XCircle size={19} className="shrink-0 mt-0.5"/><div className="min-w-0"><p className="font-semibold">{accountUser?"Account signed in":"Unable to continue"}</p><p>{authError}</p>{recoveryOwnerId&&<div className="mt-3 flex flex-wrap gap-2"><button className="px-3 py-2 rounded bg-[#00A884] text-[#0B141A] font-semibold" onClick={()=>setShowBackup('backup')}>Back up local data</button><button className="px-3 py-2 rounded border border-[#ff8181]/50" onClick={()=>setShowBackup('restore')}>Restore chat history</button></div>}<button className="mt-2 mr-3 underline" onClick={()=>window.location.reload()}>Retry connection</button>{onRecoverySignOut&&<button className="mt-2 underline" onClick={()=>void onRecoverySignOut()}>Sign out without deleting device data</button>}</div></div>}
            {accountUser&&onRecoverPrimary&&<section className="rounded-xl p-4 border border-[#34505b] bg-[#111B21] space-y-3" aria-label="Activate this browser">
              <h2 className="font-semibold text-[#E9EDEF]">Use PAKSAP in this browser</h2>
              {!showPrimaryRecovery?<><p className="text-sm text-[#AEBAC1]">Don't have the original device or backup? You can activate this browser as your primary device.</p><button type="button" className="px-4 py-3 rounded-lg bg-[#00A884] text-[#0B141A] font-semibold w-full sm:w-auto" onClick={()=>setShowPrimaryRecovery(true)}>Activate this browser</button></>:<>
                <p className="text-sm text-[#ffce9c]">This changes your account's encryption keys and signs out your other account logins and QR-linked devices. Your PAKSAP ID stays the same. Old chats remain on their original devices; they do not automatically transfer. Contacts may need to verify your new safety code.</p>
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmPrimaryRecovery} onChange={e=>setConfirmPrimaryRecovery(e.target.checked)} className="mt-1"/>I understand and want to activate this browser instead of restoring the original keys.</label>
                {accountUser.signInMethod==='password'&&<label className="block text-sm">Confirm your PAKSAP passphrase<input type="password" autoComplete="current-password" className="w-full mt-1 p-3 rounded-lg bg-[#0B141A] border border-[#34505b]" value={recoveryPassword} onChange={e=>setRecoveryPassword(e.target.value)}/></label>}
                <div className="flex flex-wrap gap-2"><button disabled={signingIn||!confirmPrimaryRecovery||(accountUser.signInMethod==='password'&&!recoveryPassword)||(embedded&&accountUser.signInMethod==='google')} className="px-4 py-3 rounded-lg bg-[#00A884] text-[#0B141A] font-semibold disabled:opacity-40" onClick={()=>void onRecoverPrimary(recoveryPassword)}>{signingIn?'Verifying…':accountUser.signInMethod==='google'?'Verify with Google and activate':'Verify and activate'}</button><button disabled={signingIn} className="px-4 py-3 border border-[#34505b] rounded-lg" onClick={()=>{setShowPrimaryRecovery(false);setConfirmPrimaryRecovery(false);setRecoveryPassword('');}}>Cancel</button></div>
              </>}
            </section>}
            {accountUser&&!openingPhase&&<AccountSessions key={accountUser.uid} user={accountUser}/>}
            {!accountUser&&onSignInOwned&&<AccountForm onSubmit={onSignInOwned} busy={signingIn}/>}
            {!accountUser && legacyGoogle && !embedded && (
              <div className="flex flex-wrap items-center gap-4 pt-2">
                <button onClick={() => void onSignInGoogle()} disabled={signingIn} className="inline-flex items-center gap-2.5 px-6 py-3 bg-[#202C33] border border-[#2A3942] text-[#E9EDEF] font-semibold text-sm rounded-lg hover:bg-[#2A3942] disabled:opacity-60">
                  <KeyRound className="w-4 h-4" />{signingIn ? 'Connecting…' : 'Continue with Google'}<ArrowRight className="w-4 h-4" />
                </button>
                {onSignInOwned && <><p className="text-xs text-[#AEBAC1]">Choose your Google account to continue.</p><button disabled={signingIn} onClick={()=>void onSignInGoogle(true)} className="text-xs text-[#8696A0] underline">Open older Google account data</button></>}
              </div>
            )}
            {!legacyGoogle&&<p className="text-sm text-[#AEBAC1]">Google sign-in is unavailable for this deployment. Create or sign in to your PAKSAP account instead.</p>}
            {legacyGoogle && embedded && <p className="text-xs text-[#AEBAC1]">Google sign-in is not available inside this installed app. Create a PAKSAP username and passphrase above, or link this device by QR from a signed-in browser. To use your Google account, open PAKSAP in your regular browser.</p>}

            {!installed&&<><div className="grid sm:grid-cols-2 gap-3 pt-2">
              <div className="rounded-xl border border-[#2A3942] bg-[#111B21] p-4 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#E9EDEF]">
                  <Smartphone className="w-4 h-4 text-[#00A884]" />
                  Android app
                </div>
                {androidApkUrl ? (
                  <a
                    href={androidApkUrl}
                    className="inline-flex text-xs font-semibold text-[#00A884] hover:text-[#06CF9C]"

                  >
                    Download APK or install
                  </a>
                ) : (
                  <p className="text-xs text-[#8696A0]">APK release link will appear here when a signed build is published.</p>
                )}
              </div>
              <div className="rounded-xl border border-[#2A3942] bg-[#111B21] p-4 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#E9EDEF]">
                  <Smartphone className="w-4 h-4 text-[#00A884]" />
                  iPhone and iPad
                </div>
                {iosInstallUrl ? (
                  <a
                    href={iosInstallUrl}
                    className="inline-flex text-xs font-semibold text-[#00A884] hover:text-[#06CF9C]"

                  >
                    Install from Safari
                  </a>
                ) : (
                  <p className="text-xs text-[#8696A0]">Open this site in Safari, tap Share, then choose Add to Home Screen.</p>
                )}
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-3"><div className="rounded-xl border border-[#2A3942] bg-[#111B21] p-4 space-y-2"><div className="flex items-center gap-2 font-semibold text-sm"><Monitor size={16} className="text-[#00A884]"/> Windows PC</div><a className="text-xs font-semibold text-[#42dbc0]" href="https://github.com/hamidalieducator/p/releases/download/downloads/paksap-windows.zip">Download desktop app</a></div><div className="rounded-xl border border-[#2A3942] bg-[#111B21] p-4 space-y-2"><div className="flex items-center gap-2 font-semibold text-sm"><Monitor size={16} className="text-[#00A884]"/> Mac & Linux</div><a className="text-xs font-semibold text-[#42dbc0]" href="/downloads.html#desktop">Install web app</a></div></div>
            <a href="/downloads.html" className="inline-flex items-center gap-2 text-sm text-[#00A884] font-semibold hover:text-[#06CF9C]">All downloads · Android, Windows, iPhone, Mac, Linux and web <ArrowRight className="w-4 h-4" /></a></>}
            {installed&&<button disabled={Boolean(openingPhase)} onClick={()=>setShowCompanion(v=>!v)} className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-lg bg-[#202C33] border border-[#34505b] text-sm font-semibold text-[#59e1c4]"><QrCode size={18}/>{showCompanion?"Hide device linking":"Link this device or join a room"}</button>}


          </div>

          {/* Feature Architecture Strip */}
          {!installed&&<div id="crypto" className="grid sm:grid-cols-3 gap-6 pt-6 border-t border-[#2A3942]">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#E9EDEF]">
                <ShieldCheck className="w-4 h-4 text-[#00A884]" />
                <span>Device-local Keys</span>
              </div>
              <p className="text-xs text-[#8696A0] leading-relaxed">
                Private keys stay on your device unless you create an encrypted backup or approve a protected QR device link.
              </p>
            </div>
            <div id="calls" className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#E9EDEF]">
                <Video className="w-4 h-4 text-[#00A884]" />
                <span>Encrypted Media</span>
              </div>
              <p className="text-xs text-[#8696A0] leading-relaxed">
                WebRTC DTLS-SRTP media encryption with ephemeral ECDH call verification codes.
              </p>
            </div>
            <div id="privacy" className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#E9EDEF]">
                <Smartphone className="w-4 h-4 text-[#00A884]" />
                <span>Linked Devices</span>
              </div>
              <p className="text-xs text-[#8696A0] leading-relaxed">
                Remove linked PC access from your authenticated account.
              </p>
            </div>
          </div>}
        </div>

        {/* Right Card: Link with Phone (QR) OR Join Encrypted Room */}
        {companionVisible&&<div className="lg:col-span-5 min-w-0 flex flex-col bg-[#111B21] border border-[#2A3942] rounded-xl overflow-hidden">
          <div className="grid grid-cols-2 border-b border-[#2A3942] bg-[#202C33]">
            <button
              onClick={() => setRightTab('qr')}
              className={`py-3.5 px-4 text-xs font-semibold flex items-center justify-center gap-2 transition-colors border-b-2 ${
                rightTab === 'qr'
                  ? 'border-[#00A884] text-[#E9EDEF] bg-[#111B21]'
                  : 'border-transparent text-[#8696A0] hover:text-[#E9EDEF]'
              }`}
            >
              <QrCode className="w-4 h-4 text-[#00A884]" />
              Link with Phone (QR)
            </button>
            <button
              onClick={() => setRightTab('room')}
              className={`py-3.5 px-4 text-xs font-semibold flex items-center justify-center gap-2 transition-colors border-b-2 ${
                rightTab === 'room'
                  ? 'border-[#00A884] text-[#E9EDEF] bg-[#111B21]'
                  : 'border-transparent text-[#8696A0] hover:text-[#E9EDEF]'
              }`}
            >
              <Video className="w-4 h-4 text-[#00A884]" />
              Direct Room Call
            </button>
          </div>

          {rightTab === 'qr' ? (
            <div className="p-6 flex-1 flex flex-col justify-between space-y-5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-[#E9EDEF]">
                    {installed?"Link this device":"Log in to PAKSAP on PC"}
                  </h2>
                  {(qrStatus === 'pending' || qrStatus === 'scanned') && (
                    <span className="font-mono text-xs text-[#00A884] tabular-nums">
                      Expires {formattedCountdown}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#8696A0] leading-relaxed">
                  Open Paksap on your phone, go to{' '}
                  <span className="text-[#E9EDEF] font-medium">Settings → Linked Devices → Link a Device</span>,
                  and scan this code.
                </p>
              </div>

              {/* QR Viewport */}
              <div className="flex flex-col items-center justify-center py-2">
                <div className="relative w-56 h-56 bg-white rounded-xl p-3 flex items-center justify-center shadow-lg">
                  {qrStatus === 'loading' && (
                    <div className="w-full h-full bg-slate-100 rounded-lg animate-pulse flex items-center justify-center text-xs text-slate-500">
                      Generating keys...
                    </div>
                  )}

                  {qrDataUrl && (qrStatus === 'pending' || qrStatus === 'scanned') && (
                    <img
                      src={qrDataUrl}
                      alt="Paksap PC Pairing QR Code"
                      className="w-full h-full object-contain"
                    />
                  )}

                  {qrStatus === 'scanned' && (
                    <div className="absolute inset-0 bg-[#0B141A]/80 backdrop-blur-[2px] rounded-xl flex flex-col items-center justify-center p-4 text-center space-y-2">
                      <Smartphone className="w-7 h-7 text-[#00A884] animate-pulse" />
                      <p className="text-xs font-semibold text-[#E9EDEF]">
                        Code scanned on phone
                      </p>
                      <p className="text-[11px] text-[#8696A0]">
                        Tap Approve Login on your phone to continue
                      </p>
                    </div>
                  )}

                  {qrStatus === 'approved' && (
                    <div className="absolute inset-0 bg-[#0B141A]/90 rounded-xl flex flex-col items-center justify-center p-4 text-center space-y-2">
                      <CheckCircle2 className="w-8 h-8 text-[#00A884]" />
                      <p className="text-xs font-semibold text-[#E9EDEF]">
                        Approved! Unlocking workspace...
                      </p>
                    </div>
                  )}

                  {(qrStatus === 'expired' || qrStatus === 'rejected' || qrStatus === 'error') && (
                    <div className="absolute inset-0 bg-[#0B141A]/90 rounded-xl flex flex-col items-center justify-center p-4 text-center space-y-3">
                      {qrStatus === 'rejected' ? (
                        <XCircle className="w-7 h-7 text-[#EA4335]" />
                      ) : (
                        <RefreshCw className="w-7 h-7 text-[#8696A0]" />
                      )}
                      <p className="text-xs font-medium text-[#E9EDEF]">
                        {qrStatus === 'rejected'
                          ? 'Pairing rejected on phone'
                          : qrStatus === 'error'
                          ? qrError || 'Connection error'
                          : 'QR code expired'}
                      </p>
                      <button
                        onClick={() => void initQrPairing()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C]"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Refresh QR Code
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Status Footer & Optional Payload Copy */}
              <div className="space-y-3 pt-2 border-t border-[#2A3942]">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#8696A0]">
                    {qrStatus === 'pending'
                      ? 'Waiting for mobile scan...'
                      : qrStatus === 'scanned'
                      ? 'Waiting for approval on mobile...'
                      : qrStatus === 'approved'
                      ? 'Authenticated via Linked Devices'
                      : qrStatus === 'rejected'
                      ? 'Request declined on mobile'
                      : qrStatus === 'expired'
                      ? 'Code expired after 90 seconds'
                      : 'Preparing secure session'}
                  </span>
                  {qrPayloadText && (qrStatus === 'pending' || qrStatus === 'scanned') && (
                    <button
                      type="button"
                      onClick={() => void handleCopyPayload()}
                      className="inline-flex items-center gap-1 text-[11px] text-[#00A884] hover:underline whitespace-nowrap"
                    >
                      {copiedPayload ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedPayload ? 'Copied' : 'Copy Code'}
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-[#8696A0] leading-relaxed">
                  No passwords, private keys or session tokens are embedded in this QR code.
                </p>
              </div>
            </div>
          ) : (
            <div className="p-6 flex-1 flex flex-col justify-between space-y-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#E9EDEF]">Join an Encrypted Room</h2>
                <p className="text-xs text-[#8696A0] leading-relaxed">
                  Have a Paksap room invite code? Enter it below to start an instant end-to-end
                  encrypted voice or video call from any browser.
                </p>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs text-[#8696A0] mb-1">Your Display Name</label>
                  <input
                    type="text"
                    maxLength={40}
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    placeholder="e.g., Hamid"
                    className="w-full px-3.5 py-2.5 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#8696A0] mb-1">Room Code</label>
                  <input
                    type="text"
                    maxLength={32}
                    value={roomInput}
                    onChange={(e) => setRoomInput(e.target.value)}
                    placeholder="e.g., PK-ROOM-7492"
                    className="w-full px-3.5 py-2.5 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm font-mono text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <button
                  onClick={() => handleRoomJoin('audio')}
                  disabled={!roomInput.trim()}
                  className="flex items-center justify-center gap-2 py-2.5 px-3 bg-[#202C33] border border-[#2A3942] text-[#E9EDEF] text-xs font-semibold rounded-lg hover:bg-[#2A3942] disabled:opacity-40 transition-colors whitespace-nowrap"
                >
                  <PhoneCall className="w-3.5 h-3.5 text-[#00A884]" />
                  Voice Call
                </button>
                <button
                  onClick={() => handleRoomJoin('video')}
                  disabled={!roomInput.trim()}
                  className="flex items-center justify-center gap-2 py-2.5 px-3 bg-[#00A884] text-[#0B141A] text-xs font-semibold rounded-lg hover:bg-[#06CF9C] disabled:opacity-40 transition-colors whitespace-nowrap"
                >
                  <Video className="w-3.5 h-3.5" />
                  Video Call
                </button>
              </div>
            </div>
          )}
        </div>}
      </main>
    </div>
  );
};
