import { useState } from 'preact/hooks';
import type { CarrierRef, Generation, Settings, SourceId } from '../types';
import { clearOpenCellIdCache } from '../providers/opencellid';
import { ALL_GENERATIONS } from '../lib/filters';
import { GENERATION_LABEL } from '../lib/bands';
import { Chip, Field, Icon, NumberInput, Segmented } from './ui';

interface Props {
  settings: Settings;
  onChange(patch: Partial<Settings>): void;
  loading: string | null;
  error: string | null;
  notes: string[];
  /** Carriers seen around the last OpenCelliD search, most cells first. */
  nearbyCarriers: CarrierRef[];
  csvName: string | null;
  onImport(file: File, radiusKm: number): void;
  onReload(): void;
}

/** Network chips shown before "More networks". */
const NETWORK_CHIPS = 8;

const SOURCES: { value: SourceId; label: string; title: string }[] = [
  { value: 'demo', label: 'Demo', title: 'Simulated towers — works offline, no key needed' },
  { value: 'opencellid', label: 'OpenCelliD', title: 'Real crowd-sourced cell data (free API key)' },
  { value: 'csv', label: 'Import CSV', title: 'Load your own or downloaded tower data' },
];

export function SourcePanel(props: Props) {
  const { settings: s, onChange } = props;
  const [showKey, setShowKey] = useState(false);
  const [csvRadius, setCsvRadius] = useState(25);
  const [cleared, setCleared] = useState<number | null>(null);
  const [allNetworks, setAllNetworks] = useState(false);

  const gens = s.opencellidGenerations;
  const chosen = s.opencellidCarriers;
  const toggleGen = (g: Generation) => {
    const on = gens.includes(g);
    if (on && gens.length === 1) return; // keep at least one
    const next = on ? gens.filter((x) => x !== g) : [...gens, g];
    onChange({ opencellidGenerations: ALL_GENERATIONS.filter((x) => next.includes(x)) });
  };
  // From "All networks", a tap keeps only that network; later taps add or remove one, and
  // removing the last goes back to all.
  const toggleCarrier = (c: CarrierRef) => {
    if (!chosen) return onChange({ opencellidCarriers: [c] });
    const next = chosen.some((x) => x.key === c.key) ? chosen.filter((x) => x.key !== c.key) : [...chosen, c];
    onChange({ opencellidCarriers: next.length ? next : null });
  };
  // Chosen networks first (so they stay put between searches), then the others seen nearby.
  const isChosen = (c: CarrierRef) => !!chosen?.some((x) => x.key === c.key);
  const networks = [...(chosen ?? []), ...props.nearbyCarriers.filter((c) => !isChosen(c))];
  const shownNetworks = allNetworks ? networks : networks.filter((c, i) => i < NETWORK_CHIPS || isChosen(c));

  return (
    <div class="source">
      <Segmented label="Data source" value={s.source} options={SOURCES} onChange={(v) => onChange({ source: v })} />

      {s.source !== 'csv' && (
        <Field label="Search radius">
          <select value={s.radiusKm} onChange={(e) => onChange({ radiusKm: Number((e.target as HTMLSelectElement).value) })}>
            {[1, 2, 3, 5, 8, 12].map((r) => (
              <option value={r}>{r} km</option>
            ))}
          </select>
        </Field>
      )}

      {s.source === 'demo' && (
        <p class="note">
          Simulated towers with fictional carriers, so you can try every feature. Switch to OpenCelliD for real towers.
        </p>
      )}

      {s.source === 'opencellid' && (
        <>
          <Field
            label="OpenCelliD API key"
            hint={
              <>
                Free at{' '}
                <a href="https://opencellid.org/register.php" target="_blank" rel="noopener noreferrer">
                  opencellid.org
                </a>
                . Stored only in this browser.
              </>
            }
          >
            <span class="row gap-s">
              <input
                type={showKey ? 'text' : 'password'}
                value={s.opencellidKey}
                autoComplete="off"
                spellcheck={false}
                placeholder="pk.xxxxxxxx…"
                onChange={(e) => onChange({ opencellidKey: (e.target as HTMLInputElement).value.trim() })}
              />
              <button type="button" class="btn small" onClick={() => setShowKey(!showKey)}>
                {showKey ? 'Hide' : 'Show'}
              </button>
            </span>
          </Field>
          <div class="download-only">
            <p class="field-label">Download only</p>
            <p class="hint">
              OpenCelliD sends at most 50 cells per request, so skipping what you don't need leaves room for what you do.
            </p>
            <div class="field" role="group" aria-labelledby="dl-techs">
              <span class="sub-label" id="dl-techs">
                Technologies
              </span>
              <div class="chips">
                {ALL_GENERATIONS.map((g) => (
                  <Chip on={gens.includes(g)} onClick={() => toggleGen(g)}>
                    {GENERATION_LABEL[g]}
                  </Chip>
                ))}
              </div>
            </div>
            <div class="field" role="group" aria-labelledby="dl-networks">
              <span class="sub-label" id="dl-networks">
                Networks
              </span>
              <div class="chips">
                <Chip on={chosen === null} onClick={() => onChange({ opencellidCarriers: null })}>
                  All networks
                </Chip>
                {shownNetworks.map((c) => (
                  <Chip on={isChosen(c)} neutral={chosen === null} onClick={() => toggleCarrier(c)}>
                    {c.label}
                  </Chip>
                ))}
                {shownNetworks.length < networks.length && (
                  <button type="button" class="btn small ghost" onClick={() => setAllNetworks(true)}>
                    More networks ({networks.length - shownNetworks.length})
                  </button>
                )}
              </div>
              <span class="hint">
                {chosen
                  ? 'Tap more networks to add them, or All networks to download everything again.'
                  : networks.length
                    ? 'Tap a network to download only that one, then tap others to add them.'
                    : 'Networks found around the map appear here after a search.'}
                {chosen && gens.includes('3G') && ' CDMA 3G cells are skipped, as they cannot be matched to a network.'}
              </span>
            </div>
          </div>
          <Field label="Max requests per search" hint="The free tier allows 1,000 requests a day; results are cached for 7 days.">
            <NumberInput value={s.opencellidBudget} min={1} max={500} onChange={(v) => onChange({ opencellidBudget: Math.round(v) })} />
          </Field>
          <button
            type="button"
            class="btn small ghost"
            onClick={() => setCleared(clearOpenCellIdCache())}
          >
            Clear cached results{cleared !== null ? ` (${cleared} removed)` : ''}
          </button>
        </>
      )}

      {s.source === 'csv' && (
        <>
          <p class="note">
            Accepts OpenCelliD downloads (<code>.csv</code> or <code>.csv.gz</code>) or any table with latitude/longitude
            plus optional carrier, technology, band, ARFCN, bandwidth, azimuth, beamwidth, height and site id.
          </p>
          <Field label="Import rows within">
            <select value={csvRadius} onChange={(e) => setCsvRadius(Number((e.target as HTMLSelectElement).value))}>
              {[5, 10, 25, 50, 100].map((r) => (
                <option value={r}>{r} km of the map centre</option>
              ))}
              <option value={0}>Everything</option>
            </select>
          </Field>
          <label class="btn file-btn">
            <Icon name="upload" size={18} />
            <span>{props.csvName ? 'Import another file' : 'Choose CSV file'}</span>
            <input
              type="file"
              accept=".csv,.txt,.gz,text/csv"
              onChange={(e) => {
                const f = (e.target as HTMLInputElement).files?.[0];
                if (f) props.onImport(f, csvRadius);
                (e.target as HTMLInputElement).value = '';
              }}
            />
          </label>
          {props.csvName && <p class="muted small">Loaded: {props.csvName}</p>}
        </>
      )}

      <label class="check">
        <input
          type="checkbox"
          checked={s.showStructures}
          onChange={(e) => onChange({ showStructures: (e.target as HTMLInputElement).checked })}
        />
        <span>
          Show masts mapped in OpenStreetMap
          <span class="hint block">Helps confirm where an estimated tower really stands.</span>
        </span>
      </label>

      <div class="status" aria-live="polite">
        {props.loading && (
          <p class="loading">
            <span class="spinner" /> {props.loading}
          </p>
        )}
        {props.error && <p class="error">{props.error}</p>}
        {!props.loading && props.notes.map((n) => <p class="note small">{n}</p>)}
        {s.source !== 'csv' && (
          <button type="button" class="btn small ghost" onClick={props.onReload}>
            <Icon name="refresh" size={16} /> Reload here
          </button>
        )}
      </div>
    </div>
  );
}
