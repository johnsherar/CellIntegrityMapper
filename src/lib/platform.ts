/**
 * Where the app runs: in a browser, or as the Android or iOS app (the same web app inside a
 * native shell, made with Capacitor). The apps carry the app's own files, so they open
 * with no signal and need no service worker, and they read the daily cell files and the
 * mast tiles from the website instead of from beside the page.
 */
import { Capacitor } from '@capacitor/core';

export type AppPlatform = 'web' | 'android' | 'ios';

/** True inside the Android or iOS app. */
export const isNativeApp = (): boolean => Capacitor.isNativePlatform();

export const appPlatform = (): AppPlatform => {
  const p = Capacitor.getPlatform();
  return p === 'android' || p === 'ios' ? p : 'web';
};

/** The website that publishes the daily cell files (ocid/) and mast tiles (osm/). */
export const DATA_SITE: string = import.meta.env.VITE_DATA_SITE || 'https://johnsherar.github.io/CellIntegrityMapper/';

/** Where the Android app can be downloaded: the latest build, from the app workflow. */
export const ANDROID_APK_URL: string =
  import.meta.env.VITE_ANDROID_APK_URL || 'https://github.com/johnsherar/CellIntegrityMapper/releases/download/android-latest/cell-mapper.apk';

/** The folder the data folders sit in: beside the page in a browser, the website in the apps. */
export function dataSiteBase(native = isNativeApp()): string {
  // The page's folder: not its name, query or #map position, which change as the map moves.
  return native ? DATA_SITE : new URL('.', document.baseURI).href;
}
