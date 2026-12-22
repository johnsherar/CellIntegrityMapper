import { expect, test, type Page } from '@playwright/test';
import { dailyFixture, dailySite } from '../fakes/daily';
import { destination } from '../../src/lib/geo';
import { packedDaily, packedMasts } from '../fakes/packs';
import { serveNetwork } from './network';

// These tests need the app's service worker, which the other tests block
// (playwright.config.ts). Requests the worker answers never reach page.route(), so the
// fakes are routed on the context, which also sees the requests the worker makes itself.
// Dates in the panels follow the browser's locale and time zone.
test.use({ serviceWorkers: 'allow', locale: 'en-US', timezoneId: 'America/Denver' });

test.beforeEach(async ({ context }) => {
  await context.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, (route) => route.abort());
});

const OBS = { lat: 39.7392, lon: -104.9903 };

/** Waits until the service worker answers for the page, as it does on every later visit. */
async function workerInControl(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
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
  const net = await serveNetwork(context, { daily: fx });
  await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);
  const status = page.locator('.source .status');
  await expect(status).toContainText('Daily OpenCelliD files from Dec 17, 2026: 3 cells → 1 tower within 12 km.');
  await workerInControl(page);

  await page.getByRole('button', { name: /^Offline/ }).click();
  const save = page.locator('.save-area');
  await save.getByRole('radio', { name: '12 km' }).click();
  await expect(save).toContainText('Around Near Denver, CO');
  await expect(save).toContainText(/About [\d.]+ [KM]B: 3 cells in 1 tile, 9 terrain tiles\./);
  await save.getByRole('button', { name: 'Save this area' }).click();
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

test('the first visit keeps every tower on the device, so a search anywhere works with no signal', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const MIAMI = { lat: 25.7617, lon: -80.1918 };
  const daily = dailyFixture([
    ...dailySite(destination(OBS, 45, 3000), 310, 410, 1001),
    ...dailySite({ lat: 41.2565, lon: -95.9345 }, 310, 410, 2002), // Omaha
    ...dailySite(destination(MIAMI, 200, 2000), 311, 480, 3003),
  ]);
  const masts = packedMasts(
    [
      { id: 1, lat: 39.75, lon: -105, tags: { man_made: 'mast' } },
      { id: 2, lat: 25.77, lon: -80.2, tags: { man_made: 'tower' } },
    ],
    '2026-12-16T04:00:00Z',
  );
  const net = await serveNetwork(context, { daily, cells: packedDaily(daily), masts });
  let release!: () => void;
  net.signal.hold = new Promise((r) => (release = r));
  await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);
  const status = page.locator('.source .status');
  await expect(status).toContainText('3 cells → 1 tower within 12 km.');
  await workerInControl(page);

  // The download starts by itself, once the search is done, and shows how far it is.
  const heading = page.getByRole('button', { name: /^Offline/ });
  await expect(heading).toContainText('0%');
  await heading.click();
  const all = page.locator('.all-towers');
  await expect(all).toContainText('Downloading all the tower data for the United States, so that searches work anywhere there with no signal.');
  await expect(all.getByRole('progressbar', { name: 'Downloading all towers' })).toHaveAttribute('aria-valuenow', '0');
  release();
  await expect(heading).toContainText('Ready');
  await expect(all).toContainText('All the tower data for the United States is on this device. Searches anywhere there work with no signal.');
  await expect(all).toContainText(/9 cells from Dec 17 and 2 masts from Dec 15, \d+ KB\./); // Dec 15 in Denver
  await expect(all).toContainText(/Updates weekly while the app is open and has a connection, up to \d+ KB each time\./);
  expect(net.asked.filter((p) => p.includes('/p/')).map((p) => p.replace(/\..*/, ''))).toEqual(['ocid/p/7/-21', 'osm/p/7/-21', 'ocid/p/8/-20', 'ocid/p/5/-17', 'osm/p/5/-17']);
  // An area to save is its terrain alone now.
  await page.getByRole('radio', { name: '12 km' }).click();
  await expect(page.locator('.save-area')).toContainText(/About \d+ KB: 9 terrain tiles\./);
  // The terrain around the search is kept as well.
  await expect.poll(() => page.evaluate(async () => (await (await caches.open('cim-terrain-v1')).keys()).length)).toBeGreaterThanOrEqual(9);

  // No signal: the towers where the page opens, and somewhere never looked at before.
  net.signal.on = false;
  await context.setOffline(true);
  const before = net.asked.length;
  await page.reload();
  await expect(status).toContainText('3 cells → 1 tower within 12 km.');
  await expect(page.locator('.terrain-note')).toContainText('Estimates include terrain for the 1 most promising tower.');
  await expect(page.locator('.source')).toContainText('They are all on this device, so searches need no connection.');
  await page.getByRole('checkbox', { name: /Show masts mapped in OpenStreetMap/ }).check();
  await expect(page.locator('.leaflet-marker-pane .st-icon')).toHaveCount(1);
  const search = page.getByLabel('Search address or coordinates');
  await search.fill(`${MIAMI.lat}, ${MIAMI.lon}`);
  await search.press('Enter');
  await expect(page.locator('.tower-row')).toHaveCount(1);
  await expect(page.locator('.tower-row')).toContainText('Verizon');
  await expect(status).toContainText('Daily OpenCelliD files from Dec 17, 2026: 3 cells → 1 tower within 12 km.');
  await expect(page.locator('.leaflet-marker-pane .st-icon')).toHaveCount(1);
  await expect(page.locator('.terrain-note')).toContainText('Terrain data unavailable, so signal estimates ignore hills.');
  expect(net.asked.slice(before).filter((p) => !p.startsWith('terrain/'))).toEqual([]);

  // Back in reach: the hills there are filled in without asking again.
  net.signal.on = true;
  await context.setOffline(false);
  await expect(page.locator('.terrain-note')).toContainText('Estimates include terrain for the 1 most promising tower.');
  expect(net.asked.slice(before).filter((p) => !p.startsWith('terrain/'))).toEqual([]);
  expect(errors).toEqual([]);
});
