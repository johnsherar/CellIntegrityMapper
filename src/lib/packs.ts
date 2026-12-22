/**
 * Reads the towers and masts kept on this device. The site publishes each data set twice:
 * as map tiles, for a search that needs a few, and as packs (scripts/packs.mjs), each
 * holding the tiles of a 5° square, so that the whole country fits in a couple of hundred
 * files. src/lib/nationwide.ts downloads the packs; this finds single tiles in them.
 */
import { offlineStore, type Store } from './offline-store';

/** Where the packs and their manifests are kept: apart from saved areas, which tidy their own. */
export const PACK_CACHE = 'cim-packs-v1';
/** The pack layout this app reads. */
export const PACK_FORMAT = 1;
/** Packs kept unzipped in memory, at most 3–4 MB each: a wide search can touch four. */
const OPEN_PACKS = 6;

/** The packs of a data set, in its manifest. */
export interface PackList {
  format: number;
  /** Tiles along each side of a pack. */
  side: number;
  /** All of them together, bytes. */
  bytes: number;
  /** Keyed "row/col", counted in packs: the hash in the file's name, and its size in bytes. */
  files: Record<string, [hash: string, bytes: number]>;
}

/** What the manifests of the cells and of the masts have in common. */
export interface PackedManifest {
  version: string;
  /** Cells or masts per tile, keyed "row/col". */
  tiles: Record<string, number>;
  packs?: PackList;
}

/** A data set kept on this device. */
export interface KeptSet<M extends PackedManifest> {
  manifest: M;
  /** The lines of one tile; rejects if its pack is not here. */
  tile(key: string): Promise<string>;
}

/** The packs of a manifest, if it has any that this app can read. */
export const packList = (m: PackedManifest | null | undefined): PackList | null => (m?.packs?.format === PACK_FORMAT && m.packs.side > 0 ? m.packs : null);

export const packUrl = (base: string, key: string, hash: string) => `${base}p/${key}.${hash}.gz`;

/** The key of the pack holding a tile. */
export function packKeyOf(tile: string, side: number): string {
  const [row, col] = tile.split('/').map(Number);
  return `${Math.floor(row / side)}/${Math.floor(col / side)}`;
}

export const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

/** The text in `bytes`, gzipped or not: some servers unzip a .gz file as they send it. */
export async function gunzipText(bytes: Uint8Array): Promise<string> {
  if (!isGzip(bytes)) return new TextDecoder().decode(bytes);
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/** The lines of one tile in a pack's text, or null if it has none. */
export function tileLines(pack: string, tile: string): string | null {
  const mark = `\n#${tile}\n`;
  const at = pack.indexOf(mark);
  if (at < 0) return null;
  const start = at + mark.length;
  const end = pack.indexOf('\n#', start - 1);
  return end < 0 ? null : pack.slice(start, Math.max(start, end));
}

// ---- reading ----------------------------------------------------------------------------

/** What has been read from each store: manifests by base URL, and the packs last opened. */
interface Opened {
  sets: Map<string, KeptSet<PackedManifest>>;
  packs: Map<string, Promise<string>>;
}
let opened = new WeakMap<Store, Opened>();

/** Forgets what was read from the device, after a change there. */
export function forgetKept(): void {
  opened = new WeakMap();
}

/** The data set published at `base` (the folder of its manifest.json), if it is kept on this device. */
export async function keptSet<M extends PackedManifest>(base: string, store: Store | null = offlineStore()): Promise<KeptSet<M> | null> {
  if (!store) return null;
  let mem = opened.get(store);
  if (!mem) opened.set(store, (mem = { sets: new Map(), packs: new Map() }));
  const known = mem.sets.get(base);
  if (known) return known as KeptSet<M>;

  const { packs } = mem;
  let manifest: M;
  try {
    const cache = await store.open(PACK_CACHE);
    const res = await cache.match(`${base}manifest.json`);
    if (!res) return null;
    manifest = (await res.json()) as M;
  } catch {
    return null; // storage switched off, or a damaged copy: carry on without it
  }
  const list = packList(manifest);
  if (!list) return null;

  const text = (url: string): Promise<string> => {
    let t = packs.get(url);
    if (t) packs.delete(url); // back in as the most recently used
    else {
      t = (async () => {
        const res = await (await store.open(PACK_CACHE)).match(url);
        if (!res) throw new Error('This part of the map is not on the device yet.');
        return gunzipText(new Uint8Array(await res.arrayBuffer()));
      })();
      t.catch(() => packs.delete(url));
    }
    packs.set(url, t);
    while (packs.size > OPEN_PACKS) packs.delete(packs.keys().next().value!);
    return t;
  };
  const set: KeptSet<M> = {
    manifest,
    async tile(key) {
      const pack = packKeyOf(key, list.side);
      const file = list.files[pack];
      const lines = file && tileLines(await text(packUrl(base, pack, file[0])), key);
      if (typeof lines !== 'string') throw new Error('This part of the map is not on the device.');
      return lines;
    },
  };
  mem.sets.set(base, set as KeptSet<PackedManifest>);
  return set;
}
