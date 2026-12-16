import test from 'node:test';
import assert from 'node:assert/strict';
import {createFirebaseUserVerifier} from '../src/server/firebaseUserVerification.ts';
const decoded={uid:'alice',auth_time:100,email_verified:true,email:'test@example.com'};
const mock = (users: unknown[], status=200) => async (url: URL, init: RequestInit) => {
  assert.equal(url.origin, 'https://identitytoolkit.googleapis.com');
  assert.equal(url.pathname,'/v1/accounts:lookup');
  assert.equal(JSON.parse(String(init.body)).idToken,'opaque');
  return new Response(JSON.stringify({users}),{status});
};
const account={localId:'alice',emailVerified:true,validSince:'100'};
test('public token verifier requires matching active verified account, checks revocation and fails closed',async()=>{
  for(const bad of [{...account,disabled:true},{...account,validSince:'101'},{...account,localId:'bob'},{...account,emailVerified:false},null]){
    const v=createFirebaseUserVerifier('project','public-api-key',mock(bad?[bad]:[]) as typeof fetch,async()=>decoded);
    await assert.rejects(v('opaque'));
  }
  const v=createFirebaseUserVerifier('project','public-api-key',mock([account]) as typeof fetch,async()=>decoded);
  assert.equal((await v('opaque')).uid,'alice');
  const rejected=createFirebaseUserVerifier('project','public-api-key',mock([account],403) as typeof fetch,async()=>decoded);
  await assert.rejects(rejected('opaque'));
  const invalid=createFirebaseUserVerifier('project','public-api-key',mock([account]) as typeof fetch,async()=>{throw new Error('invalid signature')});
  await assert.rejects(invalid('opaque'));
});
