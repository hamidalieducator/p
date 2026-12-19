/** Signed, encrypted chat controls. A receiver never accepts an edit to a
 * message it has opened, or one whose prior viewing state is unknown. */
import type {PaksapLocalMessage} from './deviceOutbox';
import {isCustomReaction,MAX_REACTION_DATA_LENGTH} from './customReactions';
export const MESSAGE_CONTROL_PREFIX='PAKSAP_MESSAGE_CONTROL_V1:';
export const MESSAGE_REACTIONS=['👍','❤️','😂','😮','😢','🙏','😍','🔥','🎉','👎'] as const;
export function validMessageReaction(value:unknown):value is string{
  return typeof value==='string'&&(value===''||(MESSAGE_REACTIONS as readonly string[]).includes(value)||isCustomReaction(value));
}
type Target={targetId:string;signature:string};
export type MessageControl=Target&(
  {action:'burn'}|
  {action:'react';emoji:string;revision:number}|
  {action:'edit';id:string;text:string;revision:number}|
  {action:'edit_result';id:string;accepted:boolean}
);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,150}$/.test(v);
const validText=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=2000;
export function parseMessageControl(raw:string):MessageControl|null{
  if(!raw.startsWith(MESSAGE_CONTROL_PREFIX)||raw.length>MAX_REACTION_DATA_LENGTH+2000)return null;
  try{
    const v=JSON.parse(raw.slice(MESSAGE_CONTROL_PREFIX.length));
    if(!id(v.targetId)||typeof v.signature!=='string'||v.signature.length<16||v.signature.length>512)return null;
    const target={targetId:v.targetId,signature:v.signature};
    if(raw.length>5000&&(v.action!=='react'||!isCustomReaction(v.emoji)))return null;
    if(v.action==='burn')return {...target,action:'burn'};
    if(v.action==='react'&&validMessageReaction(v.emoji)&&Number.isSafeInteger(v.revision)&&v.revision>0)return {...target,action:'react',emoji:v.emoji,revision:v.revision};
    if(v.action==='edit'&&id(v.id)&&validText(v.text)&&Number.isSafeInteger(v.revision)&&v.revision>0)return {...target,action:'edit',id:v.id,text:v.text,revision:v.revision};
    if(v.action==='edit_result'&&id(v.id)&&typeof v.accepted==='boolean')return {...target,action:'edit_result',id:v.id,accepted:v.accepted};
    return null;
  }catch{return null;}
}
export function matchesTextTarget(message:PaksapLocalMessage,request:Target,sender:string,recipient:string,now=Date.now()){
  const e=message.envelope;
  return !message.burned&&!e.retention&&message.verifiedSignature&&e.msgType==='text'&&e.id===request.targetId&&e.signature===request.signature&&e.senderUid===sender&&e.recipientUid===recipient&&(!e.expiresAtMs||e.expiresAtMs>now);
}
export function applyMessageReaction(message:PaksapLocalMessage,action:Extract<MessageControl,{action:'react'}>,sender:string,recipient:string){
  if(!matchesTextTarget(message,action,sender,recipient)||!validMessageReaction(action.emoji)||!Number.isSafeInteger(action.revision)||action.revision<=(message.reactionRevision||0))return;
  return {...message,reaction:action.emoji,reactionRevision:action.revision};
}
export function mayAcceptEdit(message:PaksapLocalMessage,readReceipts:boolean,currentlyViewed:boolean){
  return readReceipts&&!currentlyViewed&&message.textUnseen===true;
}
