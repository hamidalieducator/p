/** Direct Drive consent must use an owner-configured web OAuth client and
 * the exact HTTPS origin registered for that client. No inherited project ID. */
export function driveOAuthClient(client:unknown,registeredOrigin:unknown,currentOrigin:unknown):string|null{
  if(typeof client!=='string'||!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(client))return null;
  if(typeof registeredOrigin!=='string'||registeredOrigin!==currentOrigin)return null;
  try{const origin=new URL(registeredOrigin);if(origin.protocol!=='https:'||origin.origin!==registeredOrigin)return null;}catch{return null;}
  return client;
}
