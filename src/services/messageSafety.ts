/**
 * Local, deterministic safety checks. This is deliberately not a word blacklist:
 * neutral news, teaching, reporting, condemnation and support-seeking must not
 * be treated as violent intent. No message content leaves the device for review.
 */
export type SafetyDecision='allow'|'violent-extremism'|'threat'|'abuse';
const recruitment = /(?:^|[.!?]\s*|\n)(?:(?:please|everyone|friends)\s+)?(?:join|fund|recruit for|pledge allegiance to|help recruit for)\s+(?:our\s+|the\s+|a\s+)?(?:terrorist (?:group|organization|organisation|network)|violent extremist (?:group|organization|organisation|movement))\b/i;
const advocacy = /(?:^|[.!?]\s*|\n)(?:i |we )?(?:support|promote|fund|encourage)\s+(?:terrorism|terrorist violence|violent extremism)\b/i;
const violence = /(?:^|[.!?]\s*|\n)(?:we (?:must|should|will|need to)|you (?:must|should|need to)|let['’]?s|please)\s+(?:attack|kill|murder|terrorize|terrorise)\s+(?:innocent\s+)?(?:civilians|innocent people|members of (?:a|the) religious community)\b/i;
// Match threatening intent, not general words such as "terrorism", "kill",
// "violence" or "threat", which appear in news, safety and everyday conversation.
const directThreat = /\b(?:(?:i|we)\s+(?:will|am going to|are going to|want to|plan to|intend to|promise to)|(?:i|we)['’](?:m going to|re going to|ll))\s+(?:hurt|kill|harm|murder|rape|stalk|shoot|attack|beat up)\s+(?:you|your (?:family|children|parents)|them|him|her)\b/i;
const coercion = /\b(?:or (?:i|we)(?:\s+will|['’]ll) (?:hurt|harm|kill|attack) (?:you|your family)|(?:you|your family) (?:deserve|deserves) to die|i will (?:make you pay|come after you))\b/i;
const directAbuse = /\b(?:f[u*]ck\s+(?:you|off)|go\s+kill\s+yourself|(?:you(?:['’]re| are)|you)\s+(?:a\s+|an\s+)?(?:worthless|disgusting|pathetic|stupid|ugly)\s*(?:person|idiot|loser|piece of shit)?\b|you\s+(?:idiot|moron|bastard|bitch|asshole)|send me (?:your )?nudes)\b/i;
const violentEncouragement=/\b(?:go (?:hurt|kill|attack) (?:him|her|them)|(?:you|they) should kill (?:yourself|themselves))\b/i;
// Common Urdu and Roman Urdu direct threats. Keep ordinary vocabulary allowed.
const urduThreat=/(?:میں تمہیں (?:مار دوں گا|مار دوں گی|قتل کر دوں گا|قتل کر دوں گی)|(?:main|mein)\s+(?:tumhe|tumhein|tujhe)\s+(?:maar|mar|qatl)\s+(?:dunga|dungi|doon ga|doon gi))/iu;
const explicitAbuse=/(?:^|[.!?]\s*)(?:f[u*]ck\s+you|shut the f[u*]ck up|go to hell|you (?:fucking|bloody) (?:idiot|bastard|moron))(?:\b|$)/i;
function normalize(input:string){
  return input.normalize('NFKC').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g,'').replace(/[^\S\n]+/g,' ').trim();
}
export function evaluateMessageSafety(text:string,_unknownRecipientOrSender?:boolean):SafetyDecision{
  const normalized=normalize(text);
  if(recruitment.test(normalized)||advocacy.test(normalized)||violence.test(normalized)||violentEncouragement.test(normalized))return 'violent-extremism';
  if(directThreat.test(normalized)||coercion.test(normalized)||urduThreat.test(normalized))return 'threat';
  if(directAbuse.test(normalized)||explicitAbuse.test(normalized))return 'abuse';
  return 'allow';
}
export function safetyNotice(decision:Exclude<SafetyDecision,'allow'>):string{
  const reason=decision==='violent-extremism'?'appears to encourage extremist or violent activity':decision==='threat'?'appears to contain a threat or coercion':'appears to contain abusive or harassing language';
  return 'Message not sent: it '+reason+'. Edit the message and try again. No contact has been blocked.';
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
