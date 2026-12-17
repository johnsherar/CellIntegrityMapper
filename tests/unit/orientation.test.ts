import { describe, expect, it } from 'vitest';
import { AngleSmoother, deviceToEarth, pitchFromEuler, poseFromEuler } from '../../src/lib/orientation';

describe('deviceToEarth', () => {
  it('identity when all angles are zero', () => {
    const v = deviceToEarth(0, 0, 0, [0, 1, 0]);
    expect(v[0]).toBeCloseTo(0);
    expect(v[1]).toBeCloseTo(1);
    expect(v[2]).toBeCloseTo(0);
  });
});

describe('poseFromEuler', () => {
  it('flat phone: heading = 360 − alpha (top edge)', () => {
    for (const alpha of [0, 30, 90, 180, 270, 345]) {
      const p = poseFromEuler(alpha, 0, 0, 'auto');
      expect(p.mode).toBe('top');
      expect(p.heading).toBeCloseTo((360 - alpha) % 360, 6);
      expect(p.pitch).toBeCloseTo(0, 6);
    }
  });

  it('tilting the top edge up raises pitch by beta', () => {
    const p = poseFromEuler(0, 20, 0, 'top');
    expect(p.pitch).toBeCloseTo(20, 6);
    expect(p.heading).toBeCloseTo(0, 6);
  });

  it('upright phone switches to the rear camera in auto mode', () => {
    // Upright (beta 90) facing east: alpha = 270 (device rotated clockwise 90° from north).
    const p = poseFromEuler(270, 90, 0, 'auto');
    expect(p.mode).toBe('camera');
    expect(p.heading).toBeCloseTo(90, 6);
    expect(p.pitch).toBeCloseTo(0, 6);
  });

  it('camera tilted up 10° above horizon', () => {
    const p = poseFromEuler(0, 100, 0, 'camera');
    expect(p.heading).toBeCloseTo(0, 6);
    expect(p.pitch).toBeCloseTo(10, 6);
  });

  it('compensates landscape screen rotation for the top edge', () => {
    // Flat, alpha 0, screen rotated 90°: screen top is the device's +x (east).
    const p = poseFromEuler(0, 0, 0, 'top', 90);
    expect(p.heading).toBeCloseTo(90, 6);
  });

  it('pitchFromEuler matches pose pitch', () => {
    expect(pitchFromEuler(25, 0, 'top')).toBeCloseTo(25, 6);
    expect(pitchFromEuler(80, 0, 'camera')).toBeCloseTo(-10, 6);
  });
});

describe('AngleSmoother', () => {
  it('averages across north without jumping to 180°', () => {
    const s = new AngleSmoother(0.5);
    s.push(350);
    const v = s.push(10);
    expect(Math.min(v, 360 - v)).toBeLessThan(1);
  });
});
