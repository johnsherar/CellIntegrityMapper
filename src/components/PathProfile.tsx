import { useEffect, useRef, useState } from 'preact/hooks';
import type { LinkAnalysis } from '../lib/link';
import { formatDistance } from '../lib/geo';

interface Props {
  link: LinkAnalysis;
  rxLabel: string;
  txLabel: string;
}

const H = 210;
const M = { top: 14, right: 14, bottom: 30, left: 48 };

function niceStep(range: number, target: number): number {
  const raw = range / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n >= 5 ? 10 : n >= 2 ? 5 : n >= 1 ? 2 : 1) * mag;
}

/**
 * Terrain profile between the receive antenna and the tower: bare-earth terrain (with
 * Earth bulge), the straight line of sight, and the first Fresnel zone around it.
 */
export function PathProfile({ link, rxLabel, txLabel }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(320);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    if (!wrap.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);

  const pts = link.points;
  const D = link.distanceM || 1;
  const lo = Math.min(...pts.map((p) => Math.min(p.terrainM, p.losM - p.fresnelM)));
  const hi = Math.max(...pts.map((p) => Math.max(p.terrainM, p.losM + p.fresnelM)), link.rxAslM, link.txAslM);
  const pad = Math.max(5, (hi - lo) * 0.08);
  const y0 = lo - pad;
  const y1 = hi + pad;
  const iw = W - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const x = (d: number) => M.left + (d / D) * iw;
  const y = (v: number) => M.top + (1 - (v - y0) / (y1 - y0)) * ih;

  const terrainPath =
    `M${x(0)},${y(y0)} ` + pts.map((p) => `L${x(p.distM).toFixed(1)},${y(p.terrainM).toFixed(1)}`).join(' ') + ` L${x(D)},${y(y0)} Z`;
  const fresnelPath =
    pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.distM).toFixed(1)},${y(p.losM + p.fresnelM).toFixed(1)}`).join(' ') +
    ' ' +
    [...pts]
      .reverse()
      .map((p) => `L${x(p.distM).toFixed(1)},${y(p.losM - p.fresnelM).toFixed(1)}`)
      .join(' ') +
    ' Z';

  const yStep = niceStep(y1 - y0, 4);
  const yTicks: number[] = [];
  for (let v = Math.ceil(y0 / yStep) * yStep; v <= y1; v += yStep) yTicks.push(v);
  const xStepKm = niceStep(D / 1000, 5);
  const xTicks: number[] = [];
  for (let v = 0; v <= D / 1000 + 1e-9; v += xStepKm) xTicks.push(v);

  const worst = link.status !== 'clear' ? pts.reduce((a, b) => (Math.abs(b.distM - link.worstAtM) < Math.abs(a.distM - link.worstAtM) ? b : a)) : null;

  const onMove = (e: PointerEvent) => {
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    const px = e.clientX - rect.left;
    const d = ((px - M.left) / iw) * D;
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i].distM - d) < Math.abs(pts[best].distM - d)) best = i;
    setHover(best);
  };

  const hp = hover !== null ? pts[hover] : null;

  return (
    <div class="profile viz-root" ref={wrap}>
      <div class="profile-legend" aria-hidden="true">
        <span>
          <svg width="18" height="8">
            <line x1="0" y1="4" x2="18" y2="4" stroke="var(--series-1)" stroke-width="2" />
          </svg>
          Line of sight
        </span>
        <span>
          <i class="sw" style={{ background: 'var(--series-2-soft)', borderColor: 'var(--series-2)' }} />
          1st Fresnel zone
        </span>
        <span>
          <i class="sw" style={{ background: 'var(--terrain)' }} />
          Terrain + Earth curve
        </span>
      </div>
      <div class="profile-plot">
        <svg
          width={W}
          height={H}
          role="img"
          aria-label={`Terrain profile over ${formatDistance(D)}; ${link.status === 'blocked' ? 'terrain blocks the line of sight' : link.status === 'fresnel' ? 'line of sight with partial Fresnel obstruction' : 'clear line of sight'}`}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        >
          {yTicks.map((v) => (
            <g>
              <line x1={M.left} x2={W - M.right} y1={y(v)} y2={y(v)} class="grid" />
              <text x={M.left - 6} y={y(v)} class="tick" text-anchor="end" dominant-baseline="middle">
                {Math.round(v)}
              </text>
            </g>
          ))}
          {xTicks.map((v) => (
            <text x={x(v * 1000)} y={H - M.bottom + 16} class="tick" text-anchor="middle">
              {v % 1 === 0 ? v : v.toFixed(1)}
            </text>
          ))}
          <text x={W - M.right} y={H - 2} class="axis-title" text-anchor="end">
            km
          </text>
          <text x={4} y={M.top - 4} class="axis-title">
            m ASL
          </text>
          <path d={terrainPath} class="terrain" />
          <path d={fresnelPath} class="fresnel" />
          <line x1={x(0)} y1={y(link.rxAslM)} x2={x(D)} y2={y(link.txAslM)} class="los" />
          {/* antenna masts */}
          <line x1={x(0)} x2={x(0)} y1={y(pts[0].groundM)} y2={y(link.rxAslM)} class="mast" />
          <line x1={x(D)} x2={x(D)} y1={y(pts[pts.length - 1].groundM)} y2={y(link.txAslM)} class="mast" />
          <circle cx={x(0)} cy={y(link.rxAslM)} r="4" class="end" />
          <circle cx={x(D)} cy={y(link.txAslM)} r="4" class="end" />
          <text x={x(0) + 6} y={y(link.rxAslM) - 8} class="label">
            {rxLabel}
          </text>
          <text x={x(D) - 6} y={y(link.txAslM) - 8} class="label" text-anchor="end">
            {txLabel}
          </text>
          {worst && (
            <g>
              <circle cx={x(worst.distM)} cy={y(worst.terrainM)} r="5" class={link.status === 'blocked' ? 'obstacle' : 'obstacle warn'} />
            </g>
          )}
          {hp && (
            <g class="crosshair">
              <line x1={x(hp.distM)} x2={x(hp.distM)} y1={M.top} y2={H - M.bottom} />
            </g>
          )}
          <rect x={M.left} y={M.top} width={iw} height={ih} fill="transparent" />
        </svg>
        {hp && (
          <div class="tooltip" style={{ left: `${Math.min(W - 170, Math.max(0, x(hp.distM) + 10))}px`, top: '8px' }}>
            <div>
              <strong>{formatDistance(hp.distM)}</strong> <span class="muted">from you</span>
            </div>
            <div>
              <strong>{Math.round(hp.groundM)} m</strong> <span class="muted">terrain</span>
            </div>
            <div>
              <strong>{Math.round(hp.losM)} m</strong> <span class="muted">line of sight</span>
            </div>
            <div>
              <strong class={hp.clearanceM < 0 ? 'bad' : ''}>{hp.clearanceM >= 0 ? '+' : ''}{Math.round(hp.clearanceM)} m</strong>{' '}
              <span class="muted">clearance</span>
            </div>
            <div>
              <strong>{hp.fresnelM.toFixed(1)} m</strong> <span class="muted">Fresnel radius</span>
            </div>
          </div>
        )}
      </div>
      <details class="table-view">
        <summary>Profile data</summary>
        <table>
          <thead>
            <tr>
              <th>Distance</th>
              <th>Terrain (m)</th>
              <th>Line of sight (m)</th>
              <th>Clearance (m)</th>
              <th>Fresnel radius (m)</th>
            </tr>
          </thead>
          <tbody>
            {pts
              .filter((_, i) => i % 5 === 0 || i === pts.length - 1)
              .map((p) => (
                <tr>
                  <td>{formatDistance(p.distM)}</td>
                  <td>{Math.round(p.groundM)}</td>
                  <td>{Math.round(p.losM)}</td>
                  <td>{Math.round(p.clearanceM)}</td>
                  <td>{p.fresnelM.toFixed(1)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
