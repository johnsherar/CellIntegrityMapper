import type { ColorBy, Filters, Generation } from '../types';
import { FREQ_CLASSES, GENERATION_LABEL } from '../lib/bands';
import { ALL_GENERATIONS, DEFAULT_FILTERS, type Facets, toggle } from '../lib/filters';
import { carrierColor, freqClassColor, generationColor } from '../lib/colors';
import { Chip } from './ui';

interface Props {
  filters: Filters;
  facets: Facets;
  slots: Map<string, number>;
  colorBy: ColorBy;
  darkMap: boolean;
  onChange(f: Filters): void;
  shownTowers: number;
  totalTowers: number;
  shownCells: number;
  /** Top of the distance slider, km: at least the search radius. */
  distanceMaxKm: number;
}

export function FilterPanel({ filters: f, facets, slots, colorBy, darkMap, onChange, distanceMaxKm, ...counts }: Props) {
  const set = (patch: Partial<Filters>) => onChange({ ...f, ...patch });
  const genOn = (g: Generation) => f.generations.includes(g);

  const toggleGen = (g: Generation) =>
    set({ generations: genOn(g) ? f.generations.filter((x) => x !== g) : [...f.generations, g] });

  const bandsByClass = FREQ_CLASSES.map((fc) => ({
    ...fc,
    bands: facets.bands.filter((b) => b.freqClass === fc.id),
  })).filter((g) => g.bands.length);
  const unknownBand = facets.bands.filter((b) => !b.freqClass);

  const onlyCarrier = (key: string) =>
    set({ excludedCarriers: facets.carriers.map((c) => c.key).filter((k) => k !== key) });

  return (
    <div class="filters">
      <p class="summary">
        Showing <strong>{counts.shownTowers}</strong> of {counts.totalTowers} towers · {counts.shownCells} antennas
        {JSON.stringify(f) !== JSON.stringify(DEFAULT_FILTERS) && (
          <button type="button" class="link" onClick={() => onChange({ ...DEFAULT_FILTERS })}>
            Reset filters
          </button>
        )}
      </p>

      <h4>Technology</h4>
      <div class="chips">
        {ALL_GENERATIONS.map((g) => {
          const facet = facets.generations.find((x) => x.key === g);
          return (
            <Chip
              on={genOn(g)}
              onClick={() => toggleGen(g)}
              count={facet?.count ?? 0}
              swatch={colorBy === 'tech' ? generationColor(g, darkMap) : undefined}
            >
              {GENERATION_LABEL[g]}
            </Chip>
          );
        })}
      </div>

      <h4>Carrier</h4>
      {facets.carriers.length === 0 && <p class="muted small">No towers loaded.</p>}
      <ul class="carrier-list">
        {facets.carriers.map((c) => (
          <li>
            <label class="check">
              <input
                type="checkbox"
                checked={!f.excludedCarriers.includes(c.key)}
                onChange={() => set({ excludedCarriers: toggle(f.excludedCarriers, c.key) })}
              />
              {colorBy === 'carrier' && <i class="sw" style={{ background: carrierColor(c.key, slots, darkMap) }} />}
              <span class="grow">{c.label}</span>
              <span class="count">{c.count}</span>
            </label>
            {facets.carriers.length > 1 && (
              <button type="button" class="link small" onClick={() => onlyCarrier(c.key)} title={`Show only ${c.label}`}>
                only
              </button>
            )}
          </li>
        ))}
      </ul>

      <h4>Frequency band</h4>
      {bandsByClass.map((g) => (
        <div class="band-group">
          <div class="band-class">
            {colorBy === 'band' && <i class="sw" style={{ background: freqClassColor(g.id, darkMap) }} />}
            {g.label} <span class="muted">({g.range})</span>
            <button
              type="button"
              class="link small"
              onClick={() => {
                const keys = g.bands.map((b) => b.key);
                const allOff = keys.every((k) => f.excludedBands.includes(k));
                set({
                  excludedBands: allOff
                    ? f.excludedBands.filter((k) => !keys.includes(k))
                    : [...new Set([...f.excludedBands, ...keys])],
                });
              }}
            >
              toggle all
            </button>
          </div>
          <div class="chips">
            {g.bands.map((b) => (
              <Chip on={!f.excludedBands.includes(b.key)} onClick={() => set({ excludedBands: toggle(f.excludedBands, b.key) })} count={b.count}>
                {b.label}
              </Chip>
            ))}
          </div>
        </div>
      ))}
      {unknownBand.length > 0 && (
        <div class="chips">
          {unknownBand.map((b) => (
            <Chip
              on={!f.excludedBands.includes(b.key)}
              onClick={() => set({ excludedBands: toggle(f.excludedBands, b.key) })}
              count={b.count}
              title="Cells whose band the data source does not report (e.g. OpenCelliD)"
            >
              {b.label}
            </Chip>
          ))}
        </div>
      )}

      <h4>Channel bandwidth</h4>
      <div class="chips">
        {facets.bandwidths.map((b) => (
          <Chip
            on={!f.excludedBandwidths.includes(b.key)}
            onClick={() => set({ excludedBandwidths: toggle(f.excludedBandwidths, b.key) })}
            count={b.count}
          >
            {b.label}
          </Chip>
        ))}
      </div>

      <h4>Distance from you</h4>
      <div class="row gap">
        <input
          type="range"
          min={0}
          max={distanceMaxKm}
          step={distanceMaxKm > 20 ? 1 : 0.5}
          value={Math.min(f.maxDistanceKm, distanceMaxKm)}
          aria-label="Maximum distance"
          class="grow"
          onInput={(e) => set({ maxDistanceKm: Number((e.target as HTMLInputElement).value) })}
        />
        <span class="range-value">{f.maxDistanceKm > 0 ? `≤ ${f.maxDistanceKm} km` : 'Any'}</span>
      </div>
    </div>
  );
}
