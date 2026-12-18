import type {ContactPictureMode} from '../services/contactPictures';
import React from 'react';
import {
  X,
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
} from 'lucide-react';
import { ContactEntry, DISAPPEARING_OPTIONS } from '../types/paksap';

interface ContactInfoDrawerProps {
  isOpen: boolean;
  onClose: () => void;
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
  onContactPicture?:(mode:ContactPictureMode,file?:File)=>void;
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
  onClose,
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
  if (!isOpen) return null;

  return (
    <aside id="paksap-contact-info" aria-labelledby="paksap-contact-info-title" className="paksap-contact-drawer bg-[#111B21] border-l border-[#2A3942] flex flex-col h-full">
      <div className="paksap-contact-header sticky top-0 z-10 flex items-center gap-2 px-3 py-2 bg-[#202C33] border-b border-[#2A3942]">
        <button
          onClick={onClose}
          aria-label="Close contact info"
          className="w-11 h-11 flex items-center justify-center shrink-0 text-[#8696A0] hover:text-[#E9EDEF] rounded-lg hover:bg-[#2A3942]"
        >
          <X className="w-4 h-4 shrink-0" />
        </button>
        <h2 id="paksap-contact-info-title" className="text-sm font-semibold text-[#E9EDEF]">Contact info</h2>
      </div>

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
            contact.alias.slice(0, 1).toUpperCase()
          )}
        </div>

        <div className="min-w-0 w-full [overflow-wrap:anywhere]">
          <h3 className="text-lg font-semibold text-[#E9EDEF]">{contact.alias}</h3>
          <p className="text-xs font-mono text-[#8696A0] mt-0.5">{contact.paksapCode}</p>
        </div>

        <div className="grid grid-cols-2 gap-2 w-full pt-1">
          <button
            onClick={onStartVoiceCall}
            disabled={isBlockedByMe||Boolean(contact.inbox)}
            className="min-w-0 min-h-11 flex items-center justify-center gap-1.5 py-2 px-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs font-semibold text-[#E9EDEF] hover:bg-[#2A3942] disabled:opacity-40 transition-colors"
          >
            <PhoneCall className="w-4 h-4 shrink-0 text-[#00A884]" />
            Voice Call
          </button>
          <button
            onClick={onStartVideoCall}
            disabled={isBlockedByMe||Boolean(contact.inbox)}
            className="min-w-0 min-h-11 flex items-center justify-center gap-1.5 py-2 px-2 bg-[#202C33] border border-[#2A3942] rounded-lg text-xs font-semibold text-[#E9EDEF] hover:bg-[#2A3942] disabled:opacity-40 transition-colors"
          >
            <Video className="w-4 h-4 shrink-0 text-[#00A884]" />
            Video Call
          </button>
        </div>
      </div>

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
              <p className="text-xs text-[#8696A0]">Auto-purge after delivery</p>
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
      {onContactPicture&&<section className="p-3 border-t border-[#2A3942] space-y-2"><h3 className="text-sm font-semibold">Contact picture</h3><p className="text-xs text-[#AEBAC1]">Only changes how this person appears on your device.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={()=>onContactPicture('hidden')} className="min-h-10 px-3 rounded-lg border border-[#34505b] text-sm">Hide picture</button>
          <button type="button" onClick={()=>onContactPicture('original')} className="min-h-10 px-3 rounded-lg border border-[#34505b] text-sm">Restore original</button>
          <label className="min-h-10 inline-flex items-center px-3 rounded-lg border border-[#34505b] text-sm cursor-pointer focus-within:ring-2">Custom picture<input type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif" aria-label="Choose custom contact picture" className="sr-only" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)onContactPicture('custom',file);}}/></label>
          <button type="button" onClick={()=>onContactPicture('default')} className="min-h-10 px-3 rounded-lg border border-[#34505b] text-sm">Use global preference</button>
        </div></section>}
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
    </aside>
  );
};
