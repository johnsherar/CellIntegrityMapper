/**
 * A stand-in for the browser's Cache Storage, for unit tests in Node: entries keyed by
 * URL, matched with or without the query string.
 */
const urlOf = (req: RequestInfo | URL) => (typeof req === 'string' ? req : req instanceof URL ? req.href : req.url);

export class FakeCache {
  readonly entries = new Map<string, Response>();

  /** `fetchImpl` answers addAll(), as the network would. */
  constructor(private readonly fetchImpl: (req: RequestInfo) => Promise<Response> = (req) => fetch(req)) {}

  async match(req: RequestInfo | URL, opts: CacheQueryOptions = {}): Promise<Response | undefined> {
    const url = urlOf(req);
    const hit = this.entries.get(url);
    if (hit) return hit.clone();
    if (!opts.ignoreSearch) return undefined;
    const bare = url.split('?')[0];
    for (const [k, v] of this.entries) if (k.split('?')[0] === bare) return v.clone();
    return undefined;
  }

  async put(req: RequestInfo | URL, res: Response): Promise<void> {
    // Like the real thing: what goes in is read to the end, and a clone is kept.
    const body = await res.arrayBuffer();
    this.entries.set(urlOf(req), new Response(body, { status: res.status, headers: res.headers }));
  }

  async delete(req: RequestInfo | URL): Promise<boolean> {
    return this.entries.delete(urlOf(req));
  }

  /** Fetches every request and keeps the answers; keeps none if any fails, like the real thing. */
  async addAll(reqs: RequestInfo[]): Promise<void> {
    const answers = await Promise.all(
      reqs.map(async (req) => {
        const res = await this.fetchImpl(req);
        if (!res.ok) throw new TypeError(`${urlOf(req)} answered ${res.status}`);
        return [req, res] as const;
      }),
    );
    for (const [req, res] of answers) await this.put(req, res);
  }

  async keys(): Promise<Request[]> {
    return [...this.entries.keys()].map((u) => new Request(u));
  }
}

export class FakeCacheStorage {
  readonly caches = new Map<string, FakeCache>();

  /** `fetchImpl` answers the caches' addAll(). */
  constructor(private readonly fetchImpl?: (req: RequestInfo) => Promise<Response>) {}

  async open(name: string): Promise<FakeCache> {
    if (!this.caches.has(name)) this.caches.set(name, new FakeCache(this.fetchImpl));
    return this.caches.get(name)!;
  }

  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }

  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }

  /** As the real type, for code that takes a CacheStorage. */
  get asCacheStorage(): CacheStorage {
    return this as unknown as CacheStorage;
  }
}

/** A stand-in for localStorage. */
export function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)) };
}
