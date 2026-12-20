import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buzz, currentPosition, isOnline, keepScreenOn, onBackButton, onReconnect, watchPosition, type PositionFailure, type PositionFix } from '../../src/lib/device';

// The apps' versions, with Capacitor's plugins faked: this file runs as if inside the app.

const plugins = vi.hoisted(() => {
  type WatchCallback = (p: { coords: { latitude: number; longitude: number; accuracy: number } } | null, err?: unknown) => void;
  type Status = { connected: boolean; connectionType: string };
  const state = {
    watch: null as WatchCallback | null,
    back: null as (() => void) | null,
    network: null as ((s: Status) => void) | null,
    connected: false,
  };
  const handle = () => ({ remove: vi.fn(async () => {}) });
  return {
    state,
    Geolocation: {
      getCurrentPosition: vi.fn(),
      watchPosition: vi.fn(async (_o: unknown, cb: WatchCallback) => {
        state.watch = cb;
        return 'watch-1';
      }),
      clearWatch: vi.fn(async () => {}),
    },
    KeepAwake: { keepAwake: vi.fn(async () => {}), allowSleep: vi.fn(async () => {}) },
    Haptics: { vibrate: vi.fn(async () => {}) },
    App: {
      handles: [] as ReturnType<typeof handle>[],
      addListener: vi.fn(async function (this: void, _e: string, fn: () => void) {
        state.back = fn;
        const h = handle();
        plugins.App.handles.push(h);
        return h;
      }),
      minimizeApp: vi.fn(async () => {}),
    },
    Network: {
      handles: [] as ReturnType<typeof handle>[],
      getStatus: vi.fn(async (): Promise<Status> => ({ connected: state.connected, connectionType: state.connected ? 'cellular' : 'none' })),
      addListener: vi.fn(async (_e: string, fn: (s: Status) => void) => {
        state.network = fn;
        const h = handle();
        plugins.Network.handles.push(h);
        return h;
      }),
    },
  };
});

vi.mock('../../src/lib/platform', () => ({ isNativeApp: () => true }));
vi.mock('@capacitor/geolocation', () => ({ Geolocation: plugins.Geolocation }));
vi.mock('@capacitor-community/keep-awake', () => ({ KeepAwake: plugins.KeepAwake }));
vi.mock('@capacitor/haptics', () => ({ Haptics: plugins.Haptics }));
vi.mock('@capacitor/app', () => ({ App: plugins.App }));
vi.mock('@capacitor/network', () => ({ Network: plugins.Network }));

const coords = { latitude: 39.7392, longitude: -104.9903, accuracy: 12 };
const FIX = { lat: 39.7392, lon: -104.9903, accuracyM: 12 };

beforeEach(() => {
  vi.clearAllMocks();
  plugins.App.handles.length = 0;
  plugins.Network.handles.length = 0;
  Object.assign(plugins.state, { watch: null, back: null, network: null, connected: false });
});

describe('in the apps, the native plugins', () => {
  it('find the position, and say why there is none', async () => {
    plugins.Geolocation.getCurrentPosition.mockResolvedValueOnce({ coords });
    await expect(currentPosition({ highAccuracy: true, timeoutMs: 10_000, maxAgeMs: 0 })).resolves.toEqual(FIX);
    expect(plugins.Geolocation.getCurrentPosition).toHaveBeenCalledWith({ enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 });
    plugins.Geolocation.getCurrentPosition.mockRejectedValueOnce({ code: 'OS-PLUG-GLOC-0003', message: 'Location permission request was denied.' });
    await expect(currentPosition({ highAccuracy: true })).rejects.toEqual({ code: 1, message: 'Location permission request was denied.' });
  });

  it('follow the position until told to stop', async () => {
    const fixes: PositionFix[] = [];
    const failures: PositionFailure[] = [];
    const stop = watchPosition((f) => fixes.push(f), (f) => failures.push(f), { highAccuracy: true, maxAgeMs: 2000 });
    await vi.waitFor(() => expect(plugins.state.watch).not.toBeNull());
    expect(plugins.Geolocation.watchPosition.mock.calls[0][0]).toEqual({ enableHighAccuracy: true, timeout: undefined, maximumAge: 2000 });
    plugins.state.watch!({ coords });
    plugins.state.watch!(null, { code: 'OS-PLUG-GLOC-0010', message: 'Could not obtain location in time.' });
    expect(fixes).toEqual([FIX]);
    expect(failures).toEqual([{ code: 3, message: 'Could not obtain location in time.' }]);
    await Promise.resolve(); // the watch's id arrives
    stop();
    await vi.waitFor(() => expect(plugins.Geolocation.clearWatch).toHaveBeenCalledWith({ id: 'watch-1' }));
    plugins.state.watch!({ coords });
    expect(fixes).toHaveLength(1);
  });

  it('stop a watch that was called off before it started', async () => {
    const onFix = vi.fn();
    watchPosition(onFix, () => {}, { highAccuracy: true })();
    await new Promise((r) => setTimeout(r, 10));
    // Either it never started, or it was cleared as soon as it did.
    if (plugins.Geolocation.watchPosition.mock.calls.length) expect(plugins.Geolocation.clearWatch).toHaveBeenCalledWith({ id: 'watch-1' });
    plugins.state.watch?.({ coords });
    expect(onFix).not.toHaveBeenCalled();
  });

  it('keep the screen on, and let it sleep again', async () => {
    const release = keepScreenOn();
    await vi.waitFor(() => expect(plugins.KeepAwake.keepAwake).toHaveBeenCalledTimes(1));
    release();
    await vi.waitFor(() => expect(plugins.KeepAwake.allowSleep).toHaveBeenCalledTimes(1));
    vi.clearAllMocks();
    keepScreenOn()(); // let go at once
    await vi.waitFor(() => expect(plugins.KeepAwake.allowSleep).toHaveBeenCalledTimes(1));
    expect(plugins.KeepAwake.keepAwake).not.toHaveBeenCalled();
  });

  it('vibrate', async () => {
    buzz(60);
    await vi.waitFor(() => expect(plugins.Haptics.vibrate).toHaveBeenCalledWith({ duration: 60 }));
  });

  it("close what is open with Android's back button, or send the app to the background", async () => {
    let open = 2;
    const stop = onBackButton(() => (open > 0 ? (open--, true) : false));
    await vi.waitFor(() => expect(plugins.state.back).not.toBeNull());
    expect(plugins.App.addListener.mock.calls[0][0]).toBe('backButton');
    plugins.state.back!();
    plugins.state.back!();
    expect(plugins.App.minimizeApp).not.toHaveBeenCalled();
    plugins.state.back!();
    expect(plugins.App.minimizeApp).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    stop();
    expect(plugins.App.handles[0].remove).toHaveBeenCalledTimes(1);
  });

  it('read the connection, and hear it come back', async () => {
    plugins.state.connected = true;
    expect(await isOnline()).toBe(true);
    plugins.state.connected = false;
    expect(await isOnline()).toBe(false);

    const back = vi.fn();
    const stop = onReconnect(back);
    await vi.waitFor(() => expect(plugins.state.network).not.toBeNull());
    const report = (connected: boolean) => plugins.state.network!({ connected, connectionType: connected ? 'wifi' : 'none' });
    report(true);
    report(true); // still connected: not news
    expect(back).toHaveBeenCalledTimes(1);
    report(false);
    report(true);
    expect(back).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    stop();
    expect(plugins.Network.handles[0].remove).toHaveBeenCalledTimes(1);
    report(false);
    report(true);
    expect(back).toHaveBeenCalledTimes(2);
  });
});
