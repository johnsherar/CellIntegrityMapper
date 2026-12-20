import type { CapacitorConfig } from '@capacitor/cli';

// The Android and iOS apps: the built web app (dist/) inside a native shell, made with
// Capacitor. `npm run app:sync` copies a fresh build into android/ and ios/. See the
// README, "Android and iOS apps".
const config: CapacitorConfig = {
  appId: 'io.github.johnsherar.cellintegritymapper',
  appName: 'Cell Mapper',
  webDir: 'dist',
  // Map tile and address search servers ask apps to say who they are.
  appendUserAgent: 'CellIntegrityMapper',
  // Behind the page until it draws: the launch screen's colour (scripts/build-icons.mjs).
  backgroundColor: '#1757ac',
  plugins: {
    // The page fits itself to the notch and system bars (viewport-fit=cover in index.html).
    SystemBars: { initialViewportFitValueHint: 'cover' },
  },
};

export default config;
