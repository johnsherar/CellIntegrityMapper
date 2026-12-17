// Renders the app's icons for installing it (public/icons/) from public/favicon.svg, with
// the browser Playwright already uses for the tests:
//
//   icon-192.png, icon-512.png     the icon as it is, rounded corners and all
//   maskable-512.png               full-bleed, the mark inside the middle 80% (Android
//                                  cuts these to its own shape)
//   apple-touch-icon.png           180 × 180, full-bleed (iOS rounds the corners itself)
//
// Usage: node scripts/build-icons.mjs
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const root = new URL('../public/', import.meta.url);
const svg = readFileSync(new URL('favicon.svg', root), 'utf8');
const mark = svg.match(/<g[\s\S]*<\/svg>/)[0].replace(/<\/svg>$/, '');
const fill = svg.match(/<rect[^>]*fill="([^"]+)"/)[1];
const square = (scale) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${fill}"/>` +
  `<g transform="translate(32 33) scale(${scale}) translate(-32 -33)">${mark}</g></svg>`;

const icons = [
  { file: 'icon-192.png', size: 192, svg },
  { file: 'icon-512.png', size: 512, svg },
  { file: 'maskable-512.png', size: 512, svg: square(0.78) },
  { file: 'apple-touch-icon.png', size: 180, svg: square(0.9) },
];

mkdirSync(new URL('icons/', root), { recursive: true });
const browser = await chromium.launch();
try {
  for (const icon of icons) {
    const page = await browser.newPage({ viewport: { width: icon.size, height: icon.size }, deviceScaleFactor: 1 });
    const sized = icon.svg.replace('<svg ', `<svg width="${icon.size}" height="${icon.size}" `);
    await page.setContent(`<html><body style="margin:0;background:transparent">${sized}</body></html>`);
    await page.screenshot({ path: new URL(`icons/${icon.file}`, root).pathname, omitBackground: true });
    await page.close();
    console.log(`public/icons/${icon.file}`);
  }
} finally {
  await browser.close();
}
