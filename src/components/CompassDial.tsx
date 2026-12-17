/** A tower drawn on the compass as a spoke at its bearing; the longer the spoke, the stronger the modeled signal. */
export interface DialTower {
  id: string;
  /** Degrees true from the observer. */
  bearing: number;
  /** Modeled signal quality, 0 (none) … 1 (excellent); towers at 0 are not drawn. */
  quality: number;
  color: string;
  /** Tooltip text. */
  label: string;
  /** The strongest tower nearby: drawn with a star. */
  best: boolean;
  /** Terrain blocks the line of sight: drawn dashed. */
  blocked: boolean;
}

interface Props {
  /** Direction the antenna (phone) points, degrees true; the dial turns so that it is at the top. */
  heading: number;
  /** Towers to draw; later ones are drawn on top. */
  towers: DialTower[];
  /** Aiming at one target: where it is, how close counts as on target, and whether the antenna is on it. */
  aim?: { bearing: number; tolerance: number; aligned: boolean };
  /** Half-width of the "ahead" window drawn at the top, degrees (when not aiming at one target). */
  aheadDeg?: number;
  highlightId?: string | null;
  /** Accessible description of what the dial shows. */
  label: string;
  onPick?(id: string): void;
  onHover?(id: string | null): void;
}

const R_IN = 20;
const R_OUT = 110;
const R_FACE = 116;
const R_BAND = 150;
const R_LABEL = 128;

/** Spoke length for a signal quality 0…1 (1 = excellent). */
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

function arc(r: number, from: number, to: number): string {
  const [x1, y1] = polar(r, from);
  const [x2, y2] = polar(r, to);
  return `M${x1},${y1} A${r},${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2},${y2}`;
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

const CARDINALS: Record<number, string> = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };

/**
 * The compass: a dial that turns with the heading so that what the antenna faces is at
 * the top (under the fixed lubber mark), with towers as spokes from the centre (centre =
 * no signal, outer ring = excellent). Aiming at one target adds its marker on the bezel
 * and the alignment window.
 */
export function CompassDial({ heading, towers, aim, aheadDeg, highlightId, label, onPick, onHover }: Props) {
  const ticks = [];
  for (let a = 0; a < 360; a += 5) {
    const len = a % 30 === 0 ? 10 : a % 10 === 0 ? 6 : 3.5;
    ticks.push(<line x1="0" y1={-R_BAND} x2="0" y2={-(R_BAND - len)} class={`tick ${a % 30 === 0 ? 'major' : ''}`} transform={`rotate(${a})`} />);
  }
  const labels = [];
  for (let a = 0; a < 360; a += 30) {
    const card = CARDINALS[a];
    labels.push(
      <g transform={`rotate(${a}) translate(0 ${-R_LABEL})`}>
        <text
          class={`dial-label ${card ? 'cardinal' : ''} ${a === 0 ? 'north' : ''}`}
          transform={`rotate(${heading - a})`}
          text-anchor="middle"
          dominant-baseline="central"
        >
          {card ?? a}
        </text>
      </g>,
    );
  }

  return (
    <svg class={`dial ${aim?.aligned ? 'aligned' : ''}`} viewBox="-172 -172 344 344" role="img" aria-label={label}>
      <circle r={R_BAND} class="dial-band" />
      <circle r={R_FACE} class="dial-face" />
      {!aim && aheadDeg ? <path d={wedge(R_IN, R_FACE, -aheadDeg, aheadDeg)} class="dial-ahead" /> : null}
      {[0.25, 0.5, 0.75, 1].map((q) => (
        <circle r={radius(q)} class="dial-ring" />
      ))}
      {/* fixed: the direction the antenna points */}
      {aim && <line x1="0" y1="0" x2="0" y2={-R_FACE} class="lubber-line" />}

      <g transform={`rotate(${-heading})`}>
        {ticks}
        {labels}
        {aim && (
          <>
            <path d={arc(R_BAND - 5, aim.bearing - aim.tolerance, aim.bearing + aim.tolerance)} class="tol-arc" />
            <line x1="0" y1={-R_IN} x2="0" y2={-R_FACE} class="target-line" transform={`rotate(${aim.bearing})`} />
          </>
        )}

        {towers.map((t) => {
          if (t.quality <= 0) return null; // no usable signal: listed, not drawn
          const len = radius(t.quality);
          return (
            <g
              class={`spoke ${t.best ? 'best' : ''} ${t.id === highlightId ? 'focus' : ''} ${onPick ? 'pickable' : ''}`}
              transform={`rotate(${t.bearing})`}
              onClick={onPick && (() => onPick(t.id))}
              onMouseEnter={onHover && (() => onHover(t.id))}
              onMouseLeave={onHover && (() => onHover(null))}
            >
              <title>{t.label}</title>
              <line x1="0" y1={-R_IN} x2="0" y2={-len} class={`spoke-line ${t.blocked ? 'blocked' : ''}`} style={{ stroke: t.color }} />
              {onPick && <line x1="0" y1={-R_IN} x2="0" y2={-(len + 10)} class="spoke-hit" />}
              {t.best ? (
                <path d={STAR} transform={`translate(0 ${-len}) rotate(${heading - t.bearing})`} class="spoke-star" />
              ) : (
                <circle cy={-len} r="5" class="spoke-end" style={{ fill: t.color }} />
              )}
            </g>
          );
        })}

        {aim && <path d={`M0,${-R_BAND} L-9,${-(R_BAND - 16)} L9,${-(R_BAND - 16)} Z`} class="target-mark" transform={`rotate(${aim.bearing})`} />}
      </g>

      <path d={`M0,${-(R_BAND + 3)} L-10,${-(R_BAND + 19)} L10,${-(R_BAND + 19)} Z`} class="lubber" />
      <circle r="4.5" class="hub" />
    </svg>
  );
}
