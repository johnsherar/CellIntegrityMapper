/**
 * Where saved offline areas keep their files. In a browser that is Cache Storage, which
 * the service worker reads as well. The apps keep them in IndexedDB instead, behind the
 * same small interface: the iOS app's web view can lose `caches` between launches
 * (WebKit bug 217722) and runs no service worker, so Cache Storage buys nothing there.
 */
import { isNativeApp } from './platform';

/** Saved areas' files, by URL; shared with the service worker (src/service-worker.js). */
export const OFFLINE_CACHE = 'cim-offline-v1';

/** The part of a Cache that saved areas use. */
export interface StoreCache {
  match(req: RequestInfo | URL, opts?: CacheQueryOptions): Promise<Response | undefined>;
  put(req: RequestInfo | URL, res: Response): Promise<void>;
  delete(req: RequestInfo | URL): Promise<boolean>;
  keys(): Promise<ReadonlyArray<{ url: string }>>;
}

/** The part of CacheStorage that saved areas use. */
export interface Store {
  open(name: string): Promise<StoreCache>;
}

const urlOf = (req: RequestInfo | URL) => (typeof req === 'string' ? req : req instanceof URL ? req.href : req.url);
const bare = (url: string) => url.split('?')[0];

interface Entry {
  cache: string;
  url: string;
  /** The URL without its query: what ignoreSearch matches on. */
  bare: string;
  status: number;
  type: string | null;
  body: ArrayBuffer;
  saved: number;
}

const DB_NAME = 'cim-offline';
const ENTRIES = 'entries';

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Cache Storage's interface on IndexedDB: responses kept with their status and type. */
export function idbStore(idb: IDBFactory = indexedDB, now: () => number = Date.now): Store {
  let db: Promise<IDBDatabase> | null = null;
  const connect = () => {
    db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const open = idb.open(DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(ENTRIES, { keyPath: ['cache', 'url'] }).createIndex('bare', ['cache', 'bare']);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    }).catch((err) => {
      db = null; // Try again next time.
      throw err;
    });
    return db;
  };
  /** Runs `fn` in a transaction and resolves once it has committed. */
  const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => Promise<T>): Promise<T> => {
    const tx = (await connect()).transaction(ENTRIES, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new DOMException('The save was cut short.', 'AbortError'));
    });
    // If `fn` fails, its error is the one reported, and the transaction's goes unheard.
    done.catch(() => {});
    const result = await fn(tx.objectStore(ENTRIES));
    await done;
    return result;
  };

  return {
    async open(name: string): Promise<StoreCache> {
      return {
        async match(req, opts = {}) {
          const url = urlOf(req);
          let entry = await run('readonly', (s) => request<Entry | undefined>(s.get([name, url])));
          if (!entry && opts.ignoreSearch) {
            const all = await run('readonly', (s) => request<Entry[]>(s.index('bare').getAll([name, bare(url)])));
            entry = all.sort((a, b) => b.saved - a.saved)[0];
          }
          return entry && new Response(entry.body, { status: entry.status, headers: entry.type ? { 'content-type': entry.type } : {} });
        },
        async put(req, res) {
          // Read the body first: a transaction closes when it has nothing left to wait for.
          const body = await res.arrayBuffer();
          const url = urlOf(req);
          const entry: Entry = { cache: name, url, bare: bare(url), status: res.status, type: res.headers.get('content-type'), body, saved: now() };
          await run('readwrite', (s) => request(s.put(entry)));
        },
        async delete(req) {
          const key = [name, urlOf(req)];
          return run('readwrite', async (s) => {
            const had = (await request(s.count(key))) > 0;
            if (had) await request(s.delete(key));
            return had;
          });
        },
        async keys() {
          // Arrays sort after strings, so this spans every [name, url].
          const keys = await run('readonly', (s) => request(s.getAllKeys(IDBKeyRange.bound([name], [name, []]))));
          return keys.map((k) => ({ url: (k as [string, string])[1] }));
        },
      };
    },
  };
}

let appStore: Store | null = null;

/** The store saved areas use here, or null if there is none. */
export function offlineStore(): Store | null {
  if (!isNativeApp() && typeof caches !== 'undefined') return caches;
  if (typeof indexedDB === 'undefined') return null;
  return (appStore ??= idbStore());
}
