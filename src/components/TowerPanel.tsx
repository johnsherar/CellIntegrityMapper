import type { Cell, ColorBy, Environment, Observer, Structure, Tower } from '../types';
import { bearingDeg, distanceM, formatBearing, formatDistance, formatLatLon } from '../lib/geo';
import { formatFreq, GENERATION_LABEL, generationOf } from '../lib/bands';
import { formatBandwidth } from '../lib/filters';
import { cellColor } from '../lib/colors';
import { estimateSignal } from '../lib/propagation';
import { formatCellIdentity } from '../lib/cellid';
import { LINK_STATUS_TEXT, type ProfilePoint } from '../lib/link';
import { cellTerrain, type TerrainCheck } from '../lib/ranking';
import { Icon, SignalBars } from './ui';

interface Props {
  tower: Tower;
  visibleCellIds: Set<string>;
  observer: Observer;
  environment: Environment;
  rxGainDbi: number;
  rxHeightM: number;
  /** Terrain profile from the observer to this tower, when it has been checked. */
  profile?: ProfilePoint[];
  /** Terrain on the path to this tower's strongest antenna. */
  terrain?: TerrainCheck;
  /** This tower has the strongest modeled signal at the observer. */
  isBest: boolean;
  colorBy: ColorBy;
  slots: Map<string, number>;
  darkMap: boolean;
  structures: Structure[];
  moving: boolean;
  onClose(): void;
  onAim(): void;
  onZoom(): void;
  onToggleMove(): void;
  onResetPosition(): void;
  onSnap(s: Structure): void;
}

const SNAP_RADIUS_M = 400;

export function TowerPanel(p: Props) {
  const t = p.tower;
  const dist = distanceM(p.observer, t);
  const brg = bearingDeg(p.observer, t);
  const carriers = [...new Set(t.cells.map((c) => c.carrier))];
  const nearest = t.positionEstimated && !t.positionOverridden ? nearestStructure(t, p.structures) : null;
  const byCarrier = carriers.map((name) => ({ name, cells: t.cells.filter((c) => c.carrier === name) }));
  const hidden = t.cells.length - t.cells.filter((c) => p.visibleCellIds.has(c.id)).length;

  return (
    <aside class="panel tower-panel" aria-label="Tower details">
      <header class="panel-head">
        <div>
          {p.isBest && (
            <span class="tr-best">
              <Icon name="star" size={14} /> Strongest signal at your location
            </span>
          )}
          <h2>{t.name ?? carriers.join(' · ')}</h2>
          <p class="muted small">
            {formatDistance(dist)} away · bearing {formatBearing(brg)}
          </p>
        </div>
        <button type="button" class="btn icon-btn ghost" onClick={p.onClose} aria-label="Close tower details">
          <Icon name="close" />
        </button>
      </header>

      <div class="row gap wrap">
        <button type="button" class="btn primary" onClick={p.onAim}>
          <Icon name="compass" size={18} /> Aim antenna
        </button>
        <button type="button" class="btn" onClick={p.onZoom}>
          Zoom to
        </button>
        <button type="button" class={`btn ${p.moving ? 'active' : ''}`} onClick={p.onToggleMove} aria-pressed={p.moving}>
          <Icon name="move" size={18} /> {p.moving ? 'Done moving' : 'Correct position'}
        </button>
      </div>
      {p.moving && <p class="note small">Drag the tower marker onto the real mast (the satellite map helps), then press Done.</p>}

      <dl class="facts">
        <dt>Position</dt>
        <dd>
          {formatLatLon(t)}
          {t.positionOverridden ? (
            <>
              {' '}
              · corrected by you{' '}
              <button type="button" class="link small" onClick={p.onResetPosition}>
                undo
              </button>
            </>
          ) : t.positionEstimated ? (
            <> · estimated ±{t.positionAccuracyM ?? '?'} m</>
          ) : (
            <> · surveyed</>
          )}
        </dd>
        {t.heightM !== undefined && (
          <>
            <dt>Height</dt>
            <dd>{t.heightM} m</dd>
          </>
        )}
        <dt>Carriers</dt>
        <dd>{carriers.join(', ')}</dd>
        <dt>Terrain</dt>
        <dd>
          {p.terrain ? (
            <span class={`tr-terrain ${p.terrain.status}`}>
              <i class="dot" aria-hidden="true" />
              {LINK_STATUS_TEXT[p.terrain.status]}
              {p.terrain.lossDb >= 1 ? `, about ${Math.round(p.terrain.lossDb)} dB of loss` : ''}
            </span>
          ) : (
            <span class="muted">not checked (only the most promising towers are)</span>
          )}
        </dd>
      </dl>

      {nearest && (
        <div class="callout">
          <p>
            A mast mapped in OpenStreetMap stands {formatDistance(nearest.d)} from this estimated position
            {nearest.s.operator ? ` (operator: ${nearest.s.operator})` : ''}.
          </p>
          <button type="button" class="btn small" onClick={() => p.onSnap(nearest.s)}>
            Move tower onto it
          </button>
        </div>
      )}
      {t.positionEstimated && !t.positionOverridden && (
        <p class="hint">
          OpenCelliD positions come from phones’ measurements, not surveys, and can be off by a few hundred metres. Check the
          satellite map and correct the position before aiming a high-gain antenna.
        </p>
      )}

      <h3>
        Antennas <span class="muted small">({t.cells.length}{hidden ? `, ${hidden} hidden by filters` : ''})</span>
      </h3>
      {byCarrier.map((g) => (
        <div class="carrier-group">
          <h4>{g.name}</h4>
          <ul class="cells">
            {g.cells.map((c) => (
              <CellRow
                cell={c}
                tower={t}
                observer={p.observer}
                env={p.environment}
                rxGain={p.rxGainDbi}
                rxHeightM={p.rxHeightM}
                profile={p.profile}
                color={cellColor(c, p.colorBy, p.slots, p.darkMap)}
                dim={!p.visibleCellIds.has(c.id)}
              />
            ))}
          </ul>
        </div>
      ))}
    </aside>
  );
}

function CellRow(props: {
  cell: Cell;
  tower: Tower;
  observer: Observer;
  env: Environment;
  rxGain: number;
  rxHeightM: number;
  profile?: ProfilePoint[];
  color: string;
  dim: boolean;
}) {
  const c = props.cell;
  const terrain = props.profile ? cellTerrain(props.profile, c, props.tower, props.rxHeightM) : undefined;
  const est = estimateSignal(c, props.tower, props.observer, props.env, props.rxGain, terrain?.lossDb ?? 0);
  const gen = GENERATION_LABEL[generationOf(c.tech)];
  const parts = [
    typeof c.azimuth === 'number'
      ? `Azimuth ${Math.round(c.azimuth)}°${c.azimuthEstimated ? ' (est.)' : ''} · ${c.beamwidth ?? 65}° beam`
      : c.azimuth === null
        ? 'Omnidirectional'
        : 'Direction unknown',
    `range ${formatDistance(c.rangeM)}${c.rangeEstimated ? ' (est.)' : ''}`,
  ];
  const ids = [
    c.pci !== undefined ? `${c.tech === 'UMTS' ? 'PSC' : 'PCI'} ${c.pci}` : '',
    c.cid !== undefined ? formatCellIdentity(c.tech, c.cid, c.siteId, c.sector) : '',
    c.area ? `${c.tech === 'LTE' || c.tech === 'NR' ? 'TAC' : 'LAC'} ${c.area}` : '',
    c.heightM !== undefined ? `${c.heightM} m high` : '',
  ].filter(Boolean);
  const facing =
    typeof c.azimuth !== 'number'
      ? null
      : est.inMainLobe
        ? 'Faces you'
        : `${Math.round(est.offAxisDeg ?? 0)}° off-axis`;
  return (
    <li class={`cell ${props.dim ? 'dim' : ''}`}>
      <i class={`sw ${c.azimuthEstimated ? 'dashed' : ''}`} style={{ background: props.color }} />
      <div class="cell-main">
        <div class="cell-title">
          <strong>{gen}</strong> {c.band ?? 'band unknown'}
          {c.freqMHz ? ` · ${formatFreq(c.freqMHz)}` : ''}
          {c.bandwidthMHz ? ` · ${formatBandwidth(c.bandwidthMHz)} MHz` : ''}
        </div>
        <div class="muted small">{parts.join(' · ')}</div>
        {ids.length > 0 && <div class="muted small mono">{ids.join(' · ')}</div>}
      </div>
      <div class="cell-side">
        <SignalBars bars={est.bars} title={`Estimated ${est.metric} ≈ ${Math.round(est.dbm)} dBm`} />
        <span class="small">≈{Math.round(est.dbm)} dBm</span>
        {facing && <span class={`small ${est.inMainLobe ? 'good' : 'muted'}`}>{facing}</span>}
      </div>
    </li>
  );
}

function nearestStructure(t: Tower, structures: Structure[]): { s: Structure; d: number } | null {
  let best: { s: Structure; d: number } | null = null;
  for (const s of structures) {
    const d = distanceM(t, s);
    if (d <= SNAP_RADIUS_M && (!best || d < best.d)) best = { s, d };
  }
  return best && best.d > 15 ? best : null;
}
