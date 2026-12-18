/**
 * PAKSAP encrypted local-only message history.
 *
 * Message payloads are encrypted with a non-extractable AES-GCM key stored
 * in IndexedDB on this device. No network APIs or cloud storage are used.
 * This module is a storage primitive; the chat UI must explicitly integrate it.
 */
const DB_NAME = 'paksap-local-history-v1';
const DB_VERSION = 2;
const KEY_STORE = 'keys';
const MESSAGE_STORE = 'messages';
const LEGACY_KEY_ID = 'device-history-key';
const KEY_ID_PREFIX = 'device-history-key:';

export interface LocalHistoryRecord<T = unknown> {
  id: string;
  conversationId: string;
  createdAt: number;
  payload: T;
  ownerId?: string;
}

interface CipherRecord {
  id: string;
  conversationId: string;
  createdAt: number;
  iv: ArrayBuffer;
  ciphertext: ArrayBuffer;
  ownerId?: string;
  keyId?: string;
}

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this browser.'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(KEY_STORE)) db.createObjectStore(KEY_STORE);
      if (!db.objectStoreNames.contains(MESSAGE_STORE)) {
        const store = db.createObjectStore(MESSAGE_STORE, { keyPath: 'id' });
        store.createIndex('conversationId', 'conversationId', { unique: false });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open local history database.'));
    request.onblocked = () => reject(new Error('Local history database upgrade is blocked by another tab.'));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Local history transaction was aborted.'));
    tx.onerror = () => reject(tx.error ?? new Error('Local history transaction failed.'));
  });
}

async function getOrCreateKey(db: IDBDatabase, keyId: string): Promise<CryptoKey> {
  // Read in its own transaction. Do not await crypto.subtle while an IndexedDB
  // transaction is open: browsers may auto-commit an idle transaction.
  {
    const readTx = db.transaction(KEY_STORE, 'readonly');
    const readDone = transactionDone(readTx);
    const existing = await requestResult(readTx.objectStore(KEY_STORE).get(keyId)) as CryptoKey | undefined;
    await readDone;
    if (existing) return existing;
  }

  const generated = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  // add() is atomic across tabs. If another tab won the race, use its key;
  // never overwrite it, because that would make earlier history unreadable.
  const writeTx = db.transaction(KEY_STORE, 'readwrite');
  const writeDone = transactionDone(writeTx);
  try {
    await requestResult(writeTx.objectStore(KEY_STORE).add(generated, keyId));
    await writeDone;
    return generated;
  } catch (error) {
    try { writeTx.abort(); } catch { /* transaction may already be inactive */ }
    const retryTx = db.transaction(KEY_STORE, 'readonly');
    const retryDone = transactionDone(retryTx);
    const winner = await requestResult(retryTx.objectStore(KEY_STORE).get(keyId)) as CryptoKey | undefined;
    await retryDone;
    if (winner) return winner;
    throw error;
  }
}

async function getExistingKey(db: IDBDatabase, keyId: string): Promise<CryptoKey> {
  const tx = db.transaction(KEY_STORE, 'readonly');
  const done = transactionDone(tx);
  const key = await requestResult(tx.objectStore(KEY_STORE).get(keyId)) as CryptoKey | undefined;
  await done;
  if (!key) throw new Error('The local-history encryption key is missing. These messages cannot be decrypted on this device.');
  return key;
}

function aadFor(id: string, conversationId: string, createdAt: number): Uint8Array {
  return new TextEncoder().encode(`${id}\u0000${conversationId}\u0000${createdAt}`);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}
export async function saveLocalMessage<T>(
  record: LocalHistoryRecord<T>, onlyIfAbsent = false
): Promise<boolean> {
  if (!record.id || !record.conversationId) throw new Error('Message and conversation IDs are required.');
  if (!globalThis.crypto?.subtle) throw new Error('WebCrypto is unavailable in this browser context.');
  const db = await openDb();
  try {
    const ownerId = record.ownerId || 'legacy';
    const keyId = ownerId === 'legacy' ? LEGACY_KEY_ID : `${KEY_ID_PREFIX}${ownerId}`;
    const key = await getOrCreateKey(db, keyId);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(JSON.stringify(record.payload));
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aadFor(record.id, record.conversationId, record.createdAt)) },
      key,
      plaintext
    );
    const tx = db.transaction(MESSAGE_STORE, 'readwrite');
    const done = transactionDone(tx);
    const store=tx.objectStore(MESSAGE_STORE);
    if(onlyIfAbsent && await requestResult(store.getKey(record.id))!==undefined){await done;return false;}
    await requestResult(store.put({
      id: record.id,
      conversationId: record.conversationId,
      createdAt: record.createdAt,
      iv: iv.buffer,
      ciphertext,
      ownerId,
      keyId
    } satisfies CipherRecord));
    await done;
    return true;
  } finally {
    db.close();
  }
}

export async function readLocalMessages<T = unknown>(
  conversationId: string,
  ownerId?: string
): Promise<Array<LocalHistoryRecord<T>>> {
  if (!globalThis.crypto?.subtle) throw new Error('WebCrypto is unavailable in this browser context.');
  const db = await openDb();
  try {
    const tx = db.transaction(MESSAGE_STORE, 'readonly');
    const done = transactionDone(tx);
    const index = tx.objectStore(MESSAGE_STORE).index('conversationId');
    const rows = await requestResult(index.getAll(IDBKeyRange.only(conversationId))) as CipherRecord[];
    await done;
    const filteredRows = ownerId ? rows.filter((row) => row.ownerId === ownerId || (!row.ownerId && ownerId === 'legacy')) : rows;
    const decoded = await Promise.all(filteredRows.map(async row => {
      const keyId = row.keyId || LEGACY_KEY_ID;
      const key = await getExistingKey(db, keyId);
      const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(new Uint8Array(row.iv)), additionalData: toArrayBuffer(aadFor(row.id, row.conversationId, row.createdAt)) },
        key,
        row.ciphertext
      );
      return {
        id: row.id,
        conversationId: row.conversationId,
        createdAt: row.createdAt,
        ownerId: row.ownerId,
        payload: JSON.parse(new TextDecoder().decode(plaintext)) as T
      };
    }));
    return decoded.sort((a, b) => a.createdAt - b.createdAt);
  } finally {
    db.close();
  }
}

export async function deleteLocalMessage(id: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(MESSAGE_STORE, 'readwrite');
    const done = transactionDone(tx);
    await requestResult(tx.objectStore(MESSAGE_STORE).delete(id));
    await done;
  } finally {
    db.close();
  }
}

export async function clearLocalHistory(conversationId?: string, ownerId?: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(MESSAGE_STORE, 'readwrite');
    const done = transactionDone(tx);
    const store = tx.objectStore(MESSAGE_STORE);
    const rows = conversationId
      ? await requestResult(store.index('conversationId').getAll(IDBKeyRange.only(conversationId))) as CipherRecord[]
      : await requestResult(store.getAll()) as CipherRecord[];
    const matching = ownerId ? rows.filter((row) => row.ownerId === ownerId) : rows;
    await Promise.all(matching.map((row) => requestResult(store.delete(row.id))));
    await done;
  } finally {
    db.close();
  }
}

/** Export only the selected account's locally encrypted records; never upload here. */
export async function readLocalOwnerRecords(ownerId:string):Promise<LocalHistoryRecord[]> {
  if(!ownerId)throw new Error('Choose an account first.');
  const db=await openDb();
  try{
    const tx=db.transaction(MESSAGE_STORE,'readonly'),done=transactionDone(tx);
    // Capture the complete encrypted row set in one read transaction. Reading
    // conversations separately can mix records from different moments in time.
    const rows=(await requestResult(tx.objectStore(MESSAGE_STORE).getAll()) as CipherRecord[]).filter(r=>r.ownerId===ownerId);
    await done;
    const keys=new Map<string,Promise<CryptoKey>>();
    const records:LocalHistoryRecord[]=[];
    for(const row of rows){
      const keyId=row.keyId||LEGACY_KEY_ID;
      if(!keys.has(keyId))keys.set(keyId,getExistingKey(db,keyId));
      const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:row.iv,additionalData:toArrayBuffer(aadFor(row.id,row.conversationId,row.createdAt))},await keys.get(keyId)!,row.ciphertext);
      records.push({id:row.id,conversationId:row.conversationId,createdAt:row.createdAt,ownerId,payload:JSON.parse(new TextDecoder().decode(plaintext))});
    }
    return records;
  }finally{db.close();}
}

/** Compare-and-swap an encrypted row across tabs. Crypto runs outside the
 * IDB transaction; the random IV is the version token. Never resurrect a
 * deleted row. undefined means no change; null means delete. */
export async function mutateLocalMessage<T>(id:string, ownerId:string, update:(payload:T)=>T|null|undefined):Promise<{changed:boolean;payload?:T|null}> {
  const db=await openDb();
  try {
    for(let attempt=0;attempt<8;attempt++){
      const read=db.transaction(MESSAGE_STORE,'readonly'),rd=transactionDone(read);
      const row=await requestResult(read.objectStore(MESSAGE_STORE).get(id)) as CipherRecord|undefined;
      await rd;
      if(!row||row.ownerId!==ownerId)return {changed:false};
      const key=await getExistingKey(db,row.keyId||LEGACY_KEY_ID);
      const aad=toArrayBuffer(aadFor(row.id,row.conversationId,row.createdAt));
      const decoded=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:row.iv,additionalData:aad},key,row.ciphertext))) as T;
      const next=update(decoded);
      if(next===undefined)return {changed:false,payload:decoded};
      const iv=toArrayBuffer(crypto.getRandomValues(new Uint8Array(12)));
      const ciphertext=next===null?null:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,new TextEncoder().encode(JSON.stringify(next)));
      const tx=db.transaction(MESSAGE_STORE,'readwrite'),done=transactionDone(tx),store=tx.objectStore(MESSAGE_STORE);
      const latest=await requestResult(store.get(id)) as CipherRecord|undefined;
      if(!latest||latest.ownerId!==ownerId){await done;return {changed:false};}
      const prior=new Uint8Array(row.iv),current=new Uint8Array(latest.iv);
      if(prior.length!==current.length||!prior.every((v,i)=>v===current[i])){await done;continue;}
      if(next===null)await requestResult(store.delete(id));
      else await requestResult(store.put({...row,iv,ciphertext:ciphertext!} satisfies CipherRecord));
      await done;
      return {changed:true,payload:next};
    }
    throw new Error('The recording changed on another tab. Please try again.');
  }finally{db.close();}
}

/** Commit a validated account snapshot in one IndexedDB transaction. Other
 * accounts' rows and encryption keys are never replaced. Without explicit
 * consent, only an empty or identical/subset vault may be restored. */
export async function restoreLocalOwnerSnapshot(ownerId:string,records:LocalHistoryRecord[],replaceExisting=false):Promise<void>{
  if(!ownerId||records.some(r=>r.ownerId!==ownerId)||new Set(records.map(r=>r.id)).size!==records.length)throw new Error('Backup record owner mismatch.');
  const db=await openDb();
  try{
    const read=db.transaction(MESSAGE_STORE,'readonly'),readDone=transactionDone(read);
    const before=(await requestResult(read.objectStore(MESSAGE_STORE).getAll()) as CipherRecord[]).filter(r=>r.ownerId===ownerId);
    await readDone;
    const incoming=new Map(records.map(r=>[r.id,r]));
    if(!replaceExisting){
      for(const row of before){
        const next=incoming.get(row.id);
        const key=await getExistingKey(db,row.keyId||LEGACY_KEY_ID);
        const payload=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:row.iv,additionalData:toArrayBuffer(aadFor(row.id,row.conversationId,row.createdAt))},key,row.ciphertext)));
        if(!next||next.conversationId!==row.conversationId||next.createdAt!==row.createdAt||JSON.stringify(next.payload)!==JSON.stringify(payload))throw new Error('This device has other local data. Sign in to this account, save a backup of it first, and confirm replacement to restore the saved snapshot.');
      }
    }
    const keyId=KEY_ID_PREFIX+ownerId,key=await getOrCreateKey(db,keyId);
    const prepared:CipherRecord[]=[];
    for(const record of records){
      const iv=toArrayBuffer(crypto.getRandomValues(new Uint8Array(12)));
      const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:toArrayBuffer(aadFor(record.id,record.conversationId,record.createdAt))},key,new TextEncoder().encode(JSON.stringify(record.payload)));
      prepared.push({id:record.id,conversationId:record.conversationId,createdAt:record.createdAt,ownerId,keyId,iv,ciphertext});
    }
    const tx=db.transaction(MESSAGE_STORE,'readwrite'),done=transactionDone(tx),store=tx.objectStore(MESSAGE_STORE);
    try{
      const all=await requestResult(store.getAll()) as CipherRecord[],current=all.filter(r=>r.ownerId===ownerId);
      // Stop if messages changed while cryptographic preparation was running.
      const versions=new Map(before.map(r=>[r.id,new Uint8Array(r.iv)]));
      if(current.length!==before.length||current.some(r=>{const prior=versions.get(r.id),iv=new Uint8Array(r.iv);return !prior||prior.length!==iv.length||iv.some((v,i)=>v!==prior[i]);}))throw new Error('Local data changed during restore. Close other PAKSAP tabs and retry.');
      if(all.some(r=>r.ownerId!==ownerId&&incoming.has(r.id)))throw new Error('Backup record conflicts with another account.');
      for(const row of current)if(!incoming.has(row.id))store.delete(row.id);
      for(const row of prepared)store.put(row);
      await done;
    }catch(error){try{tx.abort();}catch{/* transaction already closed */}await done.catch(()=>{});throw error;}
  }finally{db.close();}
}
