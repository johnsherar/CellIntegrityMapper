import type { RankedTower } from '../lib/ranking';
import { formatBearing, formatDistance } from '../lib/geo';

interface Props {
  /** Towers to draw, strongest first. */
  towers: RankedTower[];
  /** Direction the phone (antenna) points, degrees true; the rose turns so it is at the top. */
  heading: number;
  bestId: string | null;
  focusId: string | null;
  /** Half-width of the "ahead" window drawn at the top, degrees. */
  aheadDeg: number;
  colorFor(r: RankedTower): string;
  onFocus(id: string): void;
}

const R_IN = 22;
const R_OUT = 122;
const BAND_IN = 125;
const BAND_OUT = 141;

/** Radius for a signal quality 0…1 (1 = excellent). */
const radius = (q: number) => R_IN + Math.max(0, Math.min(1, q)) * (R_OUT - R_IN);

function polar(r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [r * Math.sin(a), -r * Math.cos(a)];
}

function wedge(r0: number, r1: number, from: number, to: number): string {
  const [x0, y0] = polar(r1, from);
  const [x1, y1] = polar(r1, to);
  const [x2, y2] = polar(r0, to);
  const [x3, y3] = polar(r0, from);
  const large = to - from > 180 ? 1 : 0;
  return `M${x0},${y0} A${r1},${r1} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${r0},${r0} 0 ${large} 0 ${x3},${y3} Z`;
}

const STAR = (() => {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 10 : 4.3;
    const [x, y] = polar(r, i * 36);
    pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return `M${pts.join(' L')} Z`;
})();

/**
 * Polar chart of nearby towers: each tower is a spoke at its bearing whose length is its
 * modeled signal (centre = no signal, outer ring = excellent). The rose turns with the
 * heading so that what the antenna faces is always at the top.
 */
export function SignalRose({ towers, heading, bestId, focusId, aheadDeg, colorFor, onFocus }: Props) {
  const ticks = [];
  for (let a = 0; a < 360; a += 10) {
    if (a % 90 === 0) continue;
    const major = a % 30 === 0;
    ticks.push(<line x1="0" y1={-BAND_OUT + 1} x2="0" y2={major ? -BAND_IN - 3 : -BAND_OUT + 6} class="tick" transform={`rotate(${a})`} />);
  }
  const best = towers.find((r) => r.tower.id === bestId);
  return (
    <svg
      class="rose"
      viewBox="-162 -162 324 324"
      role="img"
      aria-label={`Signal compass with ${towers.length} towers${
        best ? `; strongest ${formatDistance(best.distanceM)} away at ${Math.round(best.bearing)} degrees` : ''
      }. The list next to it has the same towers.`}
    >
      <circle r={BAND_OUT} class="rose-band" />
      <circle r={BAND_IN} class="rose-face" />
      <path d={wedge(R_IN, R_OUT, -aheadDeg, aheadDeg)} class="rose-ahead" />
      {[0.25, 0.5, 0.75, 1].map((q) => (
        <circle r={radius(q)} class="rose-ring" />
      ))}

      <g transform={`rotate(${-heading})`}>
        {ticks}
        {(['N', 'E', 'S', 'W'] as const).map((l, i) => (
          <g transform={`rotate(${i * 90}) translate(0 ${-(BAND_IN + BAND_OUT) / 2})`}>
            <text class={`rose-cardinal ${l === 'N' ? 'north' : ''}`} transform={`rotate(${heading - i * 90})`} text-anchor="middle" dominant-baseline="central">
              {l}
            </text>
          </g>
        ))}

        {[...towers].reverse().map((r) => {
          const id = r.tower.id;
          const q = r.best?.est.quality ?? 0;
          if (q <= 0) return null; // no usable signal: listed, not drawn
          const len = radius(q);
          const color = colorFor(r);
          const isBest = id === bestId;
          const isFocus = id === focusId;
          const blocked = r.terrain?.status === 'blocked';
          const label = `${r.tower.name ?? [...new Set(r.tower.cells.map((c) => c.carrier))].join(', ')}: ${
            r.best ? `≈${Math.round(r.best.est.dbm)} dBm, ` : ''
          }${formatDistance(r.distanceM)} at ${formatBearing(r.bearing)}${blocked ? ', terrain in the way' : ''}`;
          return (
            <g
              class={`spoke ${isBest ? 'best' : ''} ${isFocus ? 'focus' : ''}`}
              transform={`rotate(${r.bearing})`}
              onClick={() => onFocus(id)}
              onMouseEnter={() => onFocus(id)}
            >
              <title>{label}</title>
              <line x1="0" y1={-R_IN} x2="0" y2={-len} class={`spoke-line ${blocked ? 'blocked' : ''}`} style={{ stroke: color }} />
              <line x1="0" y1={-R_IN} x2="0" y2={-(len + 10)} class="spoke-hit" />
              {isBest ? (
                <path d={STAR} transform={`translate(0 ${-len}) rotate(${heading - r.bearing})`} class="spoke-star" />
              ) : (
                <circle cy={-len} r="5" class="spoke-end" style={{ fill: color }} />
              )}
            </g>
          );
        })}
      </g>

      {/* fixed lubber mark: the direction the antenna points */}
      <path d="M0,-143 L-10,-159 L10,-159 Z" class="lubber" />
      <circle r="4" class="hub" />
    </svg>
  );
}
