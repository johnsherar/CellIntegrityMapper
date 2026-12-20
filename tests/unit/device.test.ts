import { afterEach, describe, expect, it, vi } from 'vitest';
import { buzz, currentPosition, isOnline, keepScreenOn, onBackButton, onReconnect, pluginFailure, watchPosition } from '../../src/lib/device';

// The browser's versions: this file runs outside the apps (see device-native.test.ts).

afterEach(() => {
  vi.unstubAllGlobals();
});

const coords = { latitude: 39.7392, longitude: -104.9903, accuracy: 12 };

describe("the geolocation plugin's errors", () => {
  it('reads as the browser would report them', () => {
    expect(pluginFailure({ code: 'OS-PLUG-GLOC-0003', message: 'Location permission request was denied.' })).toEqual({
      code: 1,
      message: 'Location permission request was denied.',
    });
    expect(pluginFailure({ code: 'OS-PLUG-GLOC-0008', message: 'Restricted.' }).code).toBe(1);
    expect(pluginFailure({ code: 'OS-PLUG-GLOC-0010', message: 'Could not obtain location in time.' }).code).toBe(3);
    expect(pluginFailure({ code: 'OS-PLUG-GLOC-0002', message: 'There was an error.' })).toEqual({ code: 2, message: 'There was an error.' });
    expect(pluginFailure('Something broke')).toEqual({ code: 2, message: 'Something broke' });
    expect(pluginFailure(null)).toEqual({ code: 2, message: 'null' });
  });

  it("notes when the phone's location setting is off", () => {
    for (const code of ['OS-PLUG-GLOC-0007', 'OS-PLUG-GLOC-0009', 'OS-PLUG-GLOC-0017'])
      expect(pluginFailure({ code, message: 'Off.' })).toEqual({ code: 2, message: 'Off.', locationOff: true });
  });
});

describe("in a browser, the browser's own APIs", () => {
  it('finds the position, with the options asked for', async () => {
    const getCurrentPosition = vi.fn((ok: PositionCallback, _fail?: PositionErrorCallback, _o?: PositionOptions) => ok({ coords } as GeolocationPosition));
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
    await expect(currentPosition({ highAccuracy: true, timeoutMs: 10_000, maxAgeMs: 0 })).resolves.toEqual({ lat: 39.7392, lon: -104.9903, accuracyM: 12 });
    expect(getCurrentPosition.mock.calls[0][2]).toEqual({ enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 });
  });

  it('passes on why there is no position', async () => {
    for (const code of [1, 2, 3]) {
      vi.stubGlobal('navigator', {
        geolocation: { getCurrentPosition: (_: PositionCallback, fail: PositionErrorCallback) => fail({ code, message: `code ${code}` } as GeolocationPositionError) },
      });
      await expect(currentPosition({ highAccuracy: false })).rejects.toEqual({ code, message: `code ${code}` });
    }
  });

  it('follows the position until told to stop', () => {
    let report: PositionCallback = () => {};
    const clearWatch = vi.fn();
    vi.stubGlobal('navigator', {
      geolocation: {
        watchPosition: (ok: PositionCallback) => {
          report = ok;
          return 7;
        },
        clearWatch,
      },
    });
    const fixes: unknown[] = [];
    const stop = watchPosition((f) => fixes.push(f), () => {}, { highAccuracy: true });
    report({ coords } as GeolocationPosition);
    expect(fixes).toEqual([{ lat: 39.7392, lon: -104.9903, accuracyM: 12 }]);
    stop();
    expect(clearWatch).toHaveBeenCalledWith(7);
  });

  it('says so when the browser cannot share its location', () => {
    vi.stubGlobal('navigator', {});
    const failures: unknown[] = [];
    watchPosition(() => {}, (f) => failures.push(f), { highAccuracy: true })();
    expect(failures).toEqual([{ code: 2, message: 'This browser cannot share its location.' }]);
  });

  it('keeps the screen on with a wake lock, and lets it go', async () => {
    const release = vi.fn(async () => {});
    vi.stubGlobal('navigator', { wakeLock: { request: vi.fn(async () => ({ release })) } });
    const done = keepScreenOn();
    await vi.waitFor(() => expect((navigator as unknown as { wakeLock: { request: ReturnType<typeof vi.fn> } }).wakeLock.request).toHaveBeenCalledWith('screen'));
    await Promise.resolve();
    done();
    expect(release).toHaveBeenCalledTimes(1);
    // Let go before the lock arrived: it is released as soon as it does.
    const late = vi.fn(async () => {});
    vi.stubGlobal('navigator', { wakeLock: { request: async () => ({ release: late }) } });
    keepScreenOn()();
    await vi.waitFor(() => expect(late).toHaveBeenCalledTimes(1));
    // No wake lock at all is fine too.
    vi.stubGlobal('navigator', {});
    expect(() => keepScreenOn()()).not.toThrow();
  });

  it('vibrates where it can', () => {
    const vibrate = vi.fn();
    vi.stubGlobal('navigator', { vibrate });
    buzz(60);
    expect(vibrate).toHaveBeenCalledWith(60);
    vi.stubGlobal('navigator', {});
    expect(() => buzz(60)).not.toThrow();
  });

  it('has no back button to listen to', () => {
    const handler = vi.fn(() => true);
    expect(() => onBackButton(handler)()).not.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });

  it('reads the connection from the browser, and hears it come back', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(await isOnline()).toBe(false);
    const listeners = new Map<string, () => void>();
    vi.stubGlobal('addEventListener', (type: string, fn: () => void) => listeners.set(type, fn));
    vi.stubGlobal('removeEventListener', (type: string, fn: () => void) => listeners.get(type) === fn && listeners.delete(type));
    const back = vi.fn();
    const stop = onReconnect(back);
    listeners.get('online')!();
    expect(back).toHaveBeenCalledTimes(1);
    stop();
    expect(listeners.has('online')).toBe(false);
  });
});
