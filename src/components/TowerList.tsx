import type { Generation, TowerSort } from '../types';
import { bySignal, type RankedTower } from '../lib/ranking';
import { formatBearing, formatDistance } from '../lib/geo';
import { GENERATION_LABEL, generationOf } from '../lib/bands';
import { LINK_STATUS_SHORT } from '../lib/link';
import type { TerrainPhase } from '../hooks/useTerrainRanking';
import { Icon, Segmented, SignalBars } from './ui';

interface Props {
  ranked: RankedTower[];
  sort: TowerSort;
  selectedId: string | null;
  bestId: string | null;
  terrainPhase: TerrainPhase;
  terrainChecked: number;
  terrainMissing: number;
  onSort(s: TowerSort): void;
  onSelect(id: string): void;
}

const GEN_ORDER: Generation[] = ['5G', '4G', '3G', '2G'];
const MAX_ROWS = 150;

export function TowerList({ ranked, sort, selectedId, bestId, terrainPhase, terrainChecked, terrainMissing, onSort, onSelect }: Props) {
  if (!ranked.length) return <p class="muted small">No towers match the current filters.</p>;
  const rows = sort === 'signal' ? bySignal(ranked) : ranked;
  return (
    <>
      <div class="list-tools">
        <Segmented<TowerSort>
          label="Sort towers"
          value={sort}
          onChange={onSort}
          options={[
            { value: 'signal', label: 'Strongest first', title: 'Usable LTE/5G first, then 3G, then 2G; strongest signal within each' },
            { value: 'distance', label: 'Nearest first' },
          ]}
        />
      </div>
      <p class="muted small terrain-note" aria-live="polite">
        {terrainPhase === 'checking' ? (
          <>
            <span class="spinner" /> Checking terrain between you and the strongest towers…
          </>
        ) : terrainPhase === 'unavailable' ? (
          'Terrain data unavailable, so signal estimates ignore hills.'
        ) : terrainChecked > 0 && terrainMissing > 0 ? (
          `Estimates include terrain for ${terrainChecked} of the ${terrainChecked + terrainMissing} most promising towers. For the rest it could not be loaded, so theirs ignore hills.`
        ) : terrainChecked > 0 ? (
          `Estimates include terrain for the ${terrainChecked} most promising tower${terrainChecked === 1 ? '' : 's'}.`
        ) : null}
      </p>
      <ol class="tower-list" aria-label={sort === 'signal' ? 'Towers, strongest signal first' : 'Towers, nearest first'}>
        {rows.slice(0, MAX_ROWS).map((r) => {
          const t = r.tower;
          const gens = GEN_ORDER.filter((g) => t.cells.some((c) => generationOf(c.tech) === g));
          const carriers = [...new Set(t.cells.map((c) => c.carrier))];
          const isBest = t.id === bestId;
          return (
            <li>
              <button
                type="button"
                class={`tower-row ${t.id === selectedId ? 'sel' : ''} ${isBest ? 'best' : ''}`}
                onClick={() => onSelect(t.id)}
              >
                <span class="tr-main">
                  {isBest && (
                    <span class="tr-best">
                      <Icon name="star" size={14} /> Strongest signal
                    </span>
                  )}
                  <span class="tr-carriers">{carriers.join(' · ')}</span>
                  <span class="tr-meta">
                    {gens.map((g) => (
                      <span class="tag">{GENERATION_LABEL[g]}</span>
                    ))}
                    <span class="muted">
                      {t.cells.length} antenna{t.cells.length === 1 ? '' : 's'}
                    </span>
                    {t.positionEstimated && !t.positionOverridden && <span class="muted"> · est. position</span>}
                  </span>
                  {r.terrain && (
                    <span class={`tr-terrain ${r.terrain.status}`}>
                      <i class="dot" aria-hidden="true" />
                      {LINK_STATUS_SHORT[r.terrain.status]}
                      {r.terrain.lossDb >= 1 ? ` (−${Math.round(r.terrain.lossDb)} dB)` : ''}
                    </span>
                  )}
                </span>
                <span class="tr-side">
                  <span class="tr-dist">{formatDistance(r.distanceM)}</span>
                  <span class="muted small">{formatBearing(r.bearing)}</span>
                  {r.best && (
                    <span class="tr-signal">
                      <SignalBars
                        bars={r.best.est.bars}
                        title={`Estimated ${r.best.est.metric} ≈ ${Math.round(r.best.est.dbm)} dBm (${r.best.cell.band ?? r.best.cell.tech})`}
                      />
                      <span class="small">{Math.round(r.best.est.dbm)} dBm</span>
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {ranked.length > MAX_ROWS && (
        <p class="muted small">
          Showing the {sort === 'signal' ? 'strongest' : 'nearest'} {MAX_ROWS} of {ranked.length}. Zoom the map or add filters.
        </p>
      )}
    </>
  );
}
