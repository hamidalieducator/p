import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createPaksapApp } from '../server.ts';

test('HTTP and WebSocket authentication hardening', async () => {
  const originalEnv = Object.fromEntries(['TURN_URLS','TURN_SHARED_SECRET','TURN_USERNAME','TURN_CREDENTIAL'].map(key => [key, process.env[key]]));
  process.env.TURN_URLS = 'turns:relay.example.test:5349';
  process.env.TURN_SHARED_SECRET = 'test-secret-not-used-in-production';
  const { server, wss } = await createPaksapApp({
    verifyFirebaseIdToken: async token => {
      await new Promise(resolve => setTimeout(resolve, 25));
      if (token !== 'verified-token') throw new Error('Invalid token');
      return { uid: 'alice', emailVerified: true };
    },
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const guest = await fetch(origin + '/api/ice-servers');
    assert.equal(guest.headers.get('cache-control'), 'no-store');
    assert.equal(guest.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((await guest.json()).iceServers.every((entry: {urls: unknown}) => typeof entry.urls === 'string' && entry.urls.startsWith('stun:')));
    const authorized = await fetch(origin + '/api/ice-servers', {headers:{Authorization:'Bearer verified-token'}});
    const turn = (await authorized.json()).iceServers.at(-1);
    assert.ok(turn.username.endsWith(':alice'));
    assert.notEqual(turn.credential, process.env.TURN_SHARED_SECRET);
    assert.equal((await fetch(origin + '/api/nonexistent')).status, 404);

    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws');
    await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    const result = new Promise<string[]>( (resolve, reject) => {
      const types: string[] = [];
      const timer = setTimeout(() => reject(new Error('Expected serialized auth and presence response')), 2000);
      ws.on('message', raw => {
        types.push(JSON.parse(raw.toString()).type);
        if (types.includes('presence:update')) { clearTimeout(timer); resolve(types); }
      });
    });
    ws.send('null');
    ws.send(JSON.stringify({type:'auth:register',idToken:'verified-token',uid:'alice'}));
    ws.send(JSON.stringify({type:'presence:query',targetUid:'bob'}));
    assert.deepEqual(await result, ['auth:ready','presence:update']);
    ws.close();
  } finally {
    for (const ws of wss.clients) ws.terminate();
    await new Promise<void>(resolve => wss.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});
