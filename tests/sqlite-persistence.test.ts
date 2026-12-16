import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {SqlitePairingStorage} from '../src/server/sqlitePairingStorage.ts';
import type {LinkedDeviceRecord} from '../src/server/pairingEngine.ts';
test('sqlite stores device security state and rate limits across process restarts', async () => {
 const dir=mkdtempSync(join(tmpdir(),'paksap-'));
 const filename=join(dir,'pairing.sqlite');
 const now=Date.now();
 const d:LinkedDeviceRecord={deviceId:'mobile',ownerId:'alice',deviceName:'Phone',deviceType:'mobile',browser:'Browser',approxLocation:'',deviceEcdhPub:'public',deviceSignPub:'public',deviceFingerprint:'fp',status:'active',isPrimary:true,linkedAt:now,lastActiveAt:now};
 try{
   let storage=new SqlitePairingStorage(filename);
   await storage.registerPrimaryDevice(d);await storage.checkRateLimit('a',1,60000,now);
   await storage.revokeDevice('alice','mobile',now);storage.close();
   storage=new SqlitePairingStorage(filename);
   assert.equal(await storage.isDeviceRevoked('alice','mobile'),true);
   assert.equal(await storage.checkRateLimit('a',1,60000,now+1),false);
   await assert.rejects(storage.registerPrimaryDevice(d));
   storage.close();
 } finally {rmSync(dir,{recursive:true,force:true});}
});
