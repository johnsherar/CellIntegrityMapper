import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { AngleSmoother, LinearSmoother, pitchFromEuler, poseFromEuler, type AimMode } from '../lib/orientation';

export type SensorStatus =
  | 'off'
  | 'starting'
  | 'active'
  | 'no-compass'
  | 'denied'
  | 'unsupported'
  | 'insecure';

export interface HeadingState {
  status: SensorStatus;
  /** Smoothed heading of the aim direction relative to the sensor's north (magnetic on most phones). */
  heading: number | null;
  /** Smoothed pitch of the aim direction, degrees above horizontal. */
  pitch: number | null;
  /** Reported compass accuracy in degrees (iOS only), or null. */
  accuracy: number | null;
  mode: AimMode;
  source: 'ios' | 'absolute' | null;
}

interface IOSOrientationEvent extends DeviceOrientationEvent {
  webkitCompassHeading?: number;
  webkitCompassAccuracy?: number;
}

function screenAngle(): number {
  const a = screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0;
  return ((a % 360) + 360) % 360;
}

/**
 * Live heading and pitch from the phone's orientation sensors.
 * `start()` must run in a user gesture: iOS asks for motion permission there.
 */
export function useDeviceHeading(aimMode: AimMode | 'auto') {
  const [state, setState] = useState<HeadingState>({
    status: 'off',
    heading: null,
    pitch: null,
    accuracy: null,
    mode: 'top',
    source: null,
  });
  const modeRef = useRef(aimMode);
  modeRef.current = aimMode;
  const cleanup = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    cleanup.current?.();
    cleanup.current = null;
    setState((s) => ({ ...s, status: 'off', heading: null, pitch: null }));
  }, []);

  const start = useCallback(async () => {
    cleanup.current?.();
    if (!window.isSecureContext) {
      setState((s) => ({ ...s, status: 'insecure' }));
      return;
    }
    if (typeof DeviceOrientationEvent === 'undefined') {
      setState((s) => ({ ...s, status: 'unsupported' }));
      return;
    }
    const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    if (typeof DOE.requestPermission === 'function') {
      try {
        if ((await DOE.requestPermission()) !== 'granted') {
          setState((s) => ({ ...s, status: 'denied' }));
          return;
        }
      } catch {
        setState((s) => ({ ...s, status: 'denied' }));
        return;
      }
    }
    setState((s) => ({ ...s, status: 'starting' }));

    const hSmooth = new AngleSmoother(0.2);
    const pSmooth = new LinearSmoother(0.2);
    let gotAny = false;
    let gotHeading = false;
    let sawAbsolute = false;
    let frame = 0;
    let latest: Partial<HeadingState> = {};

    const flush = () => {
      frame = 0;
      const l = latest;
      setState((s) => ({ ...s, ...l, status: gotHeading ? 'active' : s.status }));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(flush);
    };

    const handle = (e: IOSOrientationEvent, absoluteEvent: boolean) => {
      gotAny = true;
      const beta = e.beta ?? 0;
      const gamma = e.gamma ?? 0;
      const sa = screenAngle();
      const want = modeRef.current;
      if (typeof e.webkitCompassHeading === 'number' && e.webkitCompassHeading >= 0) {
        const mode: AimMode = want === 'auto' ? (Math.abs(beta) > 55 ? 'camera' : 'top') : want;
        gotHeading = true;
        latest = {
          heading: hSmooth.push(e.webkitCompassHeading),
          pitch: pSmooth.push(pitchFromEuler(beta, gamma, mode, sa)),
          accuracy: typeof e.webkitCompassAccuracy === 'number' ? e.webkitCompassAccuracy : null,
          mode,
          source: 'ios',
        };
      } else if ((absoluteEvent || e.absolute) && e.alpha !== null) {
        sawAbsolute = true;
        gotHeading = true;
        const pose = poseFromEuler(e.alpha, beta, gamma, want, sa);
        latest = {
          heading: hSmooth.push(pose.heading),
          pitch: pSmooth.push(pose.pitch),
          accuracy: null,
          mode: pose.mode,
          source: 'absolute',
        };
      } else if (!sawAbsolute && e.beta !== null) {
        // Relative orientation only: pitch works, heading does not.
        const mode: AimMode = want === 'auto' ? (Math.abs(beta) > 55 ? 'camera' : 'top') : want;
        latest = { ...latest, pitch: pSmooth.push(pitchFromEuler(beta, gamma, mode, sa)), mode };
      } else return;
      schedule();
    };

    const onAbs = (e: Event) => handle(e as IOSOrientationEvent, true);
    const onRel = (e: Event) => handle(e as IOSOrientationEvent, false);
    const hasAbs = 'ondeviceorientationabsolute' in window;
    if (hasAbs) window.addEventListener('deviceorientationabsolute', onAbs);
    window.addEventListener('deviceorientation', onRel);
    const timer = window.setTimeout(() => {
      if (!gotHeading) setState((s) => ({ ...s, status: gotAny ? 'no-compass' : 'unsupported' }));
    }, 2500);
    cleanup.current = () => {
      if (hasAbs) window.removeEventListener('deviceorientationabsolute', onAbs);
      window.removeEventListener('deviceorientation', onRel);
      window.clearTimeout(timer);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => () => cleanup.current?.(), []);

  return { state, start, stop };
}
