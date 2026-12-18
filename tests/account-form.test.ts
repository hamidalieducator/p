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

import {driveOAuthClient} from '../src/services/driveOAuthConfig.ts';
test('direct Drive consent only uses an explicit owner-configured client at its exact HTTPS origin',()=>{
  const client='12345678-fixture.apps.googleusercontent.com',origin='https://paksap-production.up.railway.app';
  assert.equal(driveOAuthClient(client,origin,origin),client);
  for(const args of [[undefined,origin,origin],[client,undefined,origin],[client,origin,'https://another.example'],[client,origin+'/',origin+'/'],[client,'http://example.com','http://example.com'],['invalid',origin,origin]])assert.equal(driveOAuthClient(...args as [unknown,unknown,unknown]),null);
  assert.match(explainGoogleAuthError({message:'Error 400: origin_mismatch'}),/authorize this exact HTTPS origin/);
});

import {openingCopy,AuthConnectionStatus,OPENING_HINT_MS,OPENING_STOP_MS} from '../src/components/AuthOpeningScreen';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
test('pending sign-in, startup, and workspace loaders become recoverable without resetting data',()=>{
  for(const phase of ['startup','sign-in','workspace'] as const){
    assert.equal(openingCopy(phase,0).busy,true);
    assert.ok(openingCopy(phase,OPENING_HINT_MS).detail.trim());
    assert.equal(openingCopy(phase,OPENING_STOP_MS).busy,false);
    assert.match(openingCopy(phase,OPENING_STOP_MS).detail,/try again|Retry/);
  }
  assert.match(openingCopy('sign-in',OPENING_HINT_MS).detail,/PAKSAP credentials/);
});

test('auth connection feedback is stationary, inline and immediately offers a retry',()=>{
  for(const phase of ['startup','sign-in','workspace'] as const){
    const markup=renderToStaticMarkup(createElement(AuthConnectionStatus,{phase,onRetry:()=>{}}));
    assert.match(markup,/data-auth-connection-status/);
    assert.match(markup,/role="status"/);
    assert.match(markup,/Return to sign-in|Retry connection/);
    assert.doesNotMatch(markup,/animate-spin|rounded-full|min-h-screen|Opening PAKSAP/);
  }
});
