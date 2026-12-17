import type { RankedTower } from '../lib/ranking';
import type { TerrainPhase } from '../hooks/useTerrainRanking';
import { formatBearing, formatDistance } from '../lib/geo';
import { formatFreq, GENERATION_LABEL, generationOf } from '../lib/bands';
import { LINK_STATUS_SHORT } from '../lib/link';
import { Icon, SignalBars } from './ui';

interface Props {
  best: RankedTower;
  phase: TerrainPhase;
  onShow(): void;
  onAim(): void;
}

/** Footer under the map naming the tower with the strongest modeled signal, with a shortcut to aim at it. */
export function BestBar({ best, phase, onShow, onAim }: Props) {
  const t = best.tower;
  const carriers = [...new Set(t.cells.map((c) => c.carrier))];
  const name = t.name ?? carriers.join(' · ');
  const b = best.best;
  return (
    <section class="bestbar" aria-label="Strongest signal">
      <button type="button" class="bb-main" onClick={onShow} title="Show this tower on the map">
        <span class="bb-star" aria-hidden="true">
          <Icon name="star" size={18} />
        </span>
        <span class="bb-text">
          <span class="bb-title">
            <span class="bb-kicker">Strongest signal</span> {name}
          </span>
          <span class="bb-meta">
            {t.name && <span>{carriers.join(', ')}</span>}
            {b && (
              <span>
                {GENERATION_LABEL[generationOf(b.cell.tech)]} {b.cell.band ?? ''}
                {b.cell.freqMHz ? ` · ${formatFreq(b.cell.freqMHz)}` : ''}
              </span>
            )}
            {b && (
              <span class="bb-signal">
                <SignalBars bars={b.est.bars} title={`Estimated ${b.est.metric} ≈ ${Math.round(b.est.dbm)} dBm`} />≈{Math.round(b.est.dbm)} dBm
              </span>
            )}
            <span>
              {formatDistance(best.distanceM)} · {formatBearing(best.bearing)}
            </span>
            {best.terrain ? (
              <span class={`bb-terrain ${best.terrain.status}`}>
                <i class="dot" aria-hidden="true" />
                {LINK_STATUS_SHORT[best.terrain.status]}
                {best.terrain.lossDb >= 1 ? ` (−${Math.round(best.terrain.lossDb)} dB)` : ''}
              </span>
            ) : phase === 'checking' ? (
              <span class="bb-terrain">
                <span class="spinner" /> checking terrain…
              </span>
            ) : (
              <span class="bb-terrain">terrain not checked</span>
            )}
          </span>
        </span>
      </button>
      <button type="button" class="btn primary bb-aim" onClick={onAim}>
        <Icon name="compass" size={18} />
        <span>
          Aim<span class="hide-s"> antenna</span>
        </span>
      </button>
    </section>
  );
}
