/**
 * Local, deterministic safety checks. This is deliberately not a word blacklist:
 * neutral news, teaching, reporting, condemnation and support-seeking must not
 * be treated as violent intent. No message content leaves the device for review.
 */
export type SafetyDecision='allow'|'violent-extremism'|'unknown-harassment';
const recruitment = /(?:^|[.!?]\s*)(?:(?:please|everyone|friends)\s+)?(?:join|fund|recruit for|pledge allegiance to|help recruit for)\s+(?:our\s+|the\s+|a\s+)?(?:terrorist (?:group|organization|organisation|network)|violent extremist (?:group|organization|organisation|movement))\b/i;
const violence = /(?:^|[.!?]\s*)(?:we (?:must|should|will|need to)|you (?:must|should|need to)|let['’]?s|please)\s+(?:attack|kill|murder|terrorize|terrorise)\s+(?:innocent\s+)?(?:civilians|innocent people|members of (?:a|the) religious community)\b/i;
const directThreat = /\b(?:i (?:will|am going to|want to)|i['’]m going to)\s+(?:hurt|kill|harm|rape|stalk)\s+you\b/i;
const directAbuse = /\b(?:fuck\s+you|you(?:['’]re| are) (?:a\s+)?(?:worthless|disgusting|pathetic)(?: person| idiot)?|go\s+kill\s+yourself|send me (?:your )?nudes)\b/i;
function normalize(input:string){return input.normalize('NFKC').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g,'').replace(/\s+/g,' ').trim();}
export function evaluateMessageSafety(text:string,unknownRecipientOrSender:boolean):SafetyDecision{
  const normalized=normalize(text);
  if(recruitment.test(normalized)||violence.test(normalized))return 'violent-extremism';
  if(unknownRecipientOrSender&&(directThreat.test(normalized)||directAbuse.test(normalized)))return 'unknown-harassment';
  return 'allow';
}
export function safetyNotice(decision:Exclude<SafetyDecision,'allow'>):string{
  return decision==='violent-extremism'?'This message was not sent because it appears to promote or encourage extremist violence. Rewrite it if that was not your intent.':'This message was not sent because it appears to contain harassment or a threat to an unaccepted contact.';
}
export function isPendingContact(contact:{inbox?:'request'|'spam'}|null|undefined){return !!contact?.inbox;}
export function acceptsUntrustedPacket(msgType:string){return msgType==='text';}

/** A decline is a separate, local preference, never a BlockedEntry. */
export function changeContactInbox<T extends {contactUid:string;inbox?:'request'|'spam'}>(
  contacts:T[], ignoredContacts:string[], uid:string, action:'accept'|'spam'|'ignore'
):{contacts:T[];ignoredContacts:string[]}{
  if(!contacts.some(c=>c.contactUid===uid))return {contacts,ignoredContacts};
  if(action==='ignore')return {contacts:contacts.filter(c=>c.contactUid!==uid),ignoredContacts:[...new Set([...ignoredContacts,uid])]};
  return {contacts:contacts.map(c=>c.contactUid===uid?{...c,inbox:action==='spam'?'spam':undefined}:c),ignoredContacts:ignoredContacts.filter(id=>id!==uid)};
}
