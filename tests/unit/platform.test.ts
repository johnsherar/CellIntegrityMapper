import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANDROID_APK_URL, appPlatform, DATA_SITE, dataSiteBase, isNativeApp } from '../../src/lib/platform';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('where the app runs', () => {
  it('is a browser here', () => {
    expect(isNativeApp()).toBe(false);
    expect(appPlatform()).toBe('web');
  });

  it('reads the data folders beside the page in a browser, and from the website in the apps', () => {
    vi.stubGlobal('document', { baseURI: 'https://example.test/CellIntegrityMapper/' });
    expect(dataSiteBase()).toBe('https://example.test/CellIntegrityMapper/');
    // The map keeps its position after the #, and the page may be named.
    vi.stubGlobal('document', { baseURI: 'https://example.test/CellIntegrityMapper/index.html?debug=1#14/39.7392/-104.9903' });
    expect(dataSiteBase()).toBe('https://example.test/CellIntegrityMapper/');
    expect(dataSiteBase(true)).toBe('https://johnsherar.github.io/CellIntegrityMapper/');
    expect(new URL('ocid/manifest.json', DATA_SITE).href).toBe('https://johnsherar.github.io/CellIntegrityMapper/ocid/manifest.json');
  });

  it('links the latest Android build', () => {
    expect(ANDROID_APK_URL).toBe('https://github.com/johnsherar/CellIntegrityMapper/releases/download/android-latest/cell-mapper.apk');
  });
});
