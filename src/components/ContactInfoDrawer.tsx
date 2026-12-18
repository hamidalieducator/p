import {MonogramAvatar} from './MonogramAvatar';
import type {ContactPictureMode} from '../services/contactPictures';
import React,{useRef,useState} from 'react';
import {
  ArrowLeft, LogOut,
  PhoneCall,
  Video,
  Lock,
  BellOff,
  Bell,
  Clock,
  Ban,
  Flag,
  ShieldCheck,
  Trash2,Pin,Archive,MessageSquareDot,
} from './PaksapIcons';
import { ContactEntry, DISAPPEARING_OPTIONS } from '../types/paksap';

interface ContactInfoDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onExit?:()=>void;
  contact: ContactEntry;
  maskedPhotoUrl: string;
  maskedCoverUrl?:string;
  maskedAbout: string;
  isBlockedByMe: boolean;
  disappearingSeconds: number;
  onChangeDisappearing: (seconds: number) => void;
  onToggleMute: () => void;
  onTogglePin?:()=>void;
  onToggleArchive?:()=>void;
  onMarkUnread?:()=>void;
  onContactPicture?:(mode:ContactPictureMode,file?:File)=>Promise<{ok:boolean;message:string}>;
  onOpenSafetyCode: () => void;
  onStartVoiceCall: () => void;
  onStartVideoCall: () => void;
  onOpenBlockModal: (report: boolean) => void;
  onUnblock: () => void;
  onClearChat: () => void;
  onDeleteContact?: () => void;
  onMarkSpam?:()=>void;
  onDeclineMessages?:()=>void;
}

export const ContactInfoDrawer: React.FC<ContactInfoDrawerProps> = ({
  isOpen,
  onClose,onExit,
  contact,
  maskedPhotoUrl,maskedCoverUrl,
  maskedAbout,
  isBlockedByMe,
  disappearingSeconds,
  onChangeDisappearing,
  onToggleMute,onTogglePin,onToggleArchive,onMarkUnread,onContactPicture,
  onOpenSafetyCode,
  onStartVoiceCall,
  onStartVideoCall,
  onOpenBlockModal,
  onUnblock,
  onClearChat,
  onDeleteContact,onMarkSpam,onDeclineMessages,
}) => {
  const pictureInput=useRef<HTMLInputElement>(null);
  const [pictureBusy,setPictureBusy]=useState(false);
  const [pictureStatus,setPictureStatus]=useState<{ok:boolean;message:string}|null>(null);
  const changePicture=async(mode:ContactPictureMode,file?:File)=>{
    if(!onContactPicture||pictureBusy)return;
    setPictureBusy(true);setPictureStatus(null);
    try{setPictureStatus(await onContactPicture(mode,file));}
    catch{setPictureStatus({ok:false,message:'Could not update the contact picture.'});}
    finally{setPictureBusy(false);}
  };
  if (!isOpen) return null;

  return (
    <aside id="paksap-contact-info" aria-labelledby="paksap-contact-info-title" className="paksap-contact-drawer bg-[#111B21] border-l border-[#2A3942] flex flex-col h-full">
      <div className="paksap-contact-header shrink-0 z-10 flex items-center gap-2 px-3 py-2 bg-[#202C33] border-b border-[#2A3942]">
        <button
          data-paksap-action="back" onClick={onClose}
          aria-label="Close contact info"
          title="Back to chat"
          className="min-h-11 px-2 flex items-center gap-1.5 justify-center shrink-0 text-[#E9EDEF] rounded-lg hover:bg-[#2A3942]"
        >
          <ArrowLeft className="w-5 h-5 shrink-0" /><span className="text-sm font-semibold">Back</span>
        </button>
        <h2 id="paksap-contact-info-title" className="flex-1 min-w-0 truncate text-sm font-semibold text-[#E9EDEF]">Contact info</h2>
        {onExit&&<button type="button" title="Exit PAKSAP" data-paksap-action="exit" aria-label="Exit PAKSAP" onClick={onExit} className="min-h-11 min-w-11 flex items-center justify-center rounded-lg hover:bg-[#2A3942] text-[#E9EDEF]"><LogOut size={19}/></button>}
      </div>
      <div className="paksap-contact-body min-h-0 flex-1 overflow-y-auto overflow-x-hidden">

      {/* Avatar & Quick Call Actions */}
      <div className="p-4 sm:p-6 flex flex-col items-center text-center border-b border-[#2A3942] space-y-4">
        {maskedCoverUrl&&<img src={maskedCoverUrl} alt={contact.alias+' profile cover'} className="w-full aspect-[2.5/1] rounded-xl object-cover"/>}
        <div className="w-24 h-24 rounded-full bg-[#202C33] border border-[#2A3942] overflow-hidden flex items-center justify-center text-2xl font-semibold text-[#E9EDEF]">
          {maskedPhotoUrl ? (
            <img
              src={maskedPhotoUrl}
              alt={contact.alias}
              className="w-full h-full object-cover"
              referrerPolicy="no-referrer"
            />
          ) : (
            <MonogramAvatar name={contact.alias}/>
          )}
        </div>

        <div className="min-w-0 w-full [overflow-wrap:anywhere]">
          <h3 className="text-lg font-semibold text-[#E9EDEF]">{contact.alias}</h3>
          <p className="text-xs font-mono text-[#8696A0] mt-0.5">{contact.paksapCode}</p>
        </div>

        <div className="grid grid-cols-2 gap-2 w-full pt-1">
          <button
            data-paksap-action="call" onClick={onStartVoiceCall}
            disabled={isBlockedByMe||Boolean(contact.inbox)}
            className="min-w-0 min-h-11 flex items-center justify-center gap-1.5 py-2 px-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs font-semibold text-[#E9EDEF] hover:bg-[#2A3942] disabled:opacity-40 transition-colors"
          >
            <PhoneCall className="w-4 h-4 shrink-0 text-[#00A884]" />
            Voice Call
          </button>
          <button
            data-paksap-action="call" onClick={onStartVideoCall}
            disabled={isBlockedByMe||Boolean(contact.inbox)}
            className="min-w-0 min-h-11 flex items-center justify-center gap-1.5 py-2 px-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs font-semibold text-[#E9EDEF] hover:bg-[#2A3942] disabled:opacity-40 transition-colors"
          >
            <Video className="w-4 h-4 shrink-0 text-[#00A884]" />
            Video Call
          </button>
        </div>
      </div>

      {onContactPicture&&<section className="px-3 sm:px-5 py-3 border-b border-[#2A3942] space-y-2" aria-label="Contact picture settings"><h3 className="text-sm font-semibold">Contact picture</h3><p className="text-xs text-[#AEBAC1]">Only changes how this person appears on your device.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={pictureBusy} onClick={()=>void changePicture('hidden')} className="min-h-11 px-3 rounded-lg border border-[#34505b] text-sm disabled:opacity-50">Hide picture</button>
          <button type="button" disabled={pictureBusy} onClick={()=>void changePicture('original')} className="min-h-11 px-3 rounded-lg border border-[#34505b] text-sm disabled:opacity-50">Restore original</button>
          <button type="button" disabled={pictureBusy} onClick={()=>pictureInput.current?.click()} className="min-h-11 px-3 rounded-lg border border-[#34505b] text-sm disabled:opacity-50">Custom picture</button>
          <input ref={pictureInput} type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif" aria-label="Custom contact picture file" hidden onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void changePicture('custom',file);}}/>
          <button type="button" disabled={pictureBusy} onClick={()=>void changePicture('default')} className="min-h-11 px-3 rounded-lg border border-[#34505b] text-sm disabled:opacity-50">Use global preference</button>
        </div>
        {pictureBusy&&<p role="status" className="text-xs text-[#AEBAC1]">Updating picture…</p>}
        {pictureStatus&&<p role={pictureStatus.ok?'status':'alert'} className={'text-xs '+(pictureStatus.ok?'text-[#00A884]':'text-[#EA4335]')}>{pictureStatus.message}</p>}
      </section>}

      {/* About Section */}
      <div className="px-3 sm:px-5 py-4 border-b border-[#2A3942] space-y-1">
        <p className="text-xs text-[#8696A0]">About</p>
        <p className="text-sm text-[#E9EDEF] [overflow-wrap:anywhere]">
          {isBlockedByMe
            ? 'Hidden while blocked'
            : maskedAbout || 'Available for encrypted Paksap calls'}
        </p>
      </div>

      {/* Encryption & Privacy Controls */}
      <div className="divide-y divide-[#2A3942] border-b border-[#2A3942]">
        <button
          onClick={onOpenSafetyCode}
          className="w-full px-3 sm:px-5 py-4 flex items-start gap-3.5 text-left hover:bg-[#182229] transition-colors"
        >
          <Lock className="w-4 h-4 text-[#00A884] shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-[#E9EDEF]">Encryption</span>
              {contact.isVerified && (
                <span className="inline-flex items-center gap-1 text-xs text-[#00A884]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Verified
                </span>
              )}
            </div>
            <p className="text-xs text-[#8696A0] mt-0.5 leading-relaxed">
              Messages and calls are end-to-end encrypted. Tap to verify 60-digit security code.
            </p>
          </div>
        </button>

        <div className="px-3 sm:px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex items-center gap-3.5">
            <Clock className="w-4 h-4 text-[#8696A0] shrink-0" />
            <div>
              <p className="text-sm font-medium text-[#E9EDEF]">Disappearing messages</p>
              <p className="text-xs text-[#8696A0]">New messages disappear after the selected interval, or after reading and replying or leaving the chat.</p>
            </div>
          </div>
          <select
            value={disappearingSeconds}
            onChange={(e) => onChangeDisappearing(Number(e.target.value))}
            aria-label="Disappearing messages duration"
            className="max-w-full min-h-10 px-2.5 py-1.5 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs text-[#E9EDEF] focus:outline-none focus:border-[#00A884]"
          >
            {DISAPPEARING_OPTIONS.map((opt) => (
              <option key={opt.seconds} value={opt.seconds}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <button
          onClick={onToggleMute}
          className="w-full px-3 sm:px-5 py-4 flex items-center justify-between gap-2 text-left hover:bg-[#182229] transition-colors"
        >
          <div className="min-w-0 flex items-center gap-3.5">
            {contact.isMuted ? (
              <BellOff className="w-4 h-4 shrink-0 text-[#8696A0]" />
            ) : (
              <Bell className="w-4 h-4 shrink-0 text-[#8696A0]" />
            )}
            <span className="text-sm font-medium text-[#E9EDEF]">Mute notifications</span>
          </div>
          <span className="text-xs text-[#8696A0]">{contact.isMuted ? 'Muted' : 'On'}</span>
        </button>
      </div>

      {(onTogglePin||onToggleArchive||onMarkUnread)&&<div className="border-t border-[#2A3942] p-3 space-y-1">
        {onTogglePin&&<button type="button" onClick={onTogglePin} className="w-full flex gap-3 items-center rounded-lg p-3 hover:bg-[#182229] text-sm"><Pin size={17}/>{contact.isPinned?'Unpin chat':'Pin chat'}</button>}
        {onToggleArchive&&<button type="button" onClick={onToggleArchive} className="w-full flex gap-3 items-center rounded-lg p-3 hover:bg-[#182229] text-sm"><Archive size={17}/>{contact.isArchived?'Unarchive chat':'Archive chat'}</button>}
        {onMarkUnread&&<button type="button" onClick={onMarkUnread} className="w-full flex gap-3 items-center rounded-lg p-3 hover:bg-[#182229] text-sm"><MessageSquareDot size={17}/>Mark as unread</button>}
      </div>}
      {/* WhatsApp Blocking & Moderation Actions */}
      <div className="p-3 space-y-1">
        {isBlockedByMe ? (
          <button
            onClick={onUnblock}
            className="w-full px-4 py-3 flex items-center gap-3.5 text-left text-sm font-medium [overflow-wrap:anywhere] text-[#00A884] rounded-lg hover:bg-[#182229] transition-colors"
          >
            <Ban className="w-4 h-4 shrink-0" />
            <span className="min-w-0">Unblock {contact.alias}</span>
          </button>
        ) : (
          <button
            onClick={() => onOpenBlockModal(false)}
            className="w-full px-4 py-3 flex items-center gap-3.5 text-left text-sm font-medium [overflow-wrap:anywhere] text-[#EA4335] rounded-lg hover:bg-[#182229] transition-colors"
          >
            <Ban className="w-4 h-4 shrink-0" />
            <span className="min-w-0">Block {contact.alias}</span>
          </button>
        )}

        <button
          onClick={() => onOpenBlockModal(true)}
          className="w-full px-4 py-3 flex items-center gap-3.5 text-left text-sm font-medium [overflow-wrap:anywhere] text-[#EA4335] rounded-lg hover:bg-[#182229] transition-colors"
        >
          <Flag className="w-4 h-4 shrink-0" />
          <span className="min-w-0">Report {contact.alias}</span>
        </button>

        {onMarkSpam&&<button type="button" onClick={onMarkSpam} className="w-full px-5 py-3 flex items-center gap-3 text-left text-sm hover:bg-[#202C33]"><Flag className="w-4 h-4"/>Move to spam</button>}
        {onDeclineMessages&&<button type="button" onClick={onDeclineMessages} className="w-full px-5 py-3 flex items-center gap-3 text-left text-sm hover:bg-[#202C33]"><BellOff className="w-4 h-4"/>Don't receive messages again</button>}
        {onDeleteContact && (
          <button onClick={onDeleteContact} className="w-full px-4 py-3 flex items-center gap-3.5 text-left text-sm font-medium [overflow-wrap:anywhere] text-[#EA4335] rounded-lg hover:bg-[#182229]">
            <Trash2 className="w-4 h-4 shrink-0" /> Remove contact
          </button>
        )}
        <button
          onClick={onClearChat}
          className="w-full px-4 py-3 flex items-center gap-3.5 text-left text-sm font-medium text-[#8696A0] rounded-lg hover:bg-[#182229] hover:text-[#E9EDEF] transition-colors"
        >
          <Trash2 className="w-4 h-4 shrink-0" />
          Clear encrypted chat
        </button>
      </div>
      </div>
    </aside>
  );
};
