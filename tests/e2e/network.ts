import type { BrowserContext } from '@playwright/test';
import type { DailyFixture } from '../fakes/daily';
import type { Packed } from '../fakes/packs';
import type { DailyManifest } from '../../src/providers/daily';
import type { MastManifest } from '../../src/providers/osm';
import { TERRARIUM_URL, terrariumTile } from '../fakes/terrarium';

/** What the fake site publishes; a test can replace any of it later on. */
export interface FakeSite {
  daily: DailyFixture;
  /** The daily files as packs too, for keeping them all on the device. */
  cells?: Packed<DailyManifest>;
  /** The weekly masts; without them the site has none. */
  masts?: Packed<MastManifest>;
}

/**
 * Fakes the network this site's data comes from: the files of `site` and flat terrain.
 * Once `signal.on` is false every such request fails, as it would with no signal; packs
 * wait for `hold`, if set. Returns the paths asked for, in order.
 */
export async function serveNetwork(context: BrowserContext, site: FakeSite) {
  const signal = { on: true, hold: null as Promise<void> | null };
  const asked: string[] = [];
  await context.route(/\/(ocid|osm)\//, async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/(ocid|osm)\//, '$1/');
    asked.push(path);
    if (!signal.on) return route.abort('internetdisconnected');
    if (path === 'ocid/manifest.json') return route.fulfill({ json: site.cells?.manifest ?? site.daily.manifest });
    if (path === 'osm/manifest.json' && site.masts) return route.fulfill({ json: site.masts.manifest });
    const pack = site.cells?.packs.get(path.replace(/^ocid\//, '')) ?? site.masts?.packs.get(path.replace(/^osm\//, ''));
    if (pack) {
      await signal.hold;
      return signal.on ? route.fulfill({ status: 200, contentType: 'application/gzip', body: Buffer.from(pack) }) : route.abort('internetdisconnected');
    }
    const text = site.daily.files.get(path.replace(/^ocid\//, ''));
    return text === undefined ? route.fulfill({ status: 404, body: 'Not found' }) : route.fulfill({ status: 200, contentType: 'text/csv', body: text });
  });
  await context.route(TERRARIUM_URL, async (route) => {
    const url = route.request().url();
    asked.push(url.replace(/^.*\/terrarium\//, 'terrain/'));
    if (!signal.on) return route.abort('internetdisconnected');
    const [, z, x, y] = url.match(TERRARIUM_URL)!.map(Number);
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: { 'access-control-allow-origin': '*' },
      body: Buffer.from(await terrariumTile(z, x, y, () => 1600)),
    });
  });
  return { signal, asked };
}
