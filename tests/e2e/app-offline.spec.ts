import { expect, test, type Page } from '@playwright/test';
import { dailyFixture, dailySite } from '../fakes/daily';
import { destination } from '../../src/lib/geo';
import { packedDaily } from '../fakes/packs';
import { serveNetwork, type FakeSite } from './network';

// The Android and iOS apps run no service worker and keep their data in IndexedDB
// (src/lib/offline-store.ts), which the app reads itself. This runs the web build the same
// way: service workers are blocked (playwright.config.ts) and the page has no Cache
// Storage. The app's own files stay reachable, as they are in the apps.
test.use({ locale: 'en-US', timezoneId: 'America/Denver' });

test.beforeEach(async ({ page, context }) => {
  await context.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, (route) => route.abort());
  await page.addInitScript(() => {
    delete (window as { caches?: CacheStorage }).caches;
  });
});

const OBS = { lat: 39.7392, lon: -104.9903 };

/** The URLs in one part of the apps' store: by default, those of saved areas. */
const savedUrls = (page: Page, cache = 'cim-offline-v1') =>
  page.evaluate(
    (cache) =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('cim-offline');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const keys = open.result.transaction('entries').objectStore('entries').getAllKeys();
          keys.onsuccess = () => {
            resolve((keys.result as [string, string][]).filter((k) => k[0] === cache).map((k) => k[1]).sort());
            open.result.close();
          };
          keys.onerror = () => reject(keys.error);
        };
      }),
    cache,
  );

test('without a service worker, a saved area still serves its towers and terrain', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const fx = dailyFixture(dailySite(destination(OBS, 45, 3000), 310, 410, 1001));
  const net = await serveNetwork(context, { daily: fx });
  await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);
  const status = page.locator('.source .status');
  await expect(status).toContainText('Daily OpenCelliD files from Dec 17, 2026: 3 cells → 1 tower within 12 km.');
  expect(await page.evaluate(() => typeof caches)).toBe('undefined');

  await page.getByRole('button', { name: /^Offline/ }).click();
  const save = page.locator('.save-area');
  await save.getByRole('radio', { name: '12 km' }).click();
  await save.getByRole('button', { name: 'Save this area' }).click();
  await expect(save.locator('.good')).toContainText(/^Saved Near Denver, CO: [\d.]+ [KM]B\.$/);
  const saved = await savedUrls(page);
  expect(saved.filter((u) => u.includes('/ocid/')).map((u) => u.replace(/^.*\/ocid\//, 'ocid/'))).toEqual(['ocid/manifest.json', 'ocid/t/159/-420.csv.gz?v=20261217T120500Z']);
  expect(saved.filter((u) => u.includes('/terrarium/'))).toHaveLength(9);

  // No signal for data. The page comes from the server, as the apps' pages come from the phone.
  net.signal.on = false;
  await page.reload();
  await expect(status).toContainText('Daily OpenCelliD files from Dec 17, 2026: 3 cells → 1 tower within 12 km.');
  await expect(page.locator('.tower-row')).toHaveCount(1);
  await expect(page.locator('.tower-row')).toContainText('AT&T');
  await expect(page.locator('.terrain-note')).toContainText('Estimates include terrain for the 1 most promising tower.');
  expect(await page.evaluate(() => navigator.serviceWorker?.controller ?? null)).toBeNull();

  // Deleting the area frees what it kept.
  await page.getByRole('button', { name: /^Offline/ }).click();
  const area = page.locator('.area');
  await area.getByRole('button', { name: 'Delete' }).click();
  await area.getByRole('button', { name: 'Delete Near Denver, CO?' }).click();
  await expect(page.locator('.area')).toHaveCount(0);
  await expect.poll(() => savedUrls(page)).toEqual([]);
  expect(errors).toEqual([]);
});

/** A site with one AT&T tower near Denver per number in `enbs`, and one near Miami. */
function siteWith(enbs: number[], iso: string): FakeSite {
  const fx = dailyFixture([...enbs.flatMap((n, i) => dailySite(destination(OBS, 45 + 90 * i, 3000), 310, 410, n)), ...dailySite(MIAMI, 311, 480, 3003)]);
  const manifest = { ...fx.manifest, version: iso.replace(/[-:]/g, ''), generated: iso, files: [{ ...fx.manifest.files[0], downloaded: iso }] };
  const daily = { ...fx, manifest };
  return { daily, cells: packedDaily(daily) };
}
const MIAMI = { lat: 25.7617, lon: -80.1918 };

test('opened for the first time with no signal, the app fetches every tower once there is one', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const net = await serveNetwork(context, siteWith([1001], '2026-12-17T12:05:00Z'));
  net.signal.on = false;
  await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);
  await expect(page.locator('.demo-badge')).toBeVisible();
  const heading = page.getByRole('button', { name: /^Offline/ });
  await heading.click();
  await expect(page.locator('.all-towers')).toContainText('The tower data for the area this site covers is not on this device yet. The app downloads it by itself when there is a connection.');

  net.signal.on = true;
  await page.evaluate(() => dispatchEvent(new Event('online')));
  const status = page.locator('.source .status');
  await expect(status).toContainText('Daily OpenCelliD files from Dec 17, 2026: 3 cells → 1 tower within 12 km.');
  await expect(page.locator('.demo-badge')).toHaveCount(0);
  await expect(heading).toContainText('Ready');
  expect((await savedUrls(page, 'cim-packs-v1')).map((u) => u.replace(/^.*\/ocid\//, '').replace(/\.[0-9a-f]+\.gz$/, ''))).toEqual(['manifest.json', 'p/5/-17', 'p/7/-21']);

  // And again without it, in a place never looked at.
  net.signal.on = false;
  await page.reload();
  await expect(status).toContainText('3 cells → 1 tower within 12 km.');
  const search = page.getByLabel('Search address or coordinates');
  await search.fill(`${MIAMI.lat}, ${MIAMI.lon}`);
  await search.press('Enter');
  await expect(page.locator('.tower-row')).toHaveCount(1);
  await expect(page.locator('.tower-row')).toContainText('Verizon');
  expect(errors).toEqual([]);
});

test('new towers show as soon as they are on the device, and none are fetched until asked with "When I ask"', async ({ page, context }) => {
  const site = siteWith([1001], '2026-12-17T12:05:00Z');
  const net = await serveNetwork(context, site);
  await page.addInitScript(() => {
    if (!localStorage.getItem('cim:v1:settings')) localStorage.setItem('cim:v1:settings', JSON.stringify({ offlineUpdates: 'manual' }));
  });
  await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);
  const status = page.locator('.source .status');
  await expect(status).toContainText('3 cells → 1 tower within 12 km.');
  await page.getByRole('button', { name: /^Offline/ }).click();
  const all = page.locator('.all-towers');
  await expect(all).toContainText('The tower data for the United States is not on this device yet. Once all of it is, searches work anywhere there with no signal.');
  await expect(all.getByRole('radio', { name: 'When I ask' })).toHaveAttribute('aria-checked', 'true');
  await page.waitForTimeout(2500); // longer than the pause before the app would start by itself
  expect(net.asked.filter((p) => p.includes('/p/'))).toEqual([]);

  await all.getByRole('button', { name: /^Download all towers \(\d+ KB\)$/ }).click();
  await expect(all).toContainText('All the tower data for the United States is on this device.');
  await all.getByRole('button', { name: 'Update now' }).click();
  await expect(all).toContainText('This is the newest data.');

  // The next day's files have a second tower.
  Object.assign(site, siteWith([1001, 1002], '2026-12-18T12:05:00Z'));
  await all.getByRole('button', { name: 'Update now' }).click();
  await expect(all).toContainText('Updated.');
  await expect(status).toContainText('Daily OpenCelliD files from Dec 18, 2026: 6 cells → 2 towers within 12 km.');
  await expect(page.locator('.tower-row')).toHaveCount(2);
});

test('a search that failed for want of a signal is tried again when it is back', async ({ page, context }) => {
  // No packs on this site, so the towers come from it each time.
  const net = await serveNetwork(context, { daily: dailyFixture(dailySite(destination(OBS, 45, 3000), 310, 410, 1001)) });
  await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);
  await expect(page.locator('.tower-row')).toHaveCount(1);
  net.signal.on = false;
  await page.reload();
  await expect(page.locator('.source .error')).toContainText('Check your connection.');
  net.signal.on = true;
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(page.locator('.tower-row')).toHaveCount(1);
  await expect(page.locator('.source .error')).toHaveCount(0);
});
