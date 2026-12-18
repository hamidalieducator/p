import express from 'express';
import type { Request, Response } from 'express';
import { AccountError, OwnedAccountStore, type OwnedSession } from './ownedAccountStore.ts';

const COOKIE = process.env.NODE_ENV === 'production' ? '__Host-paksap_account' : 'paksap_account';

function sessionCookie(req: Request): string {
  const value = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='));
  return value?.slice(COOKIE.length + 1) || '';
}

function bearer(req: Request): string {
  const auth = req.headers.authorization;
  return typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

function safeRequest(req: Request): boolean {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  if (origin && origin !== req.protocol + '://' + req.get('host')) return false;
  return true;
}

export function createOwnedAccountRouter(store: OwnedAccountStore, legacyGoogle=true, verifyGoogle?: (token:string)=>Promise<{uid:string;emailVerified?:boolean;provider?:string;displayName?:string;authTime?:number}>, onSessionsChanged?: (uid:string, recovered?:boolean)=>void) {
  const router = express.Router();
  const cookieOptions = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const, path: '/' };
  const issue = (res: Response, session: OwnedSession) => {
    res.cookie(COOKIE, session.token, { ...cookieOptions, expires: new Date(session.expiresAt) });
    // Existing authenticated WebSocket and device APIs use opaque bearer
    // credentials. Keep the returned token in client memory, not localStorage.
    res.json(session);
  };
  const errorResponse = (res: Response, error: unknown) => {
    if (error instanceof AccountError) res.status(error.status).json({ error: error.message });
    else res.status(503).json({ error: 'Account service is temporarily unavailable.' });
  };
  router.use((_req, res, next) => { res.setHeader('Cache-Control','no-store'); next(); });
  router.get('/capability', (_req, res) => { res.json({ enabled: true, version: 1, legacyGoogle }); });
  router.post('/register', async (req, res) => {
    if (!safeRequest(req) || !req.is('application/json')) { res.status(403).json({error:'Same-origin JSON requests required.'}); return; }
    try {
      if (!store.rateLimit('register-ip',req.ip || req.socket.remoteAddress || 'unknown',4,60*60_000)) throw new AccountError(429,'Too many account registrations. Try again later.');
      const session = await store.register(req.body || {},req.get('user-agent')||'');
      store.revoke(sessionCookie(req));
      onSessionsChanged?.(session.account.uid);
      issue(res,session);
    } catch(error) { errorResponse(res,error); }
  });
  router.post('/login', async (req, res) => {
    if (!safeRequest(req) || !req.is('application/json')) { res.status(403).json({error:'Same-origin JSON requests required.'}); return; }
    try {
      if (!store.rateLimit('login-ip',req.ip || req.socket.remoteAddress || 'unknown',20,15*60_000)) throw new AccountError(429,'Too many sign-in attempts. Try again later.');
      const previous = sessionCookie(req);
      const session = await store.login(req.body || {},req.get('user-agent')||'');
      store.revoke(previous);
      onSessionsChanged?.(session.account.uid);
      issue(res,session);
    } catch(error) { errorResponse(res,error); }
  });
  router.post('/google',async(req,res)=>{
    if(!verifyGoogle||!legacyGoogle){res.status(503).json({error:'Google sign-in is not configured.'});return;}
    if(!safeRequest(req)||!req.is('application/json')){res.status(403).json({error:'Same-origin JSON requests required.'});return;}
    try{
      if(!store.rateLimit('google-ip',req.ip||req.socket.remoteAddress||'unknown',20,15*60_000))throw new AccountError(429,'Too many sign-in attempts.');
      const token=req.body?.idToken;
      if(typeof token!=='string'||!token||token.length>8192)throw new AccountError(401,'A verified Google sign-in is required.');
      let user;
      try{user=await verifyGoogle(token);}catch{throw new AccountError(401,'Google authentication could not be verified. Try again or use a PAKSAP account.');}
      if(user.emailVerified!==true||user.provider!=='google.com')throw new AccountError(401,'A verified Google account is required.');
      const session=store.loginGoogle(user.uid,user.displayName||'Paksap User',req.get('user-agent')||'');
      store.revoke(sessionCookie(req));onSessionsChanged?.(session.account.uid);issue(res,session);
    }catch(error){errorResponse(res,error);}
  });
  router.get('/session', (req,res) => {
    if (!safeRequest(req)) { res.status(403).json({error:'Same-origin request required.'}); return; }
    try {
      const session = store.verify(bearer(req) || sessionCookie(req));
      if (!session) { res.status(401).json({error:'Sign in required.'}); return; }
      res.json(session);
    } catch(error) { errorResponse(res,error); }
  });
  router.post('/logout', (req,res) => {
    if (!safeRequest(req) || !req.is('application/json')) { res.status(403).json({error:'Same-origin JSON requests required.'}); return; }
    try {
      store.revoke(bearer(req) || sessionCookie(req));
      res.clearCookie(COOKIE,cookieOptions);
      res.json({ok:true});
    } catch(error) { errorResponse(res,error); }
  });
  router.get('/sessions',(req,res)=>{
    if(!safeRequest(req)){res.status(403).json({error:'Same-origin request required.'});return;}
    try {res.json({sessions:store.listSessions(bearer(req)||sessionCookie(req))});}
    catch(error){errorResponse(res,error);}
  });
  router.post('/sessions/revoke',(req,res)=>{
    if(!safeRequest(req)||!req.is('application/json')){res.status(403).json({error:'Same-origin JSON requests required.'});return;}
    try {
      const token=bearer(req)||sessionCookie(req),current=store.verify(token);
      if(!current)throw new AccountError(401,'Sign in required.');
      if(!store.rateLimit('session-revoke',current.account.uid,20,60_000))throw new AccountError(429,'Too many session changes. Try again shortly.');
      const all=req.body?.allOther===true, target=req.body?.sessionId;
      if(all ? target!==undefined : typeof target!=='string')throw new AccountError(400,'Choose another session or all other logins.');
      const revoked=store.revokeOtherSessions(token,all?undefined:target);
      onSessionsChanged?.(current.account.uid);
      res.json({revoked,sessions:store.listSessions(token)});
    }catch(error){errorResponse(res,error);}
  });
  // Participants alone can read/write a conversation preference. Only the
  // authenticated recipient can create a deletion marker for their copy.
  router.get('/retention/:peer',(req,res)=>{
    try {
      const session=store.verify(bearer(req)||sessionCookie(req));
      if(!session)throw new AccountError(401,'Sign in required.');
      res.json({seconds:store.retention.policy(session.account.uid,req.params.peer)});
    }catch(error){errorResponse(res,error);}
  });
  router.post('/retention/:peer/policy',(req,res)=>{
    if(!safeRequest(req)||!req.is('application/json')){res.status(403).json({error:'Same-origin JSON required.'});return;}
    try{
      const session=store.verify(bearer(req)||sessionCookie(req));
      if(!session)throw new AccountError(401,'Sign in required.');
      if(!store.rateLimit('retention-policy',session.account.uid,30,60000))throw new AccountError(429,'Please retry shortly.');
      res.json({seconds:store.retention.setPolicy(session.account.uid,req.params.peer,req.body?.seconds)});
    }catch(error){errorResponse(res,error);}
  });
  router.post('/retention/:peer/burn',(req,res)=>{
    if(!safeRequest(req)||!req.is('application/json')){res.status(403).json({error:'Same-origin JSON required.'});return;}
    try{
      const session=store.verify(bearer(req)||sessionCookie(req));
      if(!session)throw new AccountError(401,'Sign in required.');
      if(!store.rateLimit('retention-burn',session.account.uid,600,60000))throw new AccountError(429,'Please retry shortly.');
      store.retention.burn(session.account.uid,req.params.peer,req.body?.messageId,req.body?.signature);res.json({ok:true});
    }catch(error){errorResponse(res,error);}
  });
  router.post('/retention/:peer/check',(req,res)=>{
    if(!safeRequest(req)||!req.is('application/json')){res.status(403).json({error:'Same-origin JSON required.'});return;}
    try{
      const session=store.verify(bearer(req)||sessionCookie(req));
      if(!session)throw new AccountError(401,'Sign in required.');
      if(!store.rateLimit('retention-check',session.account.uid,300,60000))throw new AccountError(429,'Please retry shortly.');
      res.json({notices:store.retention.check(session.account.uid,req.params.peer,req.body?.ids)});
    }catch(error){errorResponse(res,error);}
  });
  // Directory operations require a live owned session, not user-provided UIDs.
  router.get('/profile', (req,res) => {
    try {
      const session=store.verify(bearer(req) || sessionCookie(req));
      if(!session) throw new AccountError(401,'Sign in required.');
      res.json({profile:store.profiles.own(session.account.uid)});
    } catch(error) {errorResponse(res,error);}
  });
  router.post('/profile', (req,res) => {
    if(!safeRequest(req)||!req.is('application/json')) {res.status(403).json({error:'Same-origin JSON requests required.'});return;}
    try {
      const session=store.verify(bearer(req)||sessionCookie(req));
      if(!session) throw new AccountError(401,'Sign in required.');
      if(!store.rateLimit('profile-publish',session.account.uid,6,60_000)) throw new AccountError(429,'Too many profile requests.');
      res.json({profile:store.profiles.publish(session.account.uid,session.account.displayName,req.body||{})});
    } catch(error) {errorResponse(res,error);}
  });
  router.patch('/profile', (req,res) => {
    if(!safeRequest(req)||!req.is('application/json')) {res.status(403).json({error:'Same-origin JSON requests required.'});return;}
    try {
      const session=store.verify(bearer(req)||sessionCookie(req));
      if(!session) throw new AccountError(401,'Sign in required.');
      if(!store.rateLimit('profile-update',session.account.uid,30,60_000)) throw new AccountError(429,'Too many profile requests.');
      res.json({profile:store.profiles.update(session.account.uid,req.body||{})});
    } catch(error) {errorResponse(res,error);}
  });
  router.post('/profile/rotate', (req,res) => {
    if(!safeRequest(req)||!req.is('application/json')) {res.status(403).json({error:'Same-origin JSON requests required.'});return;}
    try {
      const session=store.verify(bearer(req)||sessionCookie(req));
      if(!session) throw new AccountError(401,'Sign in required.');
      if(!store.rateLimit('profile-rotate',session.account.uid,3,60_000)) throw new AccountError(429,'Too many key rotations.');
      res.json({profile:store.profiles.rotate(session.account.uid,req.body||{})});
    } catch(error) {errorResponse(res,error);}
  });
  router.post('/profile/recover',async(req,res)=>{
    if(!safeRequest(req)||!req.is('application/json')){res.status(403).json({error:'Same-origin JSON requests required.'});return;}
    try{
      const token=bearer(req)||sessionCookie(req),session=store.verify(token);
      if(!session)throw new AccountError(401,'Sign in again before recovery.');
      if(req.body?.confirm!=='replace-primary')throw new AccountError(400,'Explicit recovery confirmation is required.');
      const uid=session.account.uid;
      if(!store.rateLimit('identity-recovery',uid,5,15*60_000))throw new AccountError(429,'Too many recovery attempts. Try again later.');
      const google=req.body?.googleIdToken;
      let verified=false;
      if(typeof google==='string'&&google.length>0&&google.length<=8192&&verifyGoogle&&legacyGoogle){
        try{
          const user=await verifyGoogle(google),at=Number(user.authTime)*1000,now=Date.now();
          verified=user.emailVerified===true&&user.provider==='google.com'&&store.isGoogleIdentity(uid,user.uid)&&Number.isFinite(at)&&at>=now-300000&&at<=now+60000;
        }catch{/* Fail closed. */}
      }else if(typeof req.body?.password==='string')verified=await store.verifyRecoveryPassword(uid,req.body.password);
      if(!verified)throw new AccountError(403,'Verify the same account again before recovering encryption. If using Google, choose your original Google account.');
      const profile=store.recoverPrimaryIdentity(token,req.body);
      onSessionsChanged?.(uid,true);
      res.json({profile});
    }catch(error){errorResponse(res,error);}
  });
  router.get('/directory/:kind/:value', (req,res) => {
    try {
      const session=store.verify(bearer(req)||sessionCookie(req));
      if(!session) throw new AccountError(401,'Sign in required.');
      if(!store.rateLimit('directory',session.account.uid,120,60_000)) throw new AccountError(429,'Too many directory requests.');
      const profile=req.params.kind==='code'?store.profiles.byCode(req.params.value,session.account.uid):
        req.params.kind==='uid'?store.profiles.byUid(req.params.value,session.account.uid):null;
      if(!profile) throw new AccountError(404,'Contact not found.');
      res.json({profile});
    } catch(error) {errorResponse(res,error);}
  });
  return router;
}
