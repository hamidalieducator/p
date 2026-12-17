// A deliberately bounded peer-to-peer meeting. Large events require an SFU
// and are not advertised as supported by this mesh transport.
export const GROUP_CALL_MAX_PARTICIPANTS=6;
export const GROUP_ROOM_ID=/^(?:grp_[a-f0-9]{32}|gpm_[a-f0-9]{32}_[a-zA-Z0-9_-]{1,128})$/;
export type GroupPeer={uid:string;name:string};
export type GroupSignal={kind:'offer'|'answer';sdp:RTCSessionDescriptionInit}|{kind:'ice';candidate:RTCIceCandidateInit};
export function validGroupSignal(v:unknown):v is GroupSignal{
  if(!v||typeof v!=='object')return false;
  const p=v as Record<string,unknown>;
  if(p.kind==='offer'||p.kind==='answer'){
    const s=p.sdp as Record<string,unknown>|undefined;
    return !!s&&s.type===p.kind&&typeof s.sdp==='string'&&s.sdp.length>0&&s.sdp.length<=48_000;
  }
  const c=p.candidate as Record<string,unknown>|undefined;
  return p.kind==='ice'&&!!c&&typeof c.candidate==='string'&&c.candidate.length<=2048&&
    (c.sdpMid==null||typeof c.sdpMid==='string'&&c.sdpMid.length<=128)&&
    (c.sdpMLineIndex==null||Number.isInteger(c.sdpMLineIndex)&&Number(c.sdpMLineIndex)>=0&&Number(c.sdpMLineIndex)<=32)&&
    (c.usernameFragment==null||typeof c.usernameFragment==='string'&&c.usernameFragment.length<=256);
}
export function parseGroupInvite(value:string):string|null{
  const input=value.trim();
  const match=input.match(/(?:^|[#?&]group=)(grp_[a-f0-9]{32})(?:$|&)/);
  return match&&GROUP_ROOM_ID.test(match[1])?match[1]:null;
}
