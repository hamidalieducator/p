// Cloudflare Realtime TURN issues expiring client credentials via its server API.
// Keep key ID/token in Railway secrets. No external call while unconfigured.
type IceServer={urls:string|string[];username?:string;credential?:string};
type Entry={servers:IceServer[];expiresAt:number};
export type RelayConfig={keyId?:string;keyToken?:string};
const ttl=3600,limit=4096;
export function cloudflareRelayConfigured(config:RelayConfig){return !!config.keyId&&/^[a-f0-9]{32}$/i.test(config.keyId)&&!!config.keyToken;}
export function cloudflareRelayConfig():RelayConfig{return {keyId:process.env.CLOUDFLARE_TURN_KEY_ID?.trim(),keyToken:process.env.CLOUDFLARE_TURN_KEY_TOKEN?.trim()};}
export function createCloudflareTurnBroker(fetcher:typeof fetch=fetch){
  const cache=new Map<string,Entry>(),inflight=new Map<string,Promise<IceServer[]>>();
  return async(uid:string,config:RelayConfig):Promise<IceServer[]>=>{
    if(!cloudflareRelayConfigured(config))return [];
    const cacheKey=config.keyId+':'+uid;
    const old=cache.get(cacheKey);
    if(old&&old.expiresAt>Date.now()+300000)return old.servers;
    const existing=inflight.get(cacheKey);if(existing)return existing;
    if(inflight.size>=32)return [];
    const request=(async()=>{
      try{
        const response=await fetcher('https://rtc.live.cloudflare.com/v1/turn/keys/'+config.keyId+'/credentials/generate-ice-servers',{
          method:'POST',headers:{Authorization:'Bearer '+config.keyToken,'Content-Type':'application/json'},body:JSON.stringify({ttl}),signal:AbortSignal.timeout(5000),
        });
        if(!response.ok)return old&&old.expiresAt>Date.now()+60000?old.servers:[];
        const data=await response.json() as {iceServers?:IceServer[]};
        if(!Array.isArray(data.iceServers))return [];
        const servers=data.iceServers.flatMap(server=>{
          const urls=(Array.isArray(server.urls)?server.urls:[server.urls]).filter(u=>typeof u==='string'&&/^turns?:turn\.cloudflare\.com:(3478|443|5349|80)(\?transport=(udp|tcp))?$/i.test(u));
          if(!urls.length||typeof server.username!=='string'||!server.username||typeof server.credential!=='string'||!server.credential)return [];
          return [{urls,username:server.username,credential:server.credential}];
        });
        if(servers.length){
          if(cache.size>=limit&&!cache.has(cacheKey))cache.delete(cache.keys().next().value!);
          cache.set(cacheKey,{servers,expiresAt:Date.now()+ttl*1000});
        }
        return servers;
      }catch{return old&&old.expiresAt>Date.now()+60000?old.servers:[];}
    })();
    inflight.set(cacheKey,request);try{return await request;}finally{inflight.delete(cacheKey);}
  };
}
