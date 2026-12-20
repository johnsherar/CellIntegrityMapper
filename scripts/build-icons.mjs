// Renders the app's icons and launch screens from public/favicon.svg, with the browser
// Playwright already uses for the tests.
//
// For installing the web app (public/icons/):
//   icon-192.png, icon-512.png     the icon as it is, rounded corners and all
//   maskable-512.png               full-bleed, the mark inside the middle 80% (Android
//                                  cuts these to its own shape)
//   apple-touch-icon.png           180 × 180, full-bleed (iOS rounds the corners itself)
//
// For the Android app (android/app/src/main/res/):
//   drawable/ic_launcher_foreground.xml  the adaptive icon's mark as a vector, well inside
//                                        the middle 66 dp that every launcher's shape keeps;
//                                        also the launch screen's mark (drawable/splash.xml)
//                                        and Android 13's themed icon
//   values/ic_launcher_background.xml    the colour behind it, and behind the launch screen
//   mipmap-*/ic_launcher.png, ic_launcher_round.png   square and round icons, as older
//                                        launchers ask for them
//
// For the iOS app (ios/App/App/Assets.xcassets/):
//   AppIcon.appiconset/AppIcon-512@2x.png   1024 × 1024 and opaque (iOS rounds the corners)
//   Splash.imageset/splash-2732x2732*.png   the launch screen, cut to the screen's shape
//
// Usage: node scripts/build-icons.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { chromium } from '@playwright/test';

const at = (path) => new URL(`../${path}`, import.meta.url).pathname;
const svg = readFileSync(at('public/favicon.svg'), 'utf8');
const mark = svg.match(/<g[\s\S]*<\/svg>/)[0].replace(/<\/svg>$/, '');
const fill = svg.match(/<rect[^>]*fill="([^"]+)"/)[1];
const strokeWidth = Number(svg.match(/<g[^>]*stroke-width="([\d.]+)"/)[1]);
const square = (scale) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${fill}"/>` +
  `<g transform="translate(32 33) scale(${scale}) translate(-32 -33)">${mark}</g></svg>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });

  /** Saves `image` (SVG) as a PNG of `size` pixels, transparent where the SVG draws nothing. */
  const render = async (path, size, image) => {
    await page.setViewportSize({ width: size, height: size });
    const sized = image.replace('<svg ', `<svg width="${size}" height="${size}" `);
    await page.setContent(`<html><body style="margin:0;background:transparent">${sized}</body></html>`);
    mkdirSync(dirname(at(path)), { recursive: true });
    await page.screenshot({ path: at(path), omitBackground: true });
    console.log(path);
  };
  const write = (path, text) => {
    writeFileSync(at(path), text);
    console.log(path);
  };

  // Where the mark is: the middle of its box, and how far it reaches from there (strokes included).
  await page.setContent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><g id="mark">${mark}</g></svg>`);
  const box = await page.evaluate(() => {
    const g = document.getElementById('mark');
    const b = g.getBBox();
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    let reach = 0;
    for (const el of g.querySelectorAll('path, circle')) {
      if (el instanceof SVGCircleElement) {
        reach = Math.max(reach, Math.hypot(el.cx.baseVal.value - cx, el.cy.baseVal.value - cy) + el.r.baseVal.value);
        continue;
      }
      const length = el.getTotalLength();
      for (let i = 0; i <= 1000; i++) {
        const p = el.getPointAtLength((length * i) / 1000);
        reach = Math.max(reach, Math.hypot(p.x - cx, p.y - cy));
      }
    }
    return { cx, cy, height: b.height, reach };
  });
  const reach = box.reach + strokeWidth / 2;
  const height = box.height + strokeWidth;
  /** The mark alone, scaled by `scale` and centred on (x, y). */
  const centred = (x, y, scale) => `<g transform="translate(${x} ${y}) scale(${scale}) translate(${-box.cx} ${-box.cy})">${mark}</g>`;

  // The web app.
  await render('public/icons/icon-192.png', 192, svg);
  await render('public/icons/icon-512.png', 512, svg);
  await render('public/icons/maskable-512.png', 512, square(0.78));
  await render('public/icons/apple-touch-icon.png', 180, square(0.9));

  // Android. The adaptive icon is 108 dp, and launchers may keep no more than a circle 66 dp
  // across in its middle; the mark reaches 30 dp from the centre.
  const res = 'android/app/src/main/res';
  const k = 30 / reach;
  const strokes = [...mark.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]).join(' ');
  const dots = [...mark.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)]
    .map((m) => m.slice(1).map(Number))
    .map(([cx, cy, r]) => `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`)
    .join(' ');
  const n = (v) => Number(v.toFixed(4));
  write(
    `${res}/drawable/ic_launcher_foreground.xml`,
    `<?xml version="1.0" encoding="utf-8"?>
<!-- Made by scripts/build-icons.mjs from public/favicon.svg. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group
        android:pivotX="${n(box.cx)}"
        android:pivotY="${n(box.cy)}"
        android:scaleX="${n(k)}"
        android:scaleY="${n(k)}"
        android:translateX="${n(54 - box.cx)}"
        android:translateY="${n(54 - box.cy)}">
        <path
            android:pathData="${strokes}"
            android:strokeColor="#FFFFFF"
            android:strokeWidth="${strokeWidth}"
            android:strokeLineCap="round" />
        <path
            android:pathData="${dots}"
            android:fillColor="#FFFFFF" />
    </group>
</vector>
`,
  );
  write(
    `${res}/values/ic_launcher_background.xml`,
    `<?xml version="1.0" encoding="utf-8"?>
<!-- Made by scripts/build-icons.mjs from public/favicon.svg. -->
<resources>
    <color name="ic_launcher_background">${fill.toUpperCase()}</color>
</resources>
`,
  );
  const round = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="${fill}"/>${centred(32, 32, 25 / reach)}</svg>`;
  for (const [density, size] of Object.entries({ mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 })) {
    await render(`${res}/mipmap-${density}/ic_launcher.png`, size, svg);
    await render(`${res}/mipmap-${density}/ic_launcher_round.png`, size, round);
  }

  // iOS. The launch image fills the screen and is cut to its shape, so the mark stays small
  // and central: 380 of 2732 pixels tall.
  const assets = 'ios/App/App/Assets.xcassets';
  await render(`${assets}/AppIcon.appiconset/AppIcon-512@2x.png`, 1024, square(0.9));
  const splash = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2732 2732"><rect width="2732" height="2732" fill="${fill}"/>${centred(1366, 1366, 380 / height)}</svg>`;
  for (const file of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) await render(`${assets}/Splash.imageset/${file}`, 2732, splash);
} finally {
  await browser.close();
}
