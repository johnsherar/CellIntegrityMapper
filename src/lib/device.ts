/**
 * The phone's location, screen, vibration, back button and connection: the browser's APIs
 * on the web, Capacitor's native plugins in the apps. In the apps the browser versions fall
 * short: Android's web view cannot keep the screen on, vibrates only with a permission the
 * app would have to declare, and always says it is online; iOS's asks for location as
 * "localhost". The plugins load only in the apps.
 */
import { isNativeApp } from './platform';

export interface PositionFix {
  lat: number;
  lon: number;
  accuracyM: number;
}

/** Why there is no position, with the browser's codes: 1 denied, 2 unavailable, 3 timed out. */
export interface PositionFailure {
  code: 1 | 2 | 3;
  message: string;
  /** Set in the apps when the phone's location setting is off. */
  locationOff?: boolean;
}

export interface PositionOptions {
  highAccuracy: boolean;
  timeoutMs?: number;
  maxAgeMs?: number;
}

const DENIED = new Set(['OS-PLUG-GLOC-0003', 'OS-PLUG-GLOC-0008']);
const TIMED_OUT = new Set(['OS-PLUG-GLOC-0010']);
/** Location services off, a refusal to turn them on, or network and location both off. */
const LOCATION_OFF = new Set(['OS-PLUG-GLOC-0007', 'OS-PLUG-GLOC-0009', 'OS-PLUG-GLOC-0017']);

/** The geolocation plugin's error codes (its README, "Errors") as the browser's. */
export function pluginFailure(err: unknown): PositionFailure {
  const e = err as { code?: string; message?: string } | null | undefined;
  const id = e?.code ?? '';
  const code = DENIED.has(id) ? 1 : TIMED_OUT.has(id) ? 3 : 2;
  const failure: PositionFailure = { code, message: e?.message ?? String(err) };
  if (LOCATION_OFF.has(id)) failure.locationOff = true;
  return failure;
}

const webFailure = (e: GeolocationPositionError): PositionFailure => ({ code: e.code === 1 || e.code === 3 ? e.code : 2, message: e.message });
const fix = (c: { latitude: number; longitude: number; accuracy: number }): PositionFix => ({ lat: c.latitude, lon: c.longitude, accuracyM: c.accuracy });

/** True if this device can tell where it is. */
export const canLocate = () => isNativeApp() || (typeof navigator !== 'undefined' && !!navigator.geolocation);

/** The current position; rejects with a PositionFailure. */
export async function currentPosition(o: PositionOptions): Promise<PositionFix> {
  if (isNativeApp()) {
    const { Geolocation } = await import('@capacitor/geolocation');
    try {
      const p = await Geolocation.getCurrentPosition({ enableHighAccuracy: o.highAccuracy, timeout: o.timeoutMs, maximumAge: o.maxAgeMs });
      return fix(p.coords);
    } catch (err) {
      throw pluginFailure(err);
    }
  }
  return new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(
      (p) => resolve(fix(p.coords)),
      (e) => reject(webFailure(e)),
      { enableHighAccuracy: o.highAccuracy, timeout: o.timeoutMs, maximumAge: o.maxAgeMs },
    ),
  );
}

/** Follows the position until the returned function is called. */
export function watchPosition(onFix: (f: PositionFix) => void, onFailure: (f: PositionFailure) => void, o: PositionOptions): () => void {
  if (isNativeApp()) {
    let stopped = false;
    let id: string | null = null;
    void import('@capacitor/geolocation').then(async ({ Geolocation }) => {
      if (stopped) return;
      try {
        const watch = await Geolocation.watchPosition({ enableHighAccuracy: o.highAccuracy, timeout: o.timeoutMs, maximumAge: o.maxAgeMs }, (p, err) => {
          if (stopped) return;
          if (p) onFix(fix(p.coords));
          else if (err) onFailure(pluginFailure(err));
        });
        if (stopped) void Geolocation.clearWatch({ id: watch });
        else id = watch;
      } catch (err) {
        if (!stopped) onFailure(pluginFailure(err));
      }
    });
    return () => {
      stopped = true;
      if (id !== null) void import('@capacitor/geolocation').then(({ Geolocation }) => Geolocation.clearWatch({ id: id! }));
    };
  }
  if (!navigator.geolocation) {
    onFailure({ code: 2, message: 'This browser cannot share its location.' });
    return () => {};
  }
  const id = navigator.geolocation.watchPosition(
    (p) => onFix(fix(p.coords)),
    (e) => onFailure(webFailure(e)),
    { enableHighAccuracy: o.highAccuracy, timeout: o.timeoutMs, maximumAge: o.maxAgeMs },
  );
  return () => navigator.geolocation.clearWatch(id);
}

type WakeLock = { release(): Promise<void> };

/** Keeps the screen on until the returned function is called. */
export function keepScreenOn(): () => void {
  let released = false;
  if (isNativeApp()) {
    const plugin = import('@capacitor-community/keep-awake').then(({ KeepAwake }) => KeepAwake);
    void plugin.then((k) => (released ? undefined : k.keepAwake())).catch(() => {});
    return () => {
      released = true;
      void plugin.then((k) => k.allowSleep()).catch(() => {});
    };
  }
  let lock: WakeLock | null = null;
  const nav = navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<WakeLock> } };
  nav.wakeLock
    ?.request('screen')
    .then((l) => {
      if (released) void l.release().catch(() => {});
      else lock = l;
    })
    .catch(() => {});
  return () => {
    released = true;
    lock?.release().catch(() => {});
  };
}

/** A short vibration, where the device has one. */
export function buzz(ms: number): void {
  if (isNativeApp()) {
    void import('@capacitor/haptics').then(({ Haptics }) => Haptics.vibrate({ duration: ms })).catch(() => {});
    return;
  }
  navigator.vibrate?.(ms);
}

/**
 * Android's back button: `handler` closes whatever is open on top and returns true, or
 * returns false when nothing is, and the app then goes to the background as usual.
 * Does nothing outside the Android app. Returns a function that stops listening.
 */
export function onBackButton(handler: () => boolean): () => void {
  if (!isNativeApp()) return () => {};
  let stopped = false;
  let remove: (() => void) | null = null;
  void import('@capacitor/app').then(async ({ App }) => {
    const h = await App.addListener('backButton', () => {
      if (!handler()) void App.minimizeApp();
    });
    if (stopped) void h.remove();
    else remove = () => void h.remove();
  });
  return () => {
    stopped = true;
    remove?.();
  };
}

/** Whether there is a connection now. */
export async function isOnline(): Promise<boolean> {
  if (isNativeApp()) {
    const { Network } = await import('@capacitor/network');
    return (await Network.getStatus()).connected;
  }
  return navigator.onLine;
}

/** Calls `onBack` each time a connection comes back. Returns a function that stops listening. */
export function onReconnect(onBack: () => void): () => void {
  if (!isNativeApp()) {
    addEventListener('online', onBack);
    return () => removeEventListener('online', onBack);
  }
  let stopped = false;
  let remove: (() => void) | null = null;
  void import('@capacitor/network').then(async ({ Network }) => {
    let was = (await Network.getStatus()).connected;
    const h = await Network.addListener('networkStatusChange', (s) => {
      if (s.connected && !was && !stopped) onBack();
      was = s.connected;
    });
    if (stopped) void h.remove();
    else remove = () => void h.remove();
  });
  return () => {
    stopped = true;
    remove?.();
  };
}
