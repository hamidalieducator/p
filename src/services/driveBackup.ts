/** User-authorized direct Google Drive access. Only encrypted backup blobs are
 * transmitted, and OAuth access tokens never leave browser memory. */
import {driveOAuthClient} from './driveOAuthConfig';
import {MAX_BACKUP_BYTES} from './deviceBackup';
const SCOPE='https://www.googleapis.com/auth/drive.file';
const client=()=>driveOAuthClient(import.meta.env.VITE_GOOGLE_DRIVE_CLIENT_ID,import.meta.env.VITE_GOOGLE_DRIVE_ORIGIN,window.location.origin);
export const directDriveAvailable=()=>!!client()&&!/PAKSAPAndroid\/|PAKSAPDesktop\//.test(navigator.userAgent);
const DRIVE_HELP='Direct Google Drive access is not configured for this address. Use a downloaded encrypted backup file or the system Drive folder.';
type TokenResponse={access_token?:string;error?:string;scope?:string};
type GoogleApi={accounts:{oauth2:{initTokenClient:(options:{client_id:string;scope:string;callback:(response:TokenResponse)=>void;error_callback:(error:unknown)=>void})=>{requestAccessToken:(options:{prompt:string})=>void}}}};
const api=()=> (window as Window & {google?:GoogleApi}).google;
let loader:Promise<void>|undefined;
export function prepareDrive():Promise<void>{
  if(!directDriveAvailable())return Promise.reject(new Error(DRIVE_HELP));
  if(api())return Promise.resolve();
  if(!loader)loader=new Promise<void>((resolve,reject)=>{const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;script.onload=()=>api()?resolve():reject(new Error('Google Drive sign-in could not initialize.'));script.onerror=()=>reject(new Error('Google sign-in is unavailable. Use the encrypted file option.'));document.head.append(script);}).catch(error=>{loader=undefined;throw error;});
  return loader;
}
export function authorizeDrive():Promise<string>{
  const CLIENT=client();
  if(!CLIENT||!directDriveAvailable())return Promise.reject(new Error(DRIVE_HELP));
  if(!api())return Promise.reject(new Error('Google Drive is still loading. Try again, or use the file option.'));
  return new Promise((resolve,reject)=>{
    let settled=false;const finish=(err?:string,token?:string)=>{if(settled)return;settled=true;clearTimeout(timer);err?reject(new Error(err)):resolve(token!);};
    const timer=window.setTimeout(()=>finish('Google authorization timed out. Try again.'),120000);
    const client=api()!.accounts.oauth2.initTokenClient({client_id:CLIENT,scope:SCOPE,callback:r=>{
      if(!r.access_token||r.error||!r.scope?.split(' ').includes(SCOPE))finish('Google Drive access was not granted. Use the encrypted file option.');else finish(undefined,r.access_token);
    },error_callback:()=>finish('Google authorization was blocked or closed. Use the encrypted file option without Google authorization.')});
    try{client.requestAccessToken({prompt:'select_account'});}catch{finish('Could not open Google sign-in. Use the encrypted file option.');}
  });
}
export type DriveBackupFile={id:string;name:string;createdTime:string;size?:string};
export async function uploadDriveBackup(token:string,blob:Blob,name:string){
  if(blob.size>MAX_BACKUP_BYTES)throw new Error('Backup exceeds the preview limit.');
  const response=await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':'application/octet-stream','X-Upload-Content-Length':String(blob.size)},body:JSON.stringify({name,mimeType:'application/octet-stream',appProperties:{paksapEncryptedBackup:'1'}})});
  const location=response.headers.get('Location');
  if(!response.ok||!location)throw new Error('Google Drive upload could not start. Check consent, API configuration, quota or use the encrypted file option.');
  const url=new URL(location);if(url.protocol!=='https:'||url.hostname!=='www.googleapis.com')throw new Error('Unexpected Drive upload host.');
  const uploaded=await fetch(url,{method:'PUT',headers:{'Content-Type':'application/octet-stream'},body:blob});
  if(!uploaded.ok)throw new Error('Drive upload did not finish. Your local data is unchanged.');
  const item=await uploaded.json();if(!item.id)throw new Error('Google Drive did not confirm the saved backup.');return item as {id:string;name:string};
}
export async function listDriveBackups(token:string):Promise<DriveBackupFile[]>{
  const rows:DriveBackupFile[]=[];let pageToken='';
  do{const params=new URLSearchParams({q:"trashed = false and appProperties has { key='paksapEncryptedBackup' and value='1' }",fields:'nextPageToken,files(id,name,createdTime,size)',orderBy:'createdTime desc',pageSize:'100'});if(pageToken)params.set('pageToken',pageToken);
    const response=await fetch('https://www.googleapis.com/drive/v3/files?'+params,{headers:{Authorization:'Bearer '+token},cache:'no-store'});
    if(!response.ok)throw new Error('Unable to list backups. Check Google Drive authorization or select a downloaded file.');const result=await response.json();rows.push(...(result.files||[]));pageToken=result.nextPageToken||'';
  }while(pageToken);return rows;
}
export async function readDriveBackup(token:string,item:DriveBackupFile){
  if(Number(item.size)>MAX_BACKUP_BYTES)throw new Error('This backup exceeds the 256 MiB preview limit.');
  const response=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(item.id)+'?alt=media',{headers:{Authorization:'Bearer '+token},cache:'no-store'});
  if(!response.ok)throw new Error('Unable to download this encrypted backup.');
  const blob=await response.blob();if(blob.size>MAX_BACKUP_BYTES)throw new Error('Backup exceeds the preview limit.');return blob;
}
