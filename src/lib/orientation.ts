/**
 * Device-orientation maths for the antenna-aiming compass.
 *
 * W3C DeviceOrientation angles describe the device frame relative to an Earth frame
 * (x = East, y = North, z = Up) as intrinsic Z-X'-Y'' rotations: alpha about z, beta about
 * x', gamma about y''. Rotating a device-frame vector by R = Rz(α)·Rx(β)·Ry(γ) gives its
 * direction in the Earth frame, from which heading and pitch follow.
 */
import { norm360 } from './geo';

export type Vec3 = [number, number, number];

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Rotates a device-frame vector into the Earth frame. */
export function deviceToEarth(alpha: number, beta: number, gamma: number, v: Vec3): Vec3 {
  const a = rad(alpha);
  const b = rad(beta);
  const g = rad(gamma);
  const [x, y, z] = v;
  // Ry(γ)
  const x1 = Math.cos(g) * x + Math.sin(g) * z;
  const y1 = y;
  const z1 = -Math.sin(g) * x + Math.cos(g) * z;
  // Rx(β)
  const x2 = x1;
  const y2 = Math.cos(b) * y1 - Math.sin(b) * z1;
  const z2 = Math.sin(b) * y1 + Math.cos(b) * z1;
  // Rz(α)
  const x3 = Math.cos(a) * x2 - Math.sin(a) * y2;
  const y3 = Math.sin(a) * x2 + Math.cos(a) * y2;
  return [x3, y3, z2];
}

/** Which part of the phone is aimed at the target. */
export type AimMode = 'top' | 'camera';

/**
 * Device-frame pointing vector. "top" is the top edge of the screen as the user sees it
 * (compensating for landscape rotation); "camera" is out of the back of the phone.
 */
export function aimVector(mode: AimMode, screenAngleDeg = 0): Vec3 {
  if (mode === 'camera') return [0, 0, -1];
  const s = rad(screenAngleDeg);
  return [Math.sin(s), Math.cos(s), 0];
}

export interface Pose {
  /** Heading of the aim vector, degrees clockwise from the sensor's north. */
  heading: number;
  /** Pitch of the aim vector above the horizon, degrees. */
  pitch: number;
  mode: AimMode;
}

/**
 * Heading and pitch of the chosen aim vector. With `mode = 'auto'` the top edge is used
 * while the phone lies roughly flat (e.g. along an antenna boom) and the rear camera once
 * it is held upright, where the top-edge heading becomes unstable.
 */
export function poseFromEuler(
  alpha: number,
  beta: number,
  gamma: number,
  mode: AimMode | 'auto' = 'auto',
  screenAngleDeg = 0,
): Pose {
  let m: AimMode = mode === 'auto' ? 'top' : mode;
  let v = deviceToEarth(alpha, beta, gamma, aimVector(m, screenAngleDeg));
  if (mode === 'auto' && Math.abs(v[2]) > Math.sin(rad(55))) {
    m = 'camera';
    v = deviceToEarth(alpha, beta, gamma, aimVector(m, screenAngleDeg));
  }
  const heading = norm360(deg(Math.atan2(v[0], v[1])));
  const pitch = deg(Math.asin(Math.max(-1, Math.min(1, v[2]))));
  return { heading, pitch, mode: m };
}

/** Pitch of the aim vector, from beta/gamma only (alpha does not affect pitch). */
export function pitchFromEuler(beta: number, gamma: number, mode: AimMode, screenAngleDeg = 0): number {
  const v = deviceToEarth(0, beta, gamma, aimVector(mode, screenAngleDeg));
  return deg(Math.asin(Math.max(-1, Math.min(1, v[2]))));
}

/**
 * Exponential smoothing for angles (handles the 359°→0° wrap) so the compass needle does
 * not jitter. `factor` in (0, 1]: higher reacts faster.
 */
export class AngleSmoother {
  private s = 0;
  private c = 0;
  private primed = false;
  constructor(private factor = 0.25) {}

  push(angleDeg: number): number {
    const sn = Math.sin(rad(angleDeg));
    const cs = Math.cos(rad(angleDeg));
    if (!this.primed) {
      this.s = sn;
      this.c = cs;
      this.primed = true;
    } else {
      this.s += this.factor * (sn - this.s);
      this.c += this.factor * (cs - this.c);
    }
    return norm360(deg(Math.atan2(this.s, this.c)));
  }

  reset(): void {
    this.primed = false;
  }
}

/** Plain exponential smoothing for linear quantities such as pitch. */
export class LinearSmoother {
  private v = 0;
  private primed = false;
  constructor(private factor = 0.25) {}
  push(x: number): number {
    if (!this.primed) {
      this.v = x;
      this.primed = true;
    } else this.v += this.factor * (x - this.v);
    return this.v;
  }
}
