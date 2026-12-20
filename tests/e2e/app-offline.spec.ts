import { expect, test, type Page } from '@playwright/test';
import { dailyFixture, dailySite } from '../fakes/daily';
import { destination } from '../../src/lib/geo';
import { serveNetwork } from './network';

// The Android and iOS apps run no service worker and keep saved areas in IndexedDB
// (src/lib/offline-store.ts); the app reads them itself (src/lib/data-fetch.ts). This runs
// the web build the same way: service workers are blocked (playwright.config.ts) and the
// page has no Cache Storage. The app's own files stay reachable, as they are in the apps.
test.use({ locale: 'en-US', timezoneId: 'America/Denver' });

test.beforeEach(async ({ page, context }) => {
  await context.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, (route) => route.abort());
  await page.addInitScript(() => {
    delete (window as { caches?: CacheStorage }).caches;
  });
});

const OBS = { lat: 39.7392, lon: -104.9903 };

/** The URLs saved in the apps' store. */
const savedUrls = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('cim-offline');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const keys = open.result.transaction('entries').objectStore('entries').getAllKeys();
          keys.onsuccess = () => {
            resolve((keys.result as [string, string][]).map((k) => k[1]).sort());
            open.result.close();
          };
          keys.onerror = () => reject(keys.error);
        };
      }),
  );

test('without a service worker, a saved area still serves its towers and terrain', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const fx = dailyFixture(dailySite(destination(OBS, 45, 3000), 310, 410, 1001));
  const net = await serveNetwork(context, fx);
  await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);
  const status = page.locator('.source .status');
  await expect(status).toContainText('Daily OpenCelliD files from Dec 17, 2026: 3 cells → 1 tower within 12 km.');
  expect(await page.evaluate(() => typeof caches)).toBe('undefined');

  await page.getByRole('button', { name: /^Offline/ }).click();
  const save = page.locator('.save-area');
  await save.getByRole('radio', { name: '12 km' }).click();
  await save.getByRole('button', { name: 'Save for offline use' }).click();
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
