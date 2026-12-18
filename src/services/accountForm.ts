export type AccountFields={username:string;password:string;displayName:string;confirmPassword:string};
export type AccountFieldErrors=Partial<Record<keyof AccountFields,string>>;
export function accountFieldErrors(fields:AccountFields,register:boolean):AccountFieldErrors{
  const errors:AccountFieldErrors={};
  const username=fields.username.trim().toLowerCase();
  if(!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username))errors.username='Use 3–32 characters. Start with a letter or number; dots, underscores and hyphens are allowed.';
  if(register){
    const name=fields.displayName.trim();
    if(!name||[...name].length>64||/[\u0000-\u001f\u007f]/.test(name))errors.displayName='Enter a name with 1–64 characters.';
    if([...fields.password].length<15||new TextEncoder().encode(fields.password).length>256)errors.password='Use at least 15 characters, no more than 256 UTF-8 bytes.';
    if(fields.confirmPassword!==fields.password||!fields.confirmPassword)errors.confirmPassword='Enter the same passphrase again.';
  }else if(!fields.password||new TextEncoder().encode(fields.password).length>256)errors.password='Enter your PAKSAP passphrase.';
  return errors;
}
/** Local cryptographically random suggestion. Never transmit a suggestion before
 * the user chooses to submit, and never store it outside the form. */
export function generateAccountPassphrase():string{
  const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*+-_';
  let result='';
  while(result.length<24){for(const byte of crypto.getRandomValues(new Uint8Array(64))){if(byte>=Math.floor(256/alphabet.length)*alphabet.length)continue;result+=alphabet[byte%alphabet.length];if(result.length===24)break;}}
  return result;
}
export function explainGoogleAuthError(error:unknown):string{
  const e=error as {code?:string;message?:string};
  const code=e?.code||'';
  if(code.includes('popup-blocked'))return 'Google sign-in was blocked by the browser. Allow popups for PAKSAP and try again.';
  if(code.includes('popup-closed')||code.includes('cancelled-popup'))return 'Google sign-in was closed before completion. You can retry.';
  if(code.includes('origin_mismatch')||e?.message?.includes('origin_mismatch')||code.includes('unauthorized-domain'))return 'Google sign-in is not configured for this website address. The owner must authorize this exact HTTPS origin in Google Cloud and Firebase. If your PAKSAP account uses Google, do not create a replacement account; you can restore your encrypted file before signing in again.';
  if(code.includes('operation-not-allowed'))return 'Google sign-in is not enabled for this deployment. Use a PAKSAP username account.';
  if(code.includes('network-request-failed'))return 'Google sign-in could not connect. Check your internet connection.';
  return 'Google sign-in could not be completed. Try again in a supported browser, or use a PAKSAP username account.';
}
