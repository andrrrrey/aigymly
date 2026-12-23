'use client';

// Small async key-value store on IndexedDB. Never throws: when IndexedDB is
// blocked or hangs (private modes, in-app browsers, some iOS versions) it falls
// back to memory for the current session, like safeStorage does.
//
// Keys:
//   user                    last signed-in profile (without the avatar image)
//   u:<userId>:...          cached data, removed on sign-out
//   outbox:<userId>:<id>    changes the server has not confirmed yet

const DB_NAME = 'aigymly-v1'; // bump the suffix when the stored shape changes
const STORE = 'kv';
const TIMEOUT_MS = 1000;

const memory = new Map<string, unknown>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), TIMEOUT_MS);
      const finish = (db: IDBDatabase | null) => {
        clearTimeout(timer);
        resolve(db);
      };
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => {
          const db = req.result;
          // iOS may drop the connection while the app is suspended: reopen lazily.
          db.onclose = () => { dbPromise = null; };
          db.onversionchange = () => { db.close(); dbPromise = null; };
          finish(db);
        };
        req.onerror = () => finish(null);
      } catch {
        finish(null);
      }
    });
  }
  return dbPromise;
}

async function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
  isRetry = false
): Promise<{ ok: true; value: T } | { ok: false }> {
  const db = await openDb();
  if (!db) return { ok: false };
  try {
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE, mode);
      const req = work(tx.objectStore(STORE));
      const timer = mode === 'readonly' ? setTimeout(() => resolve({ ok: false }), TIMEOUT_MS) : undefined;
      tx.oncomplete = () => { clearTimeout(timer); resolve({ ok: true, value: req.result }); };
      tx.onabort = tx.onerror = () => { clearTimeout(timer); resolve({ ok: false }); };
    });
  } catch {
    // transaction() throws when the connection has been closed underneath us.
    dbPromise = null;
    return isRetry ? { ok: false } : run(mode, work, true);
  }
}

const prefixRange = (prefix: string) => IDBKeyRange.bound(prefix, prefix + '\uffff');

export const localCache = {
  async get<T>(key: string): Promise<T | undefined> {
    if (memory.has(key)) return memory.get(key) as T;
    const res = await run('readonly', (s) => s.get(key));
    return res.ok ? (res.value as T | undefined) : undefined;
  },

  async set(key: string, value: unknown): Promise<void> {
    const res = await run('readwrite', (s) => s.put(value, key));
    if (res.ok) memory.delete(key);
    else memory.set(key, value);
  },

  async del(key: string): Promise<void> {
    memory.delete(key);
    await run('readwrite', (s) => s.delete(key));
  },

  async delPrefix(prefix: string): Promise<void> {
    Array.from(memory.keys()).forEach((k) => k.startsWith(prefix) && memory.delete(k));
    await run('readwrite', (s) => s.delete(prefixRange(prefix)));
  },

  async values<T>(prefix: string): Promise<T[]> {
    const res = await run('readonly', (s) => s.getAll(prefixRange(prefix)));
    const fromMemory = Array.from(memory.entries())
      .filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => v as T);
    return [...(res.ok ? (res.value as T[]) : []), ...fromMemory];
  },
};

export const userCachePrefix = (userId: string) => `u:${userId}:`;
