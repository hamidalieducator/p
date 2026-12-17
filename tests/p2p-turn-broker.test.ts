import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createCloudflareTurnBroker,cloudflareRelayConfigured} from '../src/server/turnCredentials.ts';
test('managed TURN credentials are authenticated server-side, expire, and cache per account',async()=>{
  const config={keyId:'a'.repeat(32),keyToken:'private-provider-token'};
  let count=0;const mock=async(input:RequestInfo|URL,init?:RequestInit)=>{
    count++;assert.match(String(input),/rtc\.live\.cloudflare\.com\/v1\/turn\/keys\//);
    assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer private-provider-token');
    assert.equal(JSON.parse(String(init?.body)).ttl,3600);
    return Response.json({iceServers:[{urls:['turn:turn.cloudflare.com:3478?transport=udp','turns:turn.cloudflare.com:443?transport=tcp','turn:malicious.example:80'],username:'temporary-'+count,credential:'random-client-password'}]});
  };
  const broker=createCloudflareTurnBroker(mock as typeof fetch);
  assert.equal(cloudflareRelayConfigured({}),false);
  assert.deepEqual(await broker('alice',{}),[]);
  const [a,b]=await Promise.all([broker('alice',config),broker('alice',config)]);
  assert.equal(count,1);assert.deepEqual(a,b);assert.equal((a[0].urls as string[]).length,2);
  assert.ok(!JSON.stringify(a).includes(config.keyToken));
  const c=await broker('bob',config);assert.equal(count,2);assert.notEqual(c[0].username,a[0].username);
});
test('provider errors fall back without leaking server credentials',async()=>{
  const broker=createCloudflareTurnBroker((async()=>new Response('secret provider error',{status:403})) as typeof fetch);
  assert.deepEqual(await broker('alice',{keyId:'a'.repeat(32),keyToken:'secret'}),[]);
});
