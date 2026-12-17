import test from 'node:test';
import assert from 'node:assert/strict';
import {accountFieldErrors,generateAccountPassphrase,explainGoogleAuthError} from '../src/services/accountForm.js';
const good={username:'amina.khan',displayName:'Amina Khan',password:'A long passphrase 123',confirmPassword:'A long passphrase 123'};
test('signup feedback matches username, name, UTF-8 password and confirmation constraints',()=>{
  assert.deepEqual(accountFieldErrors(good,true),{});
  for(const username of ['@gmail.com','a','a b','-start','a'.repeat(33)])assert.ok(accountFieldErrors({...good,username},true).username,username);
  assert.equal(accountFieldErrors({...good,username:' Amina.Khan '},true).username,undefined);
  assert.ok(accountFieldErrors({...good,displayName:'  '},true).displayName);
  assert.ok(accountFieldErrors({...good,password:'short'},true).password);
  assert.ok(accountFieldErrors({...good,password:'界'.repeat(90)},true).password);
  assert.ok(accountFieldErrors({...good,confirmPassword:'different'},true).confirmPassword);
  assert.deepEqual(accountFieldErrors({...good,displayName:'',confirmPassword:'',password:'x'},false),{});
});
test('password suggestions are locally randomized and valid, Google offers concrete fallbacks',()=>{
  const generated=Array.from({length:20},generateAccountPassphrase);
  assert.equal(new Set(generated).size,20);for(const password of generated){assert.equal(password.length,24);assert.deepEqual(accountFieldErrors({...good,password,confirmPassword:password},true),{});}
  assert.match(explainGoogleAuthError({code:'auth/unauthorized-domain'}),/not configured/);
  assert.match(explainGoogleAuthError({code:'auth/popup-blocked'}),/popups/);
  assert.match(explainGoogleAuthError({code:'auth/network-request-failed'}),/internet/);
});
