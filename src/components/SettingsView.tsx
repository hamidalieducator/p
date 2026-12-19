import {MonogramAvatar} from './MonogramAvatar';
import {ChatWallpaperSettings} from './ChatWallpaperSettings';
import {AppDownloads} from './AppDownloads';
import type {ThemePreference} from '../services/themePreference';
import React, { useEffect, useRef, useState } from 'react';
import {
  Shield,
  Lock,
  Ban,
  KeyRound,
  Copy,
  Check,
  RefreshCw,
  LogOut,
  EyeOff,
  PhoneOff,
  Clock,
  CloudUpload, Camera, ImagePlus, Trash2, UserCircle,
} from './PaksapIcons';
import {
  BlockedEntry,
  CallPrivacyScope,
  DISAPPEARING_OPTIONS,
  LinkedDeviceInfo,
  PrivacyScope,
  UserPrivateSettings,
  UserPublicProfile,
} from '../types/paksap';
import { hashPin } from '../crypto/paksapCrypto';
import { LinkedDevicesSection } from './LinkedDevicesSection';
import {BackupPanel} from './BackupPanel';
import {AccountSessions} from './AccountSessions';
import type {OwnedUser} from '../services/ownedAccountClient';
import {prepareProfilePicture,type ProfileMedia} from '../services/profileMedia';
import {DevicePermissionsPanel} from './DevicePermissionsPanel';

interface SettingsViewProps {
  profileFocus?:number;
  locationSettings?:React.ReactNode;
  businessSettings?:React.ReactNode;
  appearance:ThemePreference;
  wallpaperImage:string;
  wallpaperLoading:boolean;
  onWallpaperChange:(file?:File)=>Promise<void>;
  onAppearanceChange:(value:ThemePreference)=>void;
  profile: UserPublicProfile;
  privateSettings: UserPrivateSettings;
  blockedList: BlockedEntry[];
  linkedDevices: LinkedDeviceInfo[];
  isLinkedPcSession: boolean;
  pcSessionExpiresAt?: number | null;
  onOpenLinkScanner: () => void;
  onRevokeDevice: (deviceId: string) => Promise<void>;
  onPcLogout: () => Promise<void>;
  onUpdateProfileMedia:(updates:Partial<Pick<ProfileMedia,'photoUrl'|'coverUrl'|'shared'>>)=>Promise<{ok:boolean;error?:string}>;
  profileMediaShared:boolean;
  onUpdateProfile: (updates: { displayName: string; about: string }) => Promise<void>;
  onUpdatePrivacy: (updates: {
    privacyLastSeen: PrivacyScope;
    privacyPhoto: PrivacyScope;
    privacyAbout: PrivacyScope;
    privacyCalls: CallPrivacyScope;
    readReceipts: boolean;
  }) => Promise<void>;
  onUpdatePrivateSettings: (updates: Partial<UserPrivateSettings>) => Promise<void>;
  onUnblockUser: (blockedUid: string) => Promise<void>;
  firstPartyAccount?: boolean;
  accountUser?:OwnedUser;
  onRotateIdentityKeys: () => Promise<void>;
  onLockNow: () => void;
  onSignOut: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  profileFocus,locationSettings,businessSettings,
  appearance,onAppearanceChange,wallpaperImage,wallpaperLoading,onWallpaperChange,
  profile,
  privateSettings,
  blockedList,
  linkedDevices,
  isLinkedPcSession,
  pcSessionExpiresAt,
  onOpenLinkScanner,
  onRevokeDevice,
  onPcLogout,
  onUpdateProfile,onUpdateProfileMedia,profileMediaShared,
  onUpdatePrivacy,
  onUpdatePrivateSettings,
  onUnblockUser,
  firstPartyAccount=false,accountUser,
  onRotateIdentityKeys,
  onLockNow,
  onSignOut,
}) => {
  const myProfileRef=useRef<HTMLElement>(null);
  const openProfile=()=>{myProfileRef.current?.scrollIntoView({block:'start'});myProfileRef.current?.focus({preventScroll:true});};
  useEffect(()=>{if(profileFocus)openProfile();},[profileFocus]);
  const [backupMode,setBackupMode]=useState<'backup'|'restore'|null>(null);
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [about, setAbout] = useState(profile.about);
  const [savingProfile, setSavingProfile] = useState(false);
  const [photoBusy,setPhotoBusy]=useState(false);
  const savePhoto=async(kind:'photoUrl'|'coverUrl',file?:File)=>{
    setPhotoBusy(true);
    try{const data=file?await prepareProfilePicture(file,kind):'';const result=await onUpdateProfileMedia({[kind]:data});setStatusMessage(result.error||(result.ok?'Profile photo saved on this device.':'Could not save the photo.'));}catch(error){setStatusMessage(error instanceof Error?error.message:'Photo could not be prepared.');}finally{setPhotoBusy(false);}
  };
  const changeShared=async(shared:boolean)=>{setPhotoBusy(true);try{const r=await onUpdateProfileMedia({shared});setStatusMessage(r.error||(shared?'Profile photos queued for your contacts.':'Sharing disabled; removal updates queued.'));}finally{setPhotoBusy(false);}};

  const [copiedCode, setCopiedCode] = useState(false);

  const [newLockPin, setNewLockPin] = useState('');
  const [newTwoStepPin, setNewTwoStepPin] = useState('');
  const [rotatingKeys, setRotatingKeys] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) return;
    setSavingProfile(true);
    try {
      await onUpdateProfile({
        displayName: displayName.trim().slice(0, 64),
        about: about.trim().slice(0, 160),
      });
      setStatusMessage('Profile updated.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(profile.paksapCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSetAppLockPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4,12}$/.test(newLockPin.trim())) {setStatusMessage('Enter a PIN containing 4–12 digits.');return;}
    const hashed = await hashPin(newLockPin.trim(), profile.uid);
    await onUpdatePrivateSettings({
      appLockEnabled: true,
      appLockPinHash: hashed,
    });
    setNewLockPin('');
    setStatusMessage('App Screen Lock PIN enabled.');
  };

  const handleDisableAppLock = async () => {
    await onUpdatePrivateSettings({
      appLockEnabled: false,
      appLockPinHash: '',
    });
    setStatusMessage('App Screen Lock disabled.');
  };

  const handleSetTwoStepPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newTwoStepPin.trim().length < 6) return;
    const hashed = await hashPin(newTwoStepPin.trim(), `${profile.uid}-2sv`);
    await onUpdatePrivateSettings({
      twoStepEnabled: true,
      twoStepPinHash: hashed,
    });
    setNewTwoStepPin('');
    setStatusMessage('Two-step verification PIN saved.');
  };

  const handleRotateKeys = async () => {
    setRotatingKeys(true);
    try {
      await onRotateIdentityKeys();
      setStatusMessage('Device identity keypair rotated and published.');
    } finally {
      setRotatingKeys(false);
    }
  };

  return (
    <div className="paksap-settings-scroll flex-1 min-h-0 min-w-0 w-full bg-[#0B141A] px-3 pt-4 sm:px-6 sm:pt-6 lg:px-10 lg:pt-8">
      <div className="paksap-settings-content w-full min-w-0 max-w-3xl mx-auto space-y-6 sm:space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#2A3942] pb-5">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-[#E9EDEF] break-words">Privacy, Encryption & Account</h1>
            <p className="text-sm text-[#8696A0] mt-1">
              Manage your PAKSAP identity, privacy settings, backups and blocked contacts.
            </p>
          </div>
          <button type="button" onClick={openProfile} className="inline-flex min-h-11 items-center justify-center gap-2 px-4 py-2 border border-[#34505b] rounded-lg text-sm font-semibold"><UserCircle size={18}/> My Profile</button>
          <button
            onClick={() => void onSignOut()}
            className="inline-flex items-center gap-2 px-4 py-2 bg-[#202C33] border border-[#2A3942] text-[#E9EDEF] text-sm font-semibold rounded-lg hover:bg-[#2A3942] transition-colors whitespace-normal"
          >
            <LogOut className="w-3.5 h-3.5" />
            {isLinkedPcSession ? 'Log Out PC' : 'Sign Out'}
          </button>
        </div>

        <AppDownloads/>
        <section className="rounded-xl border border-[#2A3942] bg-[#111B21] p-4 sm:p-6 space-y-3">
          <h2 className="text-base font-semibold">Appearance</h2>
          <div className="grid grid-cols-3 gap-2" role="group" aria-label="App appearance">
            {(['system','light','dark'] as const).map(theme=><button type="button" key={theme} aria-pressed={appearance===theme} onClick={()=>onAppearanceChange(theme)} className={`min-h-12 px-2 rounded-xl border text-sm font-semibold capitalize ${appearance===theme?'bg-[#183C37] border-[#327B69] text-[#9AF0CF]':'bg-[#202C33] border-[#2A3942] text-[#E9EDEF]'}`}>{theme}</button>)}
          </div>
          <p className="text-sm text-[#AEBAC1]">Choose the appearance for this device.</p>
          <ChatWallpaperSettings image={wallpaperImage} loading={wallpaperLoading} onChange={onWallpaperChange}/>
        </section>
        <section className="rounded-xl border border-[#2A3942] bg-[#111B21] p-4 sm:p-6 space-y-3"><h2 className="text-base font-semibold">Your device, your data</h2><p className="text-sm text-[#AEBAC1]">Your account credentials, identity, chats, attachments, contacts and private settings stay on your device. Only the latest issued number is stored permanently by PAKSAP. Public routing information is temporary while connected. Keep an encrypted backup; there is no remote password or identity recovery.</p><div className="flex flex-wrap gap-2">{!isLinkedPcSession&&<><button onClick={()=>setBackupMode('backup')} className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#00A884] text-[#0B141A] font-semibold rounded-lg text-sm"><CloudUpload size={16}/> Back up data</button><button onClick={()=>setBackupMode('restore')} className="px-4 py-2.5 border border-[#34505b] rounded-lg text-sm font-semibold">Restore backup</button></>}</div>{isLinkedPcSession&&<p className="text-xs text-[#AEBAC1]">To restore your original account on this PC, sign out of the linked session and choose Restore backup on the sign-in screen.</p>}</section>
        <section className="rounded-xl border border-[#2A3942] bg-[#111B21] p-4 sm:p-6 space-y-3">
          <h2 className="text-base font-semibold">Message privacy</h2>
          <label className="flex items-center justify-between gap-3"><span className="min-w-0"><span className="block font-medium text-sm">Hide contact pictures by default</span><span className="block text-sm text-[#AEBAC1]">Private display preference on this device. Individual contact settings can override it.</span></span><input type="checkbox" className="w-5 h-5 accent-[#00A884] shrink-0" checked={privateSettings.hideContactPictures??false} onChange={e=>void onUpdatePrivateSettings({hideContactPictures:e.target.checked}).catch(()=>setStatusMessage('Could not save picture privacy.'))}/></label>
          <div className="flex items-center justify-between gap-3"><div className="min-w-0"><p className="text-sm font-medium">Block messages from unknown contacts</p><p className="text-sm text-[#AEBAC1]">When enabled, only people already in your contacts can send you new messages.</p></div><input type="checkbox" className="w-5 h-5 accent-[#00A884] shrink-0" checked={privateSettings.blockUnknownMessages??false} onChange={e=>void onUpdatePrivateSettings({blockUnknownMessages:e.target.checked}).catch(()=>setStatusMessage('Could not save the message privacy preference.'))}/></div>
        </section>
        <DevicePermissionsPanel/>
        {backupMode&&<BackupPanel ownerId={profile.uid} initialMode={backupMode} onClose={()=>setBackupMode(null)}/>}
        {statusMessage && (
          <div className="px-4 py-2.5 bg-[#00A884]/15 border border-[#00A884]/40 rounded-lg text-sm text-[#00A884] font-medium">
            {statusMessage}
          </div>
        )}

        {/* Section 1: Identity & Paksap Code */}
        <section ref={myProfileRef} tabIndex={-1} aria-label="My Profile" className="bg-[#111B21] border border-[#2A3942] rounded-xl p-4 sm:p-6 space-y-5 scroll-mt-4 outline-none">
          <h2 className="text-lg font-semibold">My Profile</h2>
          {profile.accountNumber&&<p className="text-sm text-[var(--ps-muted)]">Your permanent ID <strong className="font-mono text-[var(--ps-text)]">#{profile.accountNumber}</strong></p>}
          <div className="relative aspect-[3/1] max-h-52 bg-[#183C37] border border-[#34505b] overflow-hidden rounded-xl">
            {profile.coverUrl&&<img src={profile.coverUrl} alt="Your profile cover" className="w-full h-full object-cover"/>}

          </div>
          {!isLinkedPcSession&&<div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex min-h-11 items-center gap-2 px-4 bg-[#183C37] border border-[#327B69] text-[#9AF0CF] rounded-lg font-semibold text-sm cursor-pointer focus-within:ring-2 focus-within:ring-[#42dbc0]"><ImagePlus size={18}/>{profile.coverUrl?'Change cover photo':'Upload cover photo'}<input type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif" aria-label="Upload profile cover" disabled={photoBusy} className="sr-only" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void savePhoto('coverUrl',f);}}/></label>
            {profile.coverUrl&&<button type="button" disabled={photoBusy} onClick={()=>void savePhoto('coverUrl')} className="inline-flex min-h-11 items-center gap-2 px-3 border border-[#34505b] rounded-lg text-sm"><Trash2 size={16}/> Remove cover</button>}
          </div>}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-full bg-[#202C33] overflow-hidden flex items-center justify-center text-lg font-semibold text-[#E9EDEF]">
                {profile.photoUrl ? (
                  <img
                    src={profile.photoUrl}
                    alt={profile.displayName}
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <MonogramAvatar name={profile.displayName}/>
                )}
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#E9EDEF]">{profile.displayName}</h2>
                <div className="flex items-center gap-2 text-sm text-[#8696A0]">
                  <span className="font-mono text-[#00A884]">{profile.paksapCode}</span>
                </div>
              </div>
            </div>

            <button
              onClick={() => void handleCopyCode()}
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-[#202C33] border border-[#2A3942] text-sm font-medium text-[#E9EDEF] rounded-lg hover:bg-[#2A3942] transition-colors whitespace-normal"
            >
              {copiedCode ? <Check className="w-3.5 h-3.5 text-[#00A884]" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCode ? 'Copied Code' : 'Copy Paksap Code'}
            </button>
          </div>

          {!isLinkedPcSession&&<div className="flex flex-wrap items-center gap-2"><label className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#183C37] border border-[#327B69] text-[#9AF0CF] px-4 text-sm font-semibold cursor-pointer focus-within:ring-2 focus-within:ring-[#42dbc0]"><Camera size={18}/>{profile.photoUrl?'Change profile photo':'Upload profile photo'}<input type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif" className="sr-only" aria-label="Upload profile photo" disabled={photoBusy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void savePhoto('photoUrl',f);}}/></label>{profile.photoUrl&&<button type="button" onClick={()=>void savePhoto('photoUrl')} disabled={photoBusy} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 border border-[#34505b] text-sm"><Trash2 size={16}/> Remove photo</button>}
          <button type="button" disabled={photoBusy} onClick={()=>void changeShared(!profileMediaShared)} className="rounded-lg bg-[#183C37] px-3 py-2 text-sm text-[#9AF0CF] font-semibold">{profileMediaShared?'Stop sharing photos':'Share photos with contacts'}</button>{photoBusy&&<span className="text-sm text-[#AEBAC1]">Saving…</span>}
          <p className="w-full text-sm text-[#AEBAC1]">Photos stay on this device. Sharing sends an encrypted copy to your contacts when both devices connect.</p></div>}
          <form onSubmit={handleSaveProfile} className="grid sm:grid-cols-2 gap-4 pt-2 border-t border-[#2A3942]">
            <div>
              <label className="block text-sm text-[#8696A0] mb-1">Display Name</label>
              <input
                type="text"
                maxLength={64}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full px-3.5 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              />
            </div>
            <div>
              <label className="block text-sm text-[#8696A0] mb-1">About</label>
              <input
                type="text"
                maxLength={160}
                value={about}
                onChange={(e) => setAbout(e.target.value)}
                className="w-full px-3.5 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              />
            </div>
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={savingProfile}
                className="px-4 py-2 bg-[#00A884] text-[#0B141A] text-sm font-semibold rounded-lg hover:bg-[#06CF9C] transition-colors"
              >
                {savingProfile ? 'Saving...' : 'Save Profile'}
              </button>
            </div>
          </form>
          {businessSettings}
        </section>

        {accountUser&&<AccountSessions key={accountUser.uid} user={accountUser}/>}
        {/* Section 2: Linked Devices & QR Login */}
        <LinkedDevicesSection
          devices={linkedDevices}
          isLinkedPcSession={isLinkedPcSession}
          pcSessionExpiresAt={pcSessionExpiresAt}
          onOpenScanner={onOpenLinkScanner}
          onRevokeDevice={onRevokeDevice}
          onPcLogout={onPcLogout}
        />

        {locationSettings}
        {/* Section 3: Privacy rules */}
        <section className="bg-[#111B21] border border-[#2A3942] rounded-xl p-4 sm:p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <EyeOff className="w-4 h-4 text-[#00A884]" />
            <h2 className="text-base font-semibold text-[#E9EDEF]">Privacy Rules</h2>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm text-[#8696A0] mb-1.5">Last Seen & Online</label>
              <select
                value={profile.privacyLastSeen}
                onChange={(e) =>
                  void onUpdatePrivacy({
                    privacyLastSeen: e.target.value as PrivacyScope,
                    privacyPhoto: profile.privacyPhoto,
                    privacyAbout: profile.privacyAbout,
                    privacyCalls: profile.privacyCalls,
                    readReceipts: profile.readReceipts,
                  })
                }
                className="w-full px-3 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              >
                <option value="everyone">Everyone</option>
                <option value="contacts">My Contacts</option>
                <option value="nobody">Nobody</option>
              </select>
            </div>

            <div>
              <label className="block text-sm text-[#8696A0] mb-1.5">Profile Photo</label>
              <select
                value={profile.privacyPhoto}
                onChange={(e) =>
                  void onUpdatePrivacy({
                    privacyLastSeen: profile.privacyLastSeen,
                    privacyPhoto: e.target.value as PrivacyScope,
                    privacyAbout: profile.privacyAbout,
                    privacyCalls: profile.privacyCalls,
                    readReceipts: profile.readReceipts,
                  })
                }
                className="w-full px-3 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              >
                <option value="everyone">Everyone</option>
                <option value="contacts">My Contacts</option>
                <option value="nobody">Nobody</option>
              </select>
            </div>

            <div>
              <label className="block text-sm text-[#8696A0] mb-1.5">About Bio</label>
              <select
                value={profile.privacyAbout}
                onChange={(e) =>
                  void onUpdatePrivacy({
                    privacyLastSeen: profile.privacyLastSeen,
                    privacyPhoto: profile.privacyPhoto,
                    privacyAbout: e.target.value as PrivacyScope,
                    privacyCalls: profile.privacyCalls,
                    readReceipts: profile.readReceipts,
                  })
                }
                className="w-full px-3 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              >
                <option value="everyone">Everyone</option>
                <option value="contacts">My Contacts</option>
                <option value="nobody">Nobody</option>
              </select>
            </div>

            <div>
              <label className="block text-sm text-[#8696A0] mb-1.5">Voice & Video Calls</label>
              <select
                value={profile.privacyCalls}
                onChange={(e) =>
                  void onUpdatePrivacy({
                    privacyLastSeen: profile.privacyLastSeen,
                    privacyPhoto: profile.privacyPhoto,
                    privacyAbout: profile.privacyAbout,
                    privacyCalls: e.target.value as CallPrivacyScope,
                    readReceipts: profile.readReceipts,
                  })
                }
                className="w-full px-3 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              >
                <option value="everyone">Everyone</option>
                <option value="contacts">My Contacts Only</option>
                <option value="silence_unknown">Silence Unknown Callers</option>
              </select>
            </div>
          </div>

          <div className="pt-3 border-t border-[#2A3942] space-y-4">
            <label className="flex flex-wrap items-center justify-between gap-3 gap-4 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-[#E9EDEF]">Read Receipts</p>
                <p className="text-sm text-[#8696A0]">
                  If turned off, you will not send or receive blue double-check read receipts.
                </p>
              </div>
              <input
                type="checkbox"
                checked={profile.readReceipts}
                onChange={(e) =>
                  void onUpdatePrivacy({
                    privacyLastSeen: profile.privacyLastSeen,
                    privacyPhoto: profile.privacyPhoto,
                    privacyAbout: profile.privacyAbout,
                    privacyCalls: profile.privacyCalls,
                    readReceipts: e.target.checked,
                  })
                }
                className="w-4 h-4 accent-[#00A884]"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3 gap-4">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#8696A0]" />
                <div>
                  <p className="text-sm font-medium text-[#E9EDEF]">Default Disappearing Messages</p>
                  <p className="text-sm text-[#8696A0]">
                    Auto-expire encrypted messages in new chats after the selected timer.
                  </p>
                </div>
              </div>
              <select
                value={privateSettings.defaultDisappearingSeconds}
                onChange={(e) =>
                  void onUpdatePrivateSettings({
                    defaultDisappearingSeconds: Number(e.target.value),
                  })
                }
                className="px-3 py-1.5 bg-[#202C33] border border-[#2A3942] rounded-lg text-sm text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
              >
                {DISAPPEARING_OPTIONS.map((opt) => (
                  <option key={opt.seconds} value={opt.seconds}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        {/* Section 3: Cryptographic Keys & App Lock */}
        <section className="bg-[#111B21] border border-[#2A3942] rounded-xl p-4 sm:p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <Shield className="w-4 h-4 text-[#00A884]" />
            <h2 className="text-base font-semibold text-[#E9EDEF]">Encryption & Device Security</h2>
          </div>

          <div className="bg-[#0B141A] border border-[#2A3942] rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-sm text-[#8696A0]">Current Device Identity Key Fingerprint</p>
              <p className="font-mono text-sm text-[#E9EDEF] tracking-wider break-all">
                {profile.keyFingerprint}
              </p>
            </div>
            <button
              onClick={() => void handleRotateKeys()}
              disabled title="Identity rotation is unavailable until safe migration and recovery are verified"
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-[#202C33] border border-[#2A3942] text-sm font-medium text-[#E9EDEF] rounded-lg hover:bg-[#2A3942] transition-colors whitespace-normal"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${rotatingKeys ? 'animate-spin' : ''}`} />
              Rotate Identity Keys
            </button>
          </div>

          <label className="flex flex-wrap items-center justify-between gap-3 gap-4 cursor-pointer">
            <div>
              <p className="text-sm font-medium text-[#E9EDEF]">Show Security Notifications</p>
              <p className="text-sm text-[#8696A0]">
                Get notified inside a chat whenever a contact&apos;s security code changes.
              </p>
            </div>
            <input
              type="checkbox"
              checked={privateSettings.securityNotifications}
              onChange={(e) =>
                void onUpdatePrivateSettings({ securityNotifications: e.target.checked })
              }
              className="w-4 h-4 accent-[#00A884]"
            />
          </label>

          {/* App Lock PIN */}
          <div className="pt-4 border-t border-[#2A3942] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2 min-w-0">
                <Lock className="w-4 h-4 shrink-0 mt-0.5 text-[#8696A0]" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-[#E9EDEF]">App Screen Lock</p>
                  <p className="text-sm text-[#8696A0]">
                    {privateSettings.appLockEnabled
                      ? 'Enabled — require PIN to unlock Paksap.'
                      : 'Set a local PIN hashed with PBKDF2-SHA256.'}
                  </p>
                </div>
              </div>
              {privateSettings.appLockEnabled && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={onLockNow}
                    className="px-3 py-1.5 bg-[#00A884] text-[#0B141A] text-sm font-semibold rounded-lg hover:bg-[#06CF9C]"
                  >
                    Lock Now
                  </button>
                  <button
                    onClick={() => void handleDisableAppLock()}
                    className="px-3 py-1.5 bg-[#202C33] text-[#EA4335] text-sm font-semibold rounded-lg hover:bg-[#2A3942]"
                  >
                    Disable
                  </button>
                </div>
              )}
            </div>

            {!privateSettings.appLockEnabled && (
              <form onSubmit={handleSetAppLockPin} className="grid grid-cols-1 min-[480px]:grid-cols-[minmax(0,1fr)_auto] gap-3 w-full min-w-0">
                <input
                  type="password"
                  inputMode="numeric"
                  minLength={4}
                  maxLength={12}
                  value={newLockPin}
                  onChange={(e) => setNewLockPin(e.target.value.replace(/\D/g,'').slice(0,12))}
                  placeholder="Enter 4–12 digit Screen Lock PIN"
                  className="w-full min-w-0 px-3.5 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-base font-mono text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
                />
                <button
                  type="submit"
                  disabled={!/^\d{4,12}$/.test(newLockPin.trim())}
                  className="px-4 py-2 bg-[#202C33] border border-[#2A3942] text-sm font-semibold text-[#E9EDEF] rounded-lg hover:bg-[#2A3942] disabled:opacity-40 whitespace-normal"
                >
                  Enable Lock
                </button>
              </form>
            )}
          </div>

          {/* Two-Step Verification (legacy settings only) */}
          {!firstPartyAccount && <div className="pt-4 border-t border-[#2A3942] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#8696A0]" />
                <div>
                  <p className="text-sm font-medium text-[#E9EDEF]">Two-Step Verification</p>
                  <p className="text-sm text-[#8696A0]">
                    {privateSettings.twoStepEnabled
                      ? 'Active — 6-digit registration PIN configured.'
                      : 'Add an extra 6-digit registration PIN for account protection.'}
                  </p>
                </div>
              </div>
              {privateSettings.twoStepEnabled && (
                <button
                  onClick={() =>
                    void onUpdatePrivateSettings({ twoStepEnabled: false, twoStepPinHash: '' })
                  }
                  className="px-3 py-1.5 bg-[#202C33] text-[#EA4335] text-sm font-semibold rounded-lg hover:bg-[#2A3942]"
                >
                  Turn Off
                </button>
              )}
            </div>

            {!privateSettings.twoStepEnabled && (
              <form onSubmit={handleSetTwoStepPin} className="flex items-center gap-3">
                <input
                  type="password"
                  inputMode="numeric"
                  minLength={6}
                  maxLength={6}
                  value={newTwoStepPin}
                  onChange={(e) => setNewTwoStepPin(e.target.value)}
                  placeholder="Enter 6-digit PIN"
                  className="w-full min-w-0 px-3.5 py-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-base font-mono text-[#E9EDEF] placeholder:text-[#8696A0] focus:outline-none focus:border-[#00A884]"
                />
                <button
                  type="submit"
                  disabled={newTwoStepPin.trim().length < 6}
                  className="px-4 py-2 bg-[#202C33] border border-[#2A3942] text-sm font-semibold text-[#E9EDEF] rounded-lg hover:bg-[#2A3942] disabled:opacity-40 whitespace-normal"
                >
                  Enable 2FA
                </button>
              </form>
            )}
          </div>}
        </section>

        {/* Section 4: Blocked Contacts */}
        <section className="bg-[#111B21] border border-[#2A3942] rounded-xl p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Ban className="w-4 h-4 text-[#EA4335]" />
              <h2 className="text-base font-semibold text-[#E9EDEF]">Blocked Contacts</h2>
            </div>
            <span className="text-sm text-[#8696A0] font-mono tabular-nums">
              {blockedList.length} blocked
            </span>
          </div>

          {blockedList.length === 0 ? (
            <div className="py-6 text-center text-sm text-[#8696A0] border border-dashed border-[#2A3942] rounded-lg">
              No blocked contacts. Blocking a user prevents all calls, messages, and status visibility.
            </div>
          ) : (
            <div className="divide-y divide-[#2A3942]">
              {blockedList.map((entry) => (
                <div key={entry.blockedUid} className="py-3 flex flex-wrap items-center justify-between gap-3 gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#E9EDEF] break-words">
                      {entry.displayName}
                    </p>
                    <p className="text-sm text-[#8696A0] break-words">
                      {entry.reported ? 'Reported & Blocked' : 'Blocked'}
                      {entry.reason ? ` · ${entry.reason}` : ''}
                    </p>
                  </div>
                  <button
                    onClick={() => void onUnblockUser(entry.blockedUid)}
                    className="px-3 py-1.5 bg-[#202C33] border border-[#2A3942] text-sm font-medium text-[#E9EDEF] rounded-lg hover:bg-[#2A3942] transition-colors whitespace-normal"
                  >
                    Unblock
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-start gap-2.5 pt-2 text-sm text-[#8696A0]">
            <PhoneOff className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Blocked contacts cannot ring your device or deliver encrypted envelopes. Unblocking does
              not restore messages sent while blocked.
            </span>
          </div>
        </section>
      </div>
    </div>
  );
};
