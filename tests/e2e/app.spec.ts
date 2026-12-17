import { expect, test, type Page } from '@playwright/test';
import { fakeGetInArea } from '../fakes/opencellid';
import { dailyFixture, dailySite, type DailyFixture } from '../fakes/daily';
import { destination } from '../../src/lib/geo';
import { TERRARIUM_URL, terrariumTile } from '../fakes/terrarium';

// Keep runs deterministic: the app is served locally and every third-party
// request (map tiles, terrain, OSM masts, geocoding) is refused. The app must
// cope with all of them failing.
test.beforeEach(async ({ context }) => {
  await context.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, (route) => route.abort());
});

// Map centre used by the terrain tests (passed in the URL so the observer is known here).
const OBS = { lat: 39.7392, lon: -104.9903 };
type LatLon = { lat: number; lon: number };
const rad = (d: number) => (d * Math.PI) / 180;

function distM(a: LatLon, b: LatLon) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

function bearingTo(a: LatLon, b: LatLon) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

// Node's Buffer (a Uint8Array), without pulling @types/node into the typecheck.
declare const Buffer: { from(bytes: Uint8Array): Uint8Array };

/** Serves terrain tiles built from `elevationAt`; returns the tile URLs requested. */
async function mockElevation(page: Page, elevationAt: (p: LatLon) => number) {
  const requests: string[] = [];
  await page.route(TERRARIUM_URL, async (route) => {
    const url = route.request().url();
    requests.push(url);
    const [, z, x, y] = url.match(TERRARIUM_URL)!.map(Number);
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: { 'access-control-allow-origin': '*' },
      body: Buffer.from(await terrariumTile(z, x, y, elevationAt)),
    });
  });
  return requests;
}

/** Name, distance and bearing of the tower in the strongest-signal bar. */
async function strongestInBar(page: Page) {
  const bar = page.getByRole('region', { name: 'Strongest signal' });
  await expect(bar).toBeVisible();
  const title = ((await bar.locator('.bb-title').textContent()) ?? '').replace(/^\s*Strongest signal\s*/, '').trim();
  const text = (await bar.textContent()) ?? '';
  const m = text.match(/(\d+(?:\.\d+)? (?:km|m)) · ((\d{3})° [NESW]{1,3})/);
  expect(m, `bar text: ${text}`).not.toBeNull();
  const [, distText, bearingText, deg] = m!;
  const distMeters = distText.endsWith('km') ? parseFloat(distText) * 1000 : parseFloat(distText);
  return { name: title, distText, bearingText, distM: distMeters, bearing: Number(deg) };
}

/** Serves this site's daily files from `fx`; returns the tiles the app asked for. */
async function serveDaily(page: Page, fx: DailyFixture) {
  const tiles: string[] = [];
  await page.route(/\/ocid\//, (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/ocid\//, '');
    if (path === 'manifest.json') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fx.manifest) });
    if (path.startsWith('t/')) tiles.push(path);
    const text = fx.files.get(path);
    // Plain text: the app reads tiles whether or not the server sends them gzip-encoded.
    return text === undefined ? route.fulfill({ status: 404, body: 'Not found' }) : route.fulfill({ status: 200, contentType: 'text/csv', body: text });
  });
  return tiles;
}

async function towerSummary(page: Page) {
  const text = (await page.locator('.filters .summary').textContent()) ?? '';
  const m = text.match(/Showing\s+(\d+)\s+of\s+(\d+)\s+towers\s+·\s+(\d+)\s+antennas/);
  expect(m, `summary text: ${text}`).not.toBeNull();
  return { shown: Number(m![1]), total: Number(m![2]), antennas: Number(m![3]) };
}

test.describe('desktop', () => {
  test.skip(({ isMobile }) => isMobile, 'desktop layout');

  test('loads demo towers around the default location', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');

    await expect(page.locator('.tower-row').first()).toBeVisible();
    await expect(page.locator('.demo-badge')).toContainText('DEMO DATA');
    expect(await page.locator('.leaflet-marker-pane .tw').count()).toBeGreaterThan(3);
    const s = await towerSummary(page);
    expect(s.shown).toBeGreaterThan(3);
    expect(s.antennas).toBeGreaterThan(s.shown);
    expect(errors).toEqual([]);
  });

  test('coordinate search moves the observer and reloads towers', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.tower-row').first()).toBeVisible();
    const before = await page.locator('.tower-row').first().textContent();

    await page.getByLabel('Search address or coordinates').fill('40.7128, -74.0060');
    await page.getByLabel('Search address or coordinates').press('Enter');

    await expect(page).toHaveURL(/40\.71\d*\/-74\.00/);
    await expect(page.locator('.tower-row').first()).not.toHaveText(before ?? '');
    await expect(page.locator('.tower-row').first()).toBeVisible();
  });

  test('technology filter hides cells and reset restores them', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.tower-row').first()).toBeVisible();
    const all = await towerSummary(page);

    const techChips = page.locator('.filters .chips').first();
    const lte = techChips.getByRole('button', { name: /^LTE\b/ });
    await expect(lte).toHaveAttribute('aria-pressed', 'true');
    await lte.click();
    await expect(lte).toHaveAttribute('aria-pressed', 'false');

    const noLte = await towerSummary(page);
    expect(noLte.antennas).toBeLessThan(all.antennas);
    expect(noLte.shown).toBeLessThanOrEqual(all.shown);
    expect(noLte.total).toBe(all.total);
    // Every listed tower now carries something other than LTE.
    for (const row of await page.locator('.tower-row').all()) {
      await expect(row).toContainText(/5G|3G|2G/);
    }

    await page.getByRole('button', { name: 'Reset filters' }).click();
    expect(await towerSummary(page)).toEqual(all);
  });

  test('selecting a tower shows its antennas; Escape closes it', async ({ page }) => {
    await page.goto('/');
    await page.locator('.tower-row').first().click();
    const panel = page.locator('.tower-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByText(/Antennas/)).toBeVisible();
    await expect(panel.getByText(/Azimuth \d+°/).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  });

  test('compass: simulated heading reaches the target', async ({ page }) => {
    await page.goto('/');
    await page.locator('.tower-row').first().click();
    await page.locator('.tower-panel').getByRole('button', { name: 'Aim antenna' }).click();

    const dialog = page.getByRole('dialog', { name: /^Aim at / });
    await expect(dialog).toBeVisible();
    // Terrain service is blocked in tests → flat-ground fallback.
    await expect(dialog.getByText('Terrain data unavailable')).toBeVisible();

    const bearing = parseFloat((await dialog.locator('.readout .value').first().textContent()) ?? '');
    expect(bearing).toBeGreaterThanOrEqual(0);
    const slider = dialog.locator('input[type=range]').first();

    await slider.fill(String(Math.round((bearing + 90) % 360)));
    await expect(dialog.locator('.turn')).toContainText('Turn left 9');

    await slider.fill(String(Math.round(bearing) % 360));
    await expect(dialog.locator('.turn')).toContainText('On target');

    await dialog.getByRole('button', { name: 'Close compass' }).click();
    await expect(dialog).toBeHidden();
  });

  test('compass: live sensor heading (true north corrected for declination)', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 1400, height: 900 },
      permissions: ['accelerometer', 'gyroscope', 'magnetometer'],
    });
    await context.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, (route) => route.abort());
    const page = await context.newPage();
    await page.goto('/');
    await page.locator('.tower-row').first().click();
    await page.locator('.tower-panel').getByRole('button', { name: 'Aim antenna' }).click();
    const dialog = page.getByRole('dialog', { name: /^Aim at / });
    await dialog.getByRole('button', { name: 'Start live compass' }).click();

    const bearing = parseFloat((await dialog.locator('.readout .value').first().textContent()) ?? '');
    const declText = (await dialog.locator('.readout').nth(1).locator('.small').textContent()) ?? '';
    const dm = declText.match(/([\d.]+)° ([EW])/);
    expect(dm, declText).not.toBeNull();
    const decl = parseFloat(dm![1]) * (dm![2] === 'E' ? 1 : -1);

    // Phone held flat, top edge forward: magnetic heading = 360 − alpha.
    const fire = (alpha: number) =>
      page.evaluate((a) => {
        for (let i = 0; i < 60; i++) {
          window.dispatchEvent(
            new DeviceOrientationEvent('deviceorientationabsolute', { alpha: a, beta: 0, gamma: 0, absolute: true }),
          );
        }
      }, alpha);

    const alphaFor = (trueHeading: number) => (((360 - (trueHeading - decl)) % 360) + 360) % 360;

    await fire(alphaFor(bearing - 30));
    await expect(dialog.locator('.turn')).toContainText(/Turn right (29|30|31)°/);

    await fire(alphaFor(bearing));
    await expect(dialog.locator('.turn')).toContainText('On target', { timeout: 10_000 });
    await context.close();
  });
  test('highlights the strongest tower in the list, on the map and in the bar', async ({ page }) => {
    await page.goto('/');
    const bestRow = page.locator('.tower-row.best');
    await expect(bestRow).toHaveCount(1);
    await expect(bestRow).toContainText('Strongest signal');
    // Strongest first is the default order, so it heads the list.
    await expect(page.locator('.tower-row').first()).toHaveClass(/\bbest\b/);
    await expect(page.getByRole('radio', { name: 'Strongest first' })).toHaveAttribute('aria-checked', 'true');

    const flag = page.locator('.leaflet-marker-pane .tw.best');
    await expect(flag).toHaveCount(1);
    await expect(flag).toContainText('Strongest');

    // Third-party hosts are blocked here, so terrain is not part of this ranking.
    await expect(page.locator('.terrain-note')).toContainText('Terrain data unavailable');
    const best = await strongestInBar(page);
    const bar = page.getByRole('region', { name: 'Strongest signal' });
    await expect(bar).toContainText(/≈-\d+ dBm/);
    await expect(bar).toContainText('terrain not checked');
    await expect(bestRow.locator('.tr-dist')).toHaveText(best.distText);
    await expect(bestRow).toContainText(best.bearingText);

    // Nearest first keeps the highlight on the same tower.
    await page.getByRole('radio', { name: 'Nearest first' }).click();
    await expect(page.locator('.tower-row.best')).toHaveCount(1);
    await expect(page.locator('.tower-row.best .tr-dist')).toHaveText(best.distText);

    // The bar shows the tower on the map…
    await bar.getByRole('button', { name: /Show this tower|Strongest signal/ }).first().click();
    const panel = page.locator('.tower-panel');
    await expect(panel).toContainText('Strongest signal at your location');
    await page.keyboard.press('Escape');

    // …and its shortcut selects it and opens the compass on just that tower.
    await bar.getByRole('button', { name: 'Aim antenna' }).click();
    const dialog = page.getByRole('dialog', { name: /^Aim at / });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(`Aim at ${best.name}`);
    await expect(dialog.locator('.compass-head')).toContainText('Strongest signal');
    await expect(dialog.locator('.dial .spoke.best')).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Close compass' }).click();
    await expect(panel).toContainText('Strongest signal at your location');
  });

  test('compass: every nearby tower until one is selected, then just that tower', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.tower-row').first()).toBeVisible();
    await page.getByRole('button', { name: 'Compass', exact: true }).click();

    // Nothing selected: every nearby tower, the strongest starred, and no single target.
    const all = page.getByRole('dialog', { name: 'All nearby towers' });
    await expect(all).toBeVisible();
    const spokes = all.locator('.dial .spoke');
    expect(await spokes.count()).toBeGreaterThan(3);
    await expect(all.locator('.dial .spoke.best')).toHaveCount(1);
    await expect(all.locator('.dial .target-mark')).toHaveCount(0);
    await expect(all.getByRole('button', { name: 'All towers' })).toHaveCount(0);
    const rows = all.locator('.rose-list > li');
    expect(await rows.count()).toBeGreaterThanOrEqual(await spokes.count());
    // The list is strongest first, and the card names the strongest tower.
    await expect(rows.first().getByRole('img', { name: 'Strongest signal' })).toBeVisible();
    await expect(all.locator('.rose-card')).toContainText('Strongest signal');

    const firstMeta = (await rows.first().locator('.rr-main .muted').textContent()) ?? '';
    const bm = firstMeta.match(/(\d{3})° [NESW]{1,3}/);
    expect(bm, firstMeta).not.toBeNull();
    const bearing = Number(bm![1]);
    const slider = all.locator('input[type=range]');
    await slider.fill(String(bearing));
    await expect(all.locator('.turn')).toContainText('Strongest tower ahead');
    await slider.fill(String((bearing + 90) % 360));
    await expect(all.locator('.turn')).toContainText(/Strongest: turn left (89|90|91)°/);

    // Pointing at a row highlights its spoke.
    await rows.nth(1).locator('.rose-row').hover();
    await expect(all.locator('.dial .spoke.focus')).toHaveCount(1);

    // Tapping a tower selects it, and the compass shows just that tower.
    const meta = (await rows.nth(1).locator('.rr-main .muted').textContent()) ?? '';
    const dm = meta.match(/(\d+(?:\.\d+)? k?m) · (\d{3})° /);
    expect(dm, meta).not.toBeNull();
    await rows.nth(1).locator('.rose-row').click();
    const one = page.getByRole('dialog', { name: /^Aim at / });
    await expect(one).toBeVisible();
    await expect(one.locator('.dial .spoke')).toHaveCount(1);
    await expect(one.locator('.dial .target-mark')).toHaveCount(1);
    await expect(one.locator('.readout').nth(3).locator('.value')).toHaveText(dm![1]);
    const bearingTrue = parseFloat((await one.locator('.readout .value').first().textContent()) ?? '');
    expect(Math.abs(bearingTrue - Number(dm![2]))).toBeLessThanOrEqual(0.5);
    const name = (await one.getByRole('heading', { level: 2 }).textContent()) ?? '';
    await expect(one.locator('.turn')).toBeVisible();

    // It stays selected on the map, so the top-bar compass comes back to it.
    await one.getByRole('button', { name: 'Close compass' }).click();
    await expect(page.locator('.tower-panel')).toBeVisible();
    await page.getByRole('button', { name: 'Compass', exact: true }).click();
    await expect(page.getByRole('dialog', { name: /^Aim at / }).getByRole('heading', { level: 2 })).toHaveText(name);

    // "All towers" clears the selection.
    await page.getByRole('button', { name: 'All towers' }).click();
    await expect(all).toBeVisible();
    await all.getByRole('button', { name: 'Close compass' }).click();
    await expect(page.locator('.tower-panel')).toHaveCount(0);

    // The strongest card aims at the strongest tower.
    await page.getByRole('button', { name: 'Compass', exact: true }).click();
    await all.getByRole('button', { name: 'Aim at this tower' }).click();
    await expect(page.getByRole('dialog', { name: /^Aim at / }).locator('.compass-head')).toContainText('Strongest signal');
  });

  test('terrain: flat ground gives clear paths and the compass reuses the fetched terrain', async ({ page }) => {
    const requests = await mockElevation(page, () => 1600);
    await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);
    await expect(page.locator('.terrain-note')).toContainText(/Estimates include terrain for the \d+ most promising towers/);
    const bar = page.getByRole('region', { name: 'Strongest signal' });
    await expect(bar).toContainText('clear line of sight');
    expect(requests.length).toBeGreaterThan(0);
    expect(new Set(requests).size).toBe(requests.length); // each tile once

    const fetched = requests.length;
    await bar.getByRole('button', { name: 'Aim antenna' }).click();
    const dialog = page.getByRole('dialog', { name: /^Aim at / });
    await expect(dialog.locator('.link-status')).toContainText('Clear line of sight');
    await expect(dialog.locator('.readout').nth(2)).toContainText('from terrain');
    // The path to the strongest tower was already fetched for the ranking.
    expect(requests.length).toBe(fetched);
  });

  test('terrain: a ridge in front of the strongest tower moves the pick to another tower', async ({ page }) => {
    // First without terrain (blocked), to learn which tower wins on distance and antennas alone.
    await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);
    await expect(page.locator('.terrain-note')).toContainText('Terrain data unavailable');
    const before = await strongestInBar(page);

    // Flat ground with a 60 m ridge across that one path, a third to two thirds of the way out.
    await mockElevation(page, (p) => {
      const d = distM(OBS, p);
      const off = Math.abs(((bearingTo(OBS, p) - before.bearing + 540) % 360) - 180);
      return off < 10 && d > before.distM * 0.3 && d < before.distM * 0.65 ? 1660 : 1600;
    });
    await page.reload();
    await expect(page.locator('.terrain-note')).toContainText(/Estimates include terrain/);

    const after = await strongestInBar(page);
    expect(after.name).not.toBe(before.name);
    const oldRow = page.locator('.tower-row').filter({ hasText: before.distText }).filter({ hasText: before.bearingText });
    await expect(oldRow).toHaveCount(1);
    await expect(oldRow).toContainText('terrain in the way');
    await expect(oldRow).not.toHaveClass(/\bbest\b/);

    // The aiming compass shows the same blocked path.
    await oldRow.click();
    await page.locator('.tower-panel').getByRole('button', { name: 'Aim antenna' }).click();
    const dialog = page.getByRole('dialog', { name: /^Aim at / });
    await expect(dialog.locator('.link-status')).toContainText('Terrain blocks line of sight');
  });
  test('OpenCelliD: downloads only the chosen technologies and networks', async ({ page }) => {
    const requests: URL[] = [];
    await page.route(/^https:\/\/opencellid\.org\/cell\/getInArea\?/, (route) => {
      const url = route.request().url();
      requests.push(new URL(url));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(fakeGetInArea(url)),
      });
    });
    await page.goto('/');
    await page.getByRole('radio', { name: 'OpenCelliD' }).click();
    await page.getByLabel('Search radius').selectOption('1');
    const key = page.getByPlaceholder('pk.xxxxxxxx…');
    await key.fill('test-key');
    await key.press('Tab');

    // Everything first: every network shows up, and none of the requests is filtered.
    const status = page.locator('.source .status');
    await expect(status).toContainText(/OpenCelliD: \d+ cells from 4 map squares/);
    const carriers = page.locator('.carrier-list');
    await expect(carriers).toContainText('T-Mobile');
    await expect(carriers).toContainText('CDMA network (SID 410)');
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((u) => !u.searchParams.has('radio') && !u.searchParams.has('mcc'))).toBe(true);

    // Start from an empty cache so the filtered search has to ask the API.
    await page.getByRole('button', { name: /Clear cached results/ }).click();
    requests.length = 0;

    const techs = page.getByRole('group', { name: 'Technologies' });
    for (const t of ['2G', '3G', '5G']) await techs.getByRole('button', { name: t, exact: true }).click();
    const nets = page.getByRole('group', { name: 'Networks' });
    await nets.getByRole('button', { name: 'AT&T', exact: true }).click();
    await nets.getByRole('button', { name: 'Verizon', exact: true }).click();
    await expect(nets.getByRole('button', { name: 'All networks' })).toHaveAttribute('aria-pressed', 'false');
    await expect(techs.getByRole('button', { name: 'LTE', exact: true })).toHaveAttribute('aria-pressed', 'true');

    await expect(status).toContainText('(LTE · AT&T, Verizon)');
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((u) => u.searchParams.get('radio') === 'LTE')).toBe(true);
    const codes = new Set(requests.filter((u) => u.searchParams.has('mcc')).map((u) => `${u.searchParams.get('mcc')}-${u.searchParams.get('mnc')}`));
    expect(codes.has('310-410') && codes.has('311-480')).toBe(true);
    await expect(carriers).not.toContainText('T-Mobile');
    await expect(carriers).toContainText('AT&T');
    await expect(carriers).toContainText('Verizon');
    // Other networks stay on offer for the next search.
    await expect(nets.getByRole('button', { name: 'T-Mobile', exact: true })).toHaveAttribute('aria-pressed', 'false');
  });

  test('a half-typed API key survives the panel updating', async ({ page }) => {
    // Hold back the check for daily files, so the app re-renders while the key is being typed.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route(/\/ocid\//, async (route) => {
      await held;
      await route.fulfill({ status: 404, body: 'Not found' });
    });
    await page.goto('/');
    await page.getByRole('radio', { name: 'OpenCelliD' }).click();
    const key = page.getByPlaceholder('pk.xxxxxxxx…');
    await key.fill('test-key');
    release();
    await expect(page.locator('.source .status')).toContainText('Add your free OpenCelliD API key');
    await expect(key).toHaveValue('test-key');
    await key.press('Tab');
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('cim:v1:settings') ?? '{}').opencellidKey);
    await expect.poll(saved).toBe('test-key');
  });

  test('masts: in the US they come from the weekly files, not the Overpass API', async ({ page }) => {
    const overpass: string[] = [];
    await page.route(/overpass/, (route) => {
      overpass.push(route.request().url());
      return route.abort();
    });
    const near = destination(OBS, 90, 1500);
    const key = `${Math.floor(near.lat / 0.25)}/${Math.floor(near.lon / 0.25)}`;
    const manifest = { format: 1, version: 'w51', tileDeg: 0.25, boxes: [[24, -125, 50, -65]], masts: 1, tiles: { [key]: 1 } };
    const tile = { elements: [{ type: 'node', id: 7, lat: near.lat, lon: near.lon, tags: { man_made: 'mast', operator: 'Acme Towers' } }] };
    await page.route(/\/osm\//, (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^.*\/osm\//, '');
      if (path === 'manifest.json') return route.fulfill({ json: manifest });
      if (path === `t/${key}.json`) return route.fulfill({ json: tile });
      return route.fulfill({ status: 404, body: 'Not found' });
    });
    await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);
    await page.getByRole('checkbox', { name: /Show masts mapped in OpenStreetMap/ }).check();
    await expect(page.locator('.leaflet-marker-pane .st-icon')).toHaveCount(1);
    expect(overpass).toEqual([]);
  });

  test.describe('daily files', () => {
    // The panel shows dates in the browser's locale and time zone.
    test.use({ locale: 'en-US', timezoneId: 'America/Denver' });

    test('a first visit starts on them, and the search widens when no tower passes the filters', async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      // AT&T 3 km away; Verizon only 40 km north.
      const fx = dailyFixture([...dailySite(destination(OBS, 45, 3000), 310, 410, 1001), ...dailySite(destination(OBS, 0, 40_000), 311, 480, 2002)]);
      const tiles = await serveDaily(page, fx);
      await page.goto(`/#14/${OBS.lat}/${OBS.lon}`);

      await expect(page.getByRole('radio', { name: 'Daily files' })).toHaveAttribute('aria-checked', 'true');
      await expect(page.locator('.demo-badge')).toHaveCount(0);
      const source = page.locator('.source');
      await expect(source).toContainText("OpenCelliD's country files for the United States, downloaded Dec 17, 2026");
      const status = page.locator('.source .status');
      await expect(status).toContainText('Daily OpenCelliD files from Dec 17, 2026: 3 cells → 1 tower within 12 km.');
      expect(await towerSummary(page)).toMatchObject({ shown: 1, total: 1, antennas: 3 });
      expect(tiles).toEqual(['t/159/-420.csv.gz']);

      // Only Verizon wanted: nothing within 12 km, so the search widens until it finds one.
      const carriers = page.locator('.carrier-list');
      await carriers.locator('li', { hasText: 'AT&T' }).getByRole('checkbox').uncheck();
      await expect(status).toContainText('No towers matched your filters within 12 km, so the search widened to 50 km.');
      await expect(status).toContainText('6 cells → 2 towers within 50 km.');
      await expect(carriers).toContainText('Verizon');
      expect(await towerSummary(page)).toMatchObject({ shown: 1, total: 2 });
      await expect(page.locator('.tower-row')).toHaveCount(1);
      await expect(page.locator('.tower-row')).toContainText('Verizon');
      // The tile already loaded is reused.
      expect(tiles).toEqual(['t/159/-420.csv.gz', 't/160/-420.csv.gz']);

      // Without widening, the search keeps to the chosen radius and says so.
      await page.getByRole('checkbox', { name: /Search wider when nothing matches/ }).uncheck();
      await expect(status).toContainText('No towers match your filters within 12 km.');
      expect(await towerSummary(page)).toMatchObject({ shown: 0, total: 1 });
      expect(errors).toEqual([]);
    });

    test('without them, a first visit stays on the demo and choosing them explains why', async ({ page }) => {
      await page.route(/\/ocid\//, (route) => route.fulfill({ status: 404, body: 'Not found' }));
      await page.goto('/');
      await expect(page.locator('.demo-badge')).toContainText('DEMO DATA');
      await expect(page.getByRole('radio', { name: 'Demo' })).toHaveAttribute('aria-checked', 'true');

      await page.getByRole('radio', { name: 'Daily files' }).click();
      await expect(page.locator('.source .error')).toContainText('This site has no daily files yet.');
      await expect(page.locator('.source .error')).toContainText('OPENCELLID_KEY');
    });
  });
});

test.describe('mobile', () => {
  test('@mobile compass fits the screen without horizontal scrolling', async ({ page }) => {
    await page.goto('/');
    await page.locator('.menu-btn').click();
    await page.locator('.tower-row').first().click();
    await page.locator('.tower-panel').getByRole('button', { name: 'Aim antenna' }).click();
    const dialog = page.getByRole('dialog', { name: /^Aim at / });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.turn')).toBeVisible();

    const overflow = await page.evaluate(() => {
      const el = document.querySelector('.compass') as HTMLElement;
      return { scroll: el.scrollWidth, client: el.clientWidth, doc: document.documentElement.scrollWidth, vw: innerWidth };
    });
    expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);
    expect(overflow.doc).toBeLessThanOrEqual(overflow.vw + 1);
  });
  test('@mobile strongest-tower bar fits the screen and opens the aiming compass', async ({ page }) => {
    await page.goto('/');
    const bar = page.getByRole('region', { name: 'Strongest signal' });
    await expect(bar).toBeVisible();
    const box = (await bar.boundingBox())!;
    const vp = page.viewportSize()!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height + 1);
    expect(box.height).toBeLessThan(vp.height * 0.3);

    await bar.locator('.bb-aim').click();
    await expect(page.getByRole('dialog', { name: /^Aim at / })).toBeVisible();
  });

  test('@mobile all-towers compass fits the screen, and a tower opens at the top', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Strongest signal' })).toBeVisible();
    await page.getByRole('button', { name: 'Compass', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'All nearby towers' });
    await expect(dialog.locator('.dial')).toBeVisible();
    await expect(dialog.locator('.rose-list > li').first()).toBeAttached();

    const overflow = await page.evaluate(() => {
      const el = document.querySelector('.compass') as HTMLElement;
      return { scroll: el.scrollWidth, client: el.clientWidth, doc: document.documentElement.scrollWidth, vw: innerWidth };
    });
    expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);
    expect(overflow.doc).toBeLessThanOrEqual(overflow.vw + 1);

    // Choosing a tower far down the list shows its compass from the top.
    await dialog.locator('.rose-list .rose-row').last().click();
    const one = page.getByRole('dialog', { name: /^Aim at / });
    await expect(one.getByRole('heading', { level: 2 })).toBeInViewport();
    await expect(one.getByRole('button', { name: 'All towers' })).toBeInViewport();
  });
});
