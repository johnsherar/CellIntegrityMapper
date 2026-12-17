import type { Basemap, ColorBy, CoverageMode, Environment, Settings } from '../types';
import { Field, NumberInput, Segmented } from './ui';

interface Props {
  settings: Settings;
  onChange(patch: Partial<Settings>): void;
}

export function DisplayPanel({ settings: s, onChange }: Props) {
  return (
    <div class="display">
      <Field label="Coverage">
        <Segmented<CoverageMode>
          label="Coverage display"
          value={s.coverage}
          onChange={(coverage) => onChange({ coverage })}
          options={[
            { value: 'sectors', label: 'Antenna sectors', title: 'Wedges showing each antenna’s direction, beamwidth and range' },
            { value: 'heatmap', label: 'Modeled signal', title: 'Estimated best-server signal strength' },
            { value: 'off', label: 'Off' },
          ]}
        />
      </Field>
      {s.coverage === 'sectors' && (
        <label class="check">
          <input
            type="checkbox"
            checked={s.coverageSelectedOnly}
            onChange={(e) => onChange({ coverageSelectedOnly: (e.target as HTMLInputElement).checked })}
          />
          <span>Only show the selected tower’s sectors</span>
        </label>
      )}
      <Field label="Colour by">
        <Segmented<ColorBy>
          label="Colour by"
          value={s.colorBy}
          onChange={(colorBy) => onChange({ colorBy })}
          options={[
            { value: 'tech', label: 'Technology' },
            { value: 'carrier', label: 'Carrier' },
            { value: 'band', label: 'Frequency' },
          ]}
        />
      </Field>
      <Field label="Base map">
        <select value={s.basemap} onChange={(e) => onChange({ basemap: (e.target as HTMLSelectElement).value as Basemap })}>
          <option value="streets">Streets (OpenStreetMap)</option>
          <option value="topo">Terrain (OpenTopoMap)</option>
          <option value="satellite">Satellite (Esri)</option>
          <option value="dark">Dark (CARTO)</option>
        </select>
      </Field>
      <h4>Signal model</h4>
      <p class="hint">Used for modeled coverage, signal estimates and tower ranking. A rough guide that ignores buildings and terrain.</p>
      <Field label="Surroundings">
        <select value={s.environment} onChange={(e) => onChange({ environment: (e.target as HTMLSelectElement).value as Environment })}>
          <option value="urban">Urban (dense buildings)</option>
          <option value="suburban">Suburban</option>
          <option value="rural">Rural / open</option>
        </select>
      </Field>
      <div class="row gap">
        <Field label="Your antenna gain">
          <NumberInput value={s.rxGainDbi} min={-5} max={30} step={0.5} suffix="dBi" onChange={(v) => onChange({ rxGainDbi: v })} />
        </Field>
        <Field label="Antenna height">
          <NumberInput value={s.rxHeightM} min={0} max={200} step={0.5} suffix="m" onChange={(v) => onChange({ rxHeightM: v })} />
        </Field>
      </div>
      <p class="hint">Phone ≈ 0 dBi · panel 8–12 dBi · Yagi or LPDA 10–18 dBi · dish 20+ dBi.</p>
    </div>
  );
}
