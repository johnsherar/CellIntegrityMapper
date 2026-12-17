import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { dailyFixture, dailySite, type DailyFixture } from '../fakes/daily';
import { destination } from '../../src/lib/geo';
import { TERRARIUM_URL, terrariumTile } from '../fakes/terrarium';

// These tests need the app's service worker, which the other tests block
// (playwright.config.ts). Requests the worker answers never reach page.route(), so the
// fakes are routed on the context, which also sees the requests the worker makes itself.
// Dates in the panels follow the browser's locale and time zone.
test.use({ serviceWorkers: 'allow', locale: 'en-US', timezoneId: 'America/Denver' });

test.beforeEach(async ({ context }) => {
  await context.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, (route) => route.abort());
});

const OBS = { lat: 39.7392, lon: -104.9903 };

// Node's Buffer (a Uint8Array), without pulling @types/node into the typecheck.
declare const Buffer: { from(bytes: Uint8Array): Uint8Array };

/** Waits until the service worker answers for the page, as it does on every later visit. */
async function workerInControl(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
}

/**
 * Fakes the network this site's data comes from: the daily files from `fx` and flat
 * terrain. Once `signal.on` is false every such request fails, as it would with no signal.
 * Returns the paths asked for, in order.
 */
async function serveNetwork(context: BrowserContext, fx: DailyFixture) {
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

test('once visited, the app opens with no signal and finds places from its own list', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.locator('.tower-row').first()).toBeVisible();
  await workerInControl(page);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.tower-row').first()).toBeVisible();
  await expect(page.locator('.demo-badge')).toContainText('DEMO DATA');

  // A ZIP code, from the list the app keeps: no address search needed.
  const search = page.getByLabel('Search address or coordinates');
  await search.fill('80401');
  await search.press('Enter');
  await expect(page.locator('.observer-label')).toHaveText('80401 · Golden, CO');

  // Anything else needs the address search; without it, the app's own list offers its best guesses.
  await search.fill('Springfield');
  await search.press('Enter');
  const results = page.getByRole('listbox', { name: 'Search results' });
  await expect(results.getByRole('button')).toHaveText(['Springfield, MO', 'Springfield, IL', 'Springfield, MA', 'Springfield, OH', 'Springfield, OR', 'Springfield, TN']);
  await expect(page.locator('.location')).toContainText("The address search could not be reached, so these come from the app's own list of US places.");
  await results.getByRole('button', { name: 'Springfield, IL' }).click();
  await expect(page.locator('.observer-label')).toHaveText('Springfield, IL');
  expect(errors).toEqual([]);
});

test('a saved area keeps its towers and terrain for use with no signal', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // One AT&T site 3 km away.
  const fx = dailyFixture(dailySite(destination(OBS, 45, 3000), 310, 410, 1001));
  const net = await serveNetwork(context, fx);
  await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);
  const status = page.locator('.source .status');
  await expect(status).toContainText('Daily OpenCelliD files from Dec 17, 2026: 3 cells → 1 tower within 12 km.');
  await workerInControl(page);

  await page.getByRole('button', { name: /^Offline/ }).click();
  const save = page.locator('.save-area');
  await save.getByRole('radio', { name: '12 km' }).click();
  await expect(save).toContainText('Around Near Denver, CO');
  await expect(save).toContainText(/About [\d.]+ [KM]B: 3 cells in 1 tile, 9 terrain tiles\./);
  await save.getByRole('button', { name: 'Save for offline use' }).click();
  await expect(save.locator('.good')).toContainText(/^Saved Near Denver, CO: [\d.]+ [KM]B\.$/);
  const area = page.locator('.area');
  await expect(area).toHaveCount(1);
  await expect(area).toContainText('Near Denver, CO');
  await expect(area).toContainText('12 km');
  await expect(area).toContainText('cells from Dec 17');
  await expect(area).toContainText('Up to date');
  const saved = await page.evaluate(async () => (await (await caches.open('cim-offline-v1')).keys()).map((r) => r.url));
  expect(saved.filter((u) => u.includes('/ocid/')).map((u) => u.replace(/^.*\/ocid\//, 'ocid/'))).toEqual(['ocid/manifest.json', 'ocid/t/159/-420.csv.gz?v=20261217T120500Z']);
  expect(saved.filter((u) => u.includes('/terrarium/'))).toHaveLength(9);

  // No signal: the page, the daily files and the terrain all come from the device.
  net.signal.on = false;
  await context.setOffline(true);
  const before = net.asked.length;
  await page.reload();
  await expect(status).toContainText('Daily OpenCelliD files from Dec 17, 2026: 3 cells → 1 tower within 12 km.');
  await expect(page.locator('.tower-row')).toHaveCount(1);
  await expect(page.locator('.tower-row')).toContainText('AT&T');
  await expect(page.locator('.terrain-note')).toContainText('Estimates include terrain for the 1 most promising tower.');
  // Only the manifest is asked of the network (it may be newer); tiles never change, so the saved copy serves.
  expect(net.asked.slice(before).filter((p) => p !== 'ocid/manifest.json')).toEqual([]);

  // Deleting the area frees what it kept.
  await page.getByRole('button', { name: /^Offline/ }).click();
  await area.getByRole('button', { name: 'Delete' }).click();
  await area.getByRole('button', { name: 'Delete Near Denver, CO?' }).click();
  await expect(page.locator('.area')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => (await (await caches.open('cim-offline-v1')).keys()).map((r) => r.url))).toEqual([]);
  expect(errors).toEqual([]);
});
