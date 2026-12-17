import { expect, test, type Page } from '@playwright/test';

// Keep runs deterministic: the app is served locally and every third-party
// request (map tiles, terrain, OSM masts, geocoding) is refused. The app must
// cope with all of them failing.
test.beforeEach(async ({ context }) => {
  await context.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, (route) => route.abort());
});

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

    const dialog = page.getByRole('dialog', { name: 'Antenna aiming compass' });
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
    const dialog = page.getByRole('dialog', { name: 'Antenna aiming compass' });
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
});

test.describe('mobile', () => {
  test('@mobile compass fits the screen without horizontal scrolling', async ({ page }) => {
    await page.goto('/');
    await page.locator('.menu-btn').click();
    await page.locator('.tower-row').first().click();
    await page.locator('.tower-panel').getByRole('button', { name: 'Aim antenna' }).click();
    const dialog = page.getByRole('dialog', { name: 'Antenna aiming compass' });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.turn')).toBeVisible();

    const overflow = await page.evaluate(() => {
      const el = document.querySelector('.compass') as HTMLElement;
      return { scroll: el.scrollWidth, client: el.clientWidth, doc: document.documentElement.scrollWidth, vw: innerWidth };
    });
    expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);
    expect(overflow.doc).toBeLessThanOrEqual(overflow.vw + 1);
  });
});
