import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

interface VerifiedToken {
  uid: string;
  auth_time: number;
  email?: string;
  email_verified?: boolean;
  name?: string;
  firebase?: {sign_in_provider?: string};
}
interface AccountInfo { localId?: string; email?: string; emailVerified?: boolean; disabled?: boolean; validSince?: string; }

/** Verify Google's signature, project, expiry and subject locally, then check the
 * token's own account through the supported Identity Toolkit end-user endpoint.
 * No admin credential or user password is required. Never log tokens. */
export function createFirebaseUserVerifier(projectId: string, apiKey: string, request: typeof fetch = fetch,
  verify?: (token: string) => Promise<VerifiedToken>) {
  if (!projectId || !apiKey) throw new Error('Firebase project and public web API key are required.');
  const verifySignature = verify ?? ((token: string) => {
    const name = 'paksap-token-verifier';
    const app = getApps().find(a => a.name === name) || initializeApp({ projectId }, name);
    return getAuth(app).verifyIdToken(token, false);
  });
  return async (token: string) => {
    const decoded = await verifySignature(token);
    const url = new URL('https://identitytoolkit.googleapis.com/v1/accounts:lookup');
    url.searchParams.set('key', apiKey);
    const response = await request(url, {method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({idToken:token}),signal:AbortSignal.timeout(8000),redirect:'error'});
    if (!response.ok) throw new Error('Firebase user session is invalid.');
    const data = await response.json() as {users?: AccountInfo[]};
    const user = data.users?.length === 1 ? data.users[0] : undefined;
    if (!user || user.localId !== decoded.uid || user.disabled || !user.emailVerified || decoded.email_verified !== true)
      throw new Error('Firebase account is not active and verified.');
    // accounts.lookup rejects invalid/revoked inputs; also enforce the account's
    // revocation timestamp when included by Identity Platform.
    if (user.validSince !== undefined && (!/^\d+$/.test(user.validSince) || decoded.auth_time < Number(user.validSince)))
      throw new Error('Firebase session has been revoked.');
    return {uid:decoded.uid,email:typeof user.email==='string'?user.email:decoded.email,emailVerified:true,provider:decoded.firebase?.sign_in_provider,displayName:decoded.name,authTime:decoded.auth_time};
  };
}
