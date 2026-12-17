import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { CarrierRef, Filters, Generation, LatLon, Observer, Settings, Structure, Target, Tower } from './types';
import { ALL_GENERATIONS, applyFilters, computeFacets, filtersActive } from './lib/filters';
import { carrierSlots } from './lib/colors';
import { distanceM, formatLatLon } from './lib/geo';
import { rankTowers } from './lib/ranking';
import { useTerrainRanking } from './hooks/useTerrainRanking';
import { loadDemo } from './providers/demo';
import { loadOpenCellId } from './providers/opencellid';
import { importCsv } from './providers/csv';
import { loadStructures } from './providers/osm';
import { prepareSources } from './map/heatmap';
import { isDarkBasemap, MapView, type MapApi } from './map/MapView';
import {
  DEFAULT_OBSERVER,
  loadFilters,
  loadObserver,
  loadOverrides,
  loadSettings,
  readHash,
  saveFilters,
  saveObserver,
  saveOverrides,
  saveSettings,
  writeHash,
} from './state/persist';
import { Icon, Section } from './components/ui';
import { LocationPanel } from './components/LocationPanel';
import { SourcePanel } from './components/SourcePanel';
import { FilterPanel } from './components/FilterPanel';
import { DisplayPanel } from './components/DisplayPanel';
import { TowerList } from './components/TowerList';
import { TowerPanel } from './components/TowerPanel';
import { Legend } from './components/Legend';
import { Compass, type CompassView } from './components/Compass';
import { BestBar } from './components/BestBar';

function geoErrorText(err: GeolocationPositionError): string {
  if (err.code === err.PERMISSION_DENIED) return 'Location permission was denied. Allow it in your browser, or search for an address.';
  if (err.code === err.TIMEOUT) return 'Timed out finding your location. Try again outdoors or search for an address.';
  return 'Your location is unavailable. Search for an address or pick a point on the map.';
}

function towerLabel(t: Tower): string {
  const carriers = [...new Set(t.cells.map((c) => c.carrier))];
  return t.name ?? carriers.join(' · ');
}

/** `value`, updated only once it has stopped changing for `ms`. */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export function App() {
  const hash = useMemo(readHash, []);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [filters, setFilters] = useState<Filters>(loadFilters);
  const [observer, setObserver] = useState<Observer>(
    () => (hash ? { lat: hash.lat, lon: hash.lon, kind: 'manual', label: 'Shared location' } : null) ?? loadObserver() ?? DEFAULT_OBSERVER,
  );
  const initialView = useMemo(() => hash ?? { lat: observer.lat, lon: observer.lon, zoom: 14 }, []);
  const [rawTowers, setRawTowers] = useState<Tower[]>([]);
  const [overrides, setOverrides] = useState<Record<string, LatLon>>(loadOverrides);
  const [structures, setStructures] = useState<Structure[]>([]);
  const [loading, setLoading] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [nearbyCarriers, setNearbyCarriers] = useState<CarrierRef[]>([]);
  const [mapCenter, setMapCenter] = useState<LatLon>(initialView);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [compassOpen, setCompassOpen] = useState(false);
  const [compassView, setCompassView] = useState<CompassView>('aim');
  const [pickMode, setPickMode] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [csv, setCsv] = useState<{ name: string; towers: Tower[]; notes: string[] } | null>(null);
  const mapApi = useRef<MapApi | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const loadedAt = useRef<LatLon | null>(null);
  const [loadedCenter, setLoadedCenter] = useState<LatLon | null>(null);

  // ---- persistence ------------------------------------------------------------
  useEffect(() => saveSettings(settings), [settings]);
  useEffect(() => saveFilters(filters), [filters]);
  useEffect(() => saveObserver(observer), [observer]);
  useEffect(() => saveOverrides(overrides), [overrides]);

  const patchSettings = useCallback((patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch })), []);

  // ---- loading ------------------------------------------------------------------
  // What to download from OpenCelliD; applied after a pause so a few quick taps cost one reload.
  const downloadOnly = useDebounced(JSON.stringify([settings.opencellidGenerations, settings.opencellidCarriers]), 800);
  const load = useCallback(
    async (center: LatLon) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      loadedAt.current = center;
      setLoadedCenter(center);
      setError(null);
      const radiusM = settings.radiusKm * 1000;
      try {
        if (settings.source === 'demo') {
          const r = loadDemo(center, radiusM);
          setRawTowers(r.towers);
          setNotes(r.notes);
        } else if (settings.source === 'opencellid') {
          setLoading('Loading cells from OpenCelliD…');
          const [generations, carriers] = JSON.parse(downloadOnly) as [Generation[], CarrierRef[] | null];
          const r = await loadOpenCellId(center, radiusM, settings.opencellidKey, settings.opencellidBudget, {
            filter: { generations: generations.length < ALL_GENERATIONS.length ? generations : null, carriers },
            onProgress: (pr) =>
              !ac.signal.aborted && setLoading(`Loading OpenCelliD… ${pr.cells} cells (${pr.requests} requests, ${pr.cached} from cache)`),
            signal: ac.signal,
          });
          if (ac.signal.aborted) return;
          setRawTowers(r.towers);
          setNotes(r.notes);
          setNearbyCarriers(r.nearbyCarriers ?? []);
        } else {
          setRawTowers(csv?.towers ?? []);
          setNotes(csv ? csv.notes : ['Choose a CSV file to import towers.']);
        }
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
        setRawTowers([]);
        setNotes([]);
        setError((e as Error).message);
      } finally {
        if (abortRef.current === ac) setLoading(null);
      }
      if (settings.showStructures) {
        loadStructures(center, Math.max(radiusM, 2000), ac.signal)
          .then((s) => !ac.signal.aborted && setStructures(s))
          .catch((e) => {
            if ((e as Error).name !== 'AbortError') setNotes((n) => [...n, 'Could not load masts from OpenStreetMap (Overpass API busy).']);
          });
      } else setStructures([]);
    },
    [settings.source, settings.radiusKm, settings.opencellidKey, settings.opencellidBudget, downloadOnly, settings.showStructures, csv],
  );

  // Reload when the data settings change (at the last loaded centre).
  useEffect(() => {
    load(loadedAt.current ?? observer);
  }, [load]);

  const moveObserver = useCallback(
    (o: Observer, opts: { fly?: boolean; reload?: boolean } = {}) => {
      setObserver(o);
      if (opts.fly ?? true) mapApi.current?.flyTo(o, 15);
      if (opts.reload ?? true) load(o);
    },
    [load],
  );

  const locate = useCallback(() => {
    if (!navigator.geolocation) {
      setError('This browser cannot share its location. Search for an address instead.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        moveObserver({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracyM: pos.coords.accuracy,
          kind: 'gps',
          label: 'My location',
        });
      },
      (err) => {
        setLocating(false);
        setError(geoErrorText(err));
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  }, [moveObserver]);

  const importFile = useCallback(
    async (file: File, radiusKm: number) => {
      setError(null);
      setLoading(`Reading ${file.name}…`);
      try {
        const center = radiusKm > 0 ? (mapApi.current?.getCenter() ?? mapCenter) : null;
        const r = await importCsv(file, center, radiusKm || 20000, (rows, kept) =>
          setLoading(`Reading ${file.name}: ${rows.toLocaleString()} rows, ${kept.toLocaleString()} kept…`),
        );
        setCsv({ name: file.name, towers: r.towers, notes: r.notes });
        setRawTowers(r.towers);
        setNotes(r.notes);
        if (r.towers.length) mapApi.current?.fitPoints(r.towers);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(null);
      }
    },
    [mapCenter],
  );

  // ---- derived data ------------------------------------------------------------------
  const towers = useMemo(
    () => rawTowers.map((t) => (overrides[t.id] ? { ...t, ...overrides[t.id], positionOverridden: true } : t)),
    [rawTowers, overrides],
  );
  const facets = useMemo(() => computeFacets(towers), [towers]);
  const slots = useMemo(() => carrierSlots(facets.carriers.map((c) => c.key)), [facets]);
  const visible = useMemo(() => applyFilters(towers, filters, observer), [towers, filters, observer]);
  const baseline = useMemo(
    () => rankTowers(visible, observer, settings.environment, settings.rxGainDbi),
    [visible, observer, settings.environment, settings.rxGainDbi],
  );
  // Terrain-aware estimates: elevation profiles to the most promising towers.
  const terrain = useTerrainRanking(baseline, observer, settings.environment, settings.rxGainDbi, settings.rxHeightM);
  const ranked = terrain.ranked;
  const best = terrain.best;
  const heatSources = useMemo(
    () => (settings.coverage === 'heatmap' ? prepareSources(visible, settings.environment, settings.rxGainDbi) : []),
    [settings.coverage, visible, settings.environment, settings.rxGainDbi],
  );
  const selected = useMemo(() => towers.find((t) => t.id === selectedId) ?? null, [towers, selectedId]);
  const visibleCellIds = useMemo(() => new Set(visible.flatMap((t) => t.cells.map((c) => c.id))), [visible]);
  const darkMap = isDarkBasemap(settings.basemap);
  const shownCells = visibleCellIds.size;

  // A target that is a tower follows that tower if its position is corrected.
  const liveTarget = useMemo(() => {
    if (!target?.towerId) return target;
    const t = towers.find((x) => x.id === target.towerId);
    return t ? { ...target, lat: t.lat, lon: t.lon } : target;
  }, [target, towers]);
  const targetTower = useMemo(() => (liveTarget?.towerId ? (towers.find((t) => t.id === liveTarget.towerId) ?? null) : null), [liveTarget, towers]);

  const searchHere =
    settings.source !== 'csv' && loadedCenter !== null && distanceM(mapCenter, loadedCenter) > settings.radiusKm * 1000 * 0.6;

  // ---- actions -------------------------------------------------------------------------
  const aimAtTower = useCallback(
    (t: Tower, view: CompassView = 'aim') => {
      const b = ranked.find((r) => r.tower.id === t.id)?.best;
      setTarget({
        towerId: t.id,
        lat: t.lat,
        lon: t.lon,
        label: towerLabel(t),
        heightM: b?.cell.heightM ?? t.heightM,
        freqMHz: b?.cell.freqMHz,
      });
      setCompassView(view);
      setCompassOpen(true);
      setDrawerOpen(false);
    },
    [ranked],
  );

  /** Top-bar compass: the all-towers signal compass. */
  const openCompass = () => {
    if (liveTarget) {
      setCompassView('all');
      setCompassOpen(true);
    } else if (selected) aimAtTower(selected, 'all');
    else if (best) aimAtTower(best.tower, 'all');
    else setError('No towers to aim at yet. Load towers first, or right-click the map to aim at any point.');
  };

  const selectTower = useCallback((id: string | null) => {
    setSelectedId(id);
    if (id === null) setMovingId(null);
  }, []);

  const selectFromList = (id: string) => {
    selectTower(id);
    const t = towers.find((x) => x.id === id);
    if (t) mapApi.current?.panTo(t);
    setDrawerOpen(false);
  };

  // Escape closes the top-most panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || compassOpen) return;
      if (pickMode) setPickMode(false);
      else if (selectedId) selectTower(null);
      else setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [compassOpen, pickMode, selectedId]);

  const activeFilters = filtersActive(filters);

  return (
    <div class={`app ${drawerOpen ? 'drawer-open' : ''}`}>
      <header class="topbar">
        <button type="button" class="btn icon-btn ghost menu-btn" onClick={() => setDrawerOpen(!drawerOpen)} aria-label="Toggle sidebar" aria-expanded={drawerOpen}>
          <Icon name="menu" />
        </button>
        <div class="brand">
          <Icon name="tower" size={22} />
          <span>Cell Integrity Mapper</span>
        </div>
        <div class="topbar-actions">
          <button type="button" class="btn ghost" onClick={locate} disabled={locating} title="Use my location">
            {locating ? <span class="spinner" /> : <Icon name="locate" size={18} />}
            <span class="hide-s">My location</span>
          </button>
          <button type="button" class="btn primary" onClick={openCompass}>
            <Icon name="compass" size={18} />
            <span>Compass</span>
          </button>
        </div>
      </header>

      <div class="body">
        <nav class="sidebar" aria-label="Controls">
          <Section title="Location">
            <LocationPanel
              observer={observer}
              locating={locating}
              pickMode={pickMode}
              onLocate={locate}
              onSetObserver={(o) => moveObserver(o)}
              onTogglePick={() => setPickMode(!pickMode)}
            />
          </Section>
          <Section title="Data source" badge={loading ? <span class="spinner" /> : undefined}>
            <SourcePanel
              settings={settings}
              onChange={patchSettings}
              loading={loading}
              error={error}
              notes={notes}
              nearbyCarriers={nearbyCarriers}
              csvName={csv?.name ?? null}
              onImport={importFile}
              onReload={() => load(mapApi.current?.getCenter() ?? observer)}
            />
          </Section>
          <Section title="Filters" badge={activeFilters ? <span class="badge">{activeFilters}</span> : undefined}>
            <FilterPanel
              filters={filters}
              facets={facets}
              slots={slots}
              colorBy={settings.colorBy}
              darkMap={darkMap}
              onChange={setFilters}
              shownTowers={visible.length}
              totalTowers={towers.length}
              shownCells={shownCells}
            />
          </Section>
          <Section title="Map display" defaultOpen={false}>
            <DisplayPanel settings={settings} onChange={patchSettings} />
          </Section>
          <Section title={`Towers (${visible.length})`}>
            <TowerList
              ranked={ranked}
              sort={settings.towerSort}
              selectedId={selectedId}
              bestId={best?.tower.id ?? null}
              terrainPhase={terrain.phase}
              terrainChecked={terrain.checked}
              onSort={(towerSort) => patchSettings({ towerSort })}
              onSelect={selectFromList}
            />
          </Section>
          <footer class="credits">
            <p>
              Data: <a href="https://opencellid.org" target="_blank" rel="noopener noreferrer">OpenCelliD</a> (CC BY-SA 4.0) ·{' '}
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> ·{' '}
              <a href="https://open-meteo.com" target="_blank" rel="noopener noreferrer">Open-Meteo</a> elevation · WMM2025 declination.
            </p>
            <p>Coverage and signal figures are modeled estimates, not measurements.</p>
          </footer>
        </nav>
        <div class="scrim" onClick={() => setDrawerOpen(false)} />

        <div class="map-col">
          <main class="map-wrap">
            <MapView
              towers={visible}
              structures={structures}
              observer={observer}
              target={liveTarget}
              selectedId={selectedId}
              bestId={best?.tower.id ?? null}
              movingId={movingId}
              settings={settings}
              slots={slots}
              heatSources={heatSources}
              pickMode={pickMode}
              initialView={initialView}
              onSelect={selectTower}
              onMoved={(c, z) => {
                setMapCenter(c);
                writeHash(c.lat, c.lon, z);
              }}
              onPick={(p) => {
                setPickMode(false);
                moveObserver({ ...p, kind: 'manual', label: `Picked point ${formatLatLon(p, 4)}` }, { fly: false });
              }}
              onContext={(p, action) => {
                if (action === 'observer') moveObserver({ ...p, kind: 'manual', label: `Picked point ${formatLatLon(p, 4)}` }, { fly: false });
                else {
                  setTarget({ ...p, label: `point ${formatLatLon(p, 4)}` });
                  setCompassView('aim');
                  setCompassOpen(true);
                }
              }}
              onTowerDragged={(id, p) => setOverrides((o) => ({ ...o, [id]: p }))}
              onStructureAim={(s) => {
                setTarget({ lat: s.lat, lon: s.lon, label: s.name ?? `${s.kind}${s.operator ? ` (${s.operator})` : ''}`, heightM: s.heightM });
                setCompassView('aim');
                setCompassOpen(true);
              }}
              apiRef={(api) => (mapApi.current = api)}
            />

            {searchHere && (
              <button type="button" class="btn search-here" onClick={() => load(mapCenter)}>
                <Icon name="refresh" size={16} /> Search this area
              </button>
            )}
            {settings.source === 'demo' && <div class="demo-badge" title="Simulated data">DEMO DATA · simulated towers</div>}
            {loading && (
              <div class="map-loading" role="status">
                <span class="spinner" /> {loading}
              </div>
            )}
            {error && !drawerOpen && (
              <div class="map-error" role="alert">
                <span>{error}</span>
                <button type="button" class="btn icon-btn ghost" aria-label="Dismiss" onClick={() => setError(null)}>
                  <Icon name="close" size={16} />
                </button>
              </div>
            )}
            {pickMode && <div class="pick-hint">Click the map to set your location · Esc to cancel</div>}

            <Legend colorBy={settings.colorBy} coverage={settings.coverage} darkMap={darkMap} carriers={facets.carriers} slots={slots} />

            {selected && (
              <TowerPanel
                tower={selected}
                visibleCellIds={visibleCellIds}
                observer={observer}
                environment={settings.environment}
                rxGainDbi={settings.rxGainDbi}
                rxHeightM={settings.rxHeightM}
                profile={terrain.profiles.get(selected.id)}
                terrain={ranked.find((r) => r.tower.id === selected.id)?.terrain}
                isBest={best?.tower.id === selected.id}
                colorBy={settings.colorBy}
                slots={slots}
                darkMap={darkMap}
                structures={structures}
                moving={movingId === selected.id}
                onClose={() => selectTower(null)}
                onAim={() => aimAtTower(selected)}
                onZoom={() => mapApi.current?.flyTo(selected, 17)}
                onToggleMove={() => setMovingId(movingId === selected.id ? null : selected.id)}
                onResetPosition={() =>
                  setOverrides((o) => {
                    const { [selected.id]: _removed, ...rest } = o;
                    return rest;
                  })
                }
                onSnap={(s) => setOverrides((o) => ({ ...o, [selected.id]: { lat: s.lat, lon: s.lon } }))}
              />
            )}
          </main>
          {best && !loading && (
            <BestBar
              best={best}
              phase={terrain.phase}
              onShow={() => {
                selectTower(best.tower.id);
                mapApi.current?.panTo(best.tower);
              }}
              onAim={() => aimAtTower(best.tower)}
            />
          )}
        </div>
      </div>

      {compassOpen && liveTarget && (
        <Compass
          observer={observer}
          target={liveTarget}
          tower={targetTower}
          settings={settings}
          ranked={ranked}
          bestId={best?.tower.id ?? null}
          initialView={compassView}
          colorBy={settings.colorBy}
          slots={slots}
          terrainPhase={terrain.phase}
          onChangeSettings={patchSettings}
          onRetarget={(id) => {
            const t = towers.find((x) => x.id === id);
            if (t) aimAtTower(t);
          }}
          onObserverUpdate={(o) => setObserver(o)}
          onClose={() => setCompassOpen(false)}
        />
      )}
    </div>
  );
}
