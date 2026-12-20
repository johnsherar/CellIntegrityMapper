import type { BrowserContext } from '@playwright/test';
import type { DailyFixture } from '../fakes/daily';
import { TERRARIUM_URL, terrariumTile } from '../fakes/terrarium';

/**
 * Fakes the network this site's data comes from: the daily files from `fx` and flat
 * terrain. Once `signal.on` is false every such request fails, as it would with no signal.
 * Returns the paths asked for, in order.
 */
export async function serveNetwork(context: BrowserContext, fx: DailyFixture) {
  const signal = { on: true };
  const asked: string[] = [];
  await context.route(/\/ocid\//, (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/ocid\//, 'ocid/');
    asked.push(path);
    if (!signal.on) return route.abort('internetdisconnected');
    if (path === 'ocid/manifest.json') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fx.manifest) });
    const text = fx.files.get(path.slice('ocid/'.length));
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
