import type { RankedTower } from '../lib/ranking';
import { formatBearing, formatDistance } from '../lib/geo';
import { GENERATION_LABEL, generationOf } from '../lib/bands';
import type { Generation } from '../types';
import { SignalBars } from './ui';

interface Props {
  ranked: RankedTower[];
  selectedId: string | null;
  bestId: string | null;
  onSelect(id: string): void;
}

const GEN_ORDER: Generation[] = ['5G', '4G', '3G', '2G'];
const MAX_ROWS = 150;

export function TowerList({ ranked, selectedId, bestId, onSelect }: Props) {
  if (!ranked.length) return <p class="muted small">No towers match the current filters.</p>;
  return (
    <>
      <ol class="tower-list" aria-label="Towers by distance">
        {ranked.slice(0, MAX_ROWS).map((r) => {
          const t = r.tower;
          const gens = GEN_ORDER.filter((g) => t.cells.some((c) => generationOf(c.tech) === g));
          const carriers = [...new Set(t.cells.map((c) => c.carrier))];
          return (
            <li>
              <button type="button" class={`tower-row ${t.id === selectedId ? 'sel' : ''}`} onClick={() => onSelect(t.id)}>
                <span class="tr-main">
                  <span class="tr-carriers">{carriers.join(' · ')}</span>
                  <span class="tr-meta">
                    {gens.map((g) => (
                      <span class="tag">{GENERATION_LABEL[g]}</span>
                    ))}
                    <span class="muted">
                      {t.cells.length} antenna{t.cells.length === 1 ? '' : 's'}
                    </span>
                    {t.positionEstimated && !t.positionOverridden && <span class="muted"> · est. position</span>}
                    {t.id === bestId && <span class="tag accent">Best signal</span>}
                  </span>
                </span>
                <span class="tr-side">
                  <span class="tr-dist">{formatDistance(r.distanceM)}</span>
                  <span class="muted small">{formatBearing(r.bearing)}</span>
                  {r.best && (
                    <SignalBars
                      bars={r.best.est.bars}
                      title={`Estimated ${r.best.est.metric} ≈ ${Math.round(r.best.est.dbm)} dBm (${r.best.cell.band ?? r.best.cell.tech})`}
                    />
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {ranked.length > MAX_ROWS && <p class="muted small">Showing the nearest {MAX_ROWS} of {ranked.length}. Zoom the map or add filters.</p>}
    </>
  );
}
