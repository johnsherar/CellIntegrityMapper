import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { CarrierRef, Filters, Generation, LatLon, Observer, Settings, Structure, Target, Tower } from './types';
import { ALL_GENERATIONS, applyFilters, computeFacets, filtersActive } from './lib/filters';
import { carrierSlots } from './lib/colors';
import { distanceM, formatLatLon } from './lib/geo';
import { rankTowers } from './lib/ranking';
import { useTerrainRanking } from './hooks/useTerrainRanking';
import { loadDemo } from './providers/demo';
import { loadOpenCellId } from './providers/opencellid';
import { DailyDataError, dailyManifest, loadDaily, searchRadiiKm, WIDEN_STEPS_KM, type DailyManifest, type DailyStatus } from './providers/daily';
import { importCsv } from './providers/csv';
import { loadStructures } from './providers/osm';
import { prepareSources } from './map/heatmap';
import { COVERAGE_LIMIT, isDarkBasemap, MapView, type MapApi } from './map/MapView';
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
import { Compass } from './components/Compass';
import { BestBar } from './components/BestBar';
import { OfflineBadge, OfflinePanel } from './components/OfflinePanel';
import { useNationwide, useOfflineUpdates, useSurroundings } from './hooks/useOffline';
import { canLocate, currentPosition, onBackButton, onReconnect, type PositionFailure } from './lib/device';
import { isNativeApp } from './lib/platform';

function geoErrorText(err: PositionFailure): string {
  if (err.code === 1)
    return isNativeApp()
      ? "Location permission was denied. Allow it in your phone's settings for Cell Mapper, or search for an address."
      : 'Location permission was denied. Allow it in your browser, or search for an address.';
  if (err.code === 3) return 'Timed out finding your location. Try again outdoors or search for an address.';
  if (err.locationOff) return "Location is turned off on this phone. Turn it on in the phone's settings, or search for an address.";
  return 'Your location is unavailable. Search for an address or pick a point on the map.';
}

function towerLabel(t: Tower): string {
  const carriers = [...new Set(t.cells.map((c) => c.carrier))];
  return t.name ?? carriers.join(' · ');
}

/** Largest radius a daily search widens to, km. */
const WIDEST_KM = WIDEN_STEPS_KM[WIDEN_STEPS_KM.length - 1];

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
  /** A point to aim at that is not a tower (picked on the map, or a mapped mast). */
  const [aimPoint, setAimPoint] = useState<Target | null>(null);
  const [compassOpen, setCompassOpen] = useState(false);
  const [pickMode, setPickMode] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [csv, setCsv] = useState<{ name: string; towers: Tower[]; notes: string[] } | null>(null);
  const mapApi = useRef<MapApi | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const loadedAt = useRef<LatLon | null>(null);
  /** Whether the last search failed, for want of a connection perhaps. */
  const loadFailed = useRef(false);
  const [loadedCenter, setLoadedCenter] = useState<LatLon | null>(null);
  const [daily, setDaily] = useState<DailyStatus>({ state: 'checking' });
  /** Radius the last daily search covered, km (more than chosen when it widened). */
  const [dailySearchedKm, setDailySearchedKm] = useState<number | null>(null);
  /** On the demo by default, loading waits (briefly) to learn whether there are daily files to start on instead. */
  const [booted, setBooted] = useState(settings.source !== 'demo' || settings.sourcePicked);

  // ---- persistence ------------------------------------------------------------
  useEffect(() => saveSettings(settings), [settings]);
  useEffect(() => saveFilters(filters), [filters]);
  useEffect(() => saveObserver(observer), [observer]);
  useEffect(() => saveOverrides(overrides), [overrides]);

  const patchSettings = useCallback((patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch })), []);

  // Latest filters and position, read by a daily search deciding whether to widen.
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const observerRef = useRef(observer);
  observerRef.current = observer;

  /** Notes the daily files, and moves on to them from the demo unless the user picked that. */
  const foundDaily = useCallback((manifest: DailyManifest) => {
    setDaily({ state: 'ready', manifest });
    setSettings((s) => (s.source === 'demo' && !s.sourcePicked ? { ...s, source: 'daily' } : s));
  }, []);

  // Are the daily files there, on this device or on the site?
  useEffect(() => {
    const timer = setTimeout(() => setBooted(true), 4000);
    dailyManifest()
      .then(foundDaily, (e: DailyDataError) => setDaily({ state: e.kind === 'missing' ? 'missing' : 'error' }))
      .finally(() => {
        clearTimeout(timer);
        setBooted(true);
      });
    return () => clearTimeout(timer);
  }, []);

  // With no signal at the start they were not found: look again when it is back, and once they are on this device.
  const { cells: keptCells } = useNationwide();
  const keptVersion = keptCells?.version;
  useEffect(() => {
    if (daily.state === 'ready' || daily.state === 'checking') return;
    const look = () => void dailyManifest().then(foundDaily, () => {});
    if (keptVersion) look();
    return onReconnect(look);
  }, [daily.state, keptVersion]);

  // ---- loading ------------------------------------------------------------------
  // What to download from OpenCelliD; applied after a pause so a few quick taps cost one reload.
  const downloadOnly = useDebounced(JSON.stringify([settings.opencellidGenerations, settings.opencellidCarriers]), 800);
  const load = useCallback(
    /** Loads towers around `center`; a daily search can start wider than chosen (`fromKm`). */
    async (center: LatLon, fromKm?: number) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      loadedAt.current = center;
      loadFailed.current = false;
      setLoadedCenter(center);
      setError(null);
      const radiusM = settings.radiusKm * 1000;
      /** Radius the towers were searched in: masts are loaded for the same area. */
      let searchedM = radiusM;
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
        } else if (settings.source === 'daily') {
          // Widen beyond the chosen radius until some tower passes the filters.
          const startKm = Math.max(settings.dailyRadiusKm, fromKm ?? 0);
          const radiiKm = searchRadiiKm(startKm, settings.autoWiden, filtersRef.current.maxDistanceKm);
          // Only show "Loading" when it takes a moment (tiles in memory load at once).
          const slow = setTimeout(() => !ac.signal.aborted && setLoading('Loading daily files…'), 200);
          try {
            const r = await loadDaily(center, {
              radiiM: radiiKm.map((k) => k * 1000),
              accept: (ts) => applyFilters(ts, filtersRef.current, observerRef.current).length > 0,
              signal: ac.signal,
              onProgress: (p) =>
                !ac.signal.aborted &&
                setLoading(`Loading daily files… ${p.tiles} of ${p.of} map tiles${p.radiusM > radiiKm[0] * 1000 ? ` (widening to ${p.radiusM / 1000} km)` : ''}`),
            });
            if (ac.signal.aborted) return;
            setRawTowers(r.towers);
            setNotes(r.notes);
            setNearbyCarriers([]);
            setDailySearchedKm(r.radiusM / 1000);
            setDaily({ state: 'ready', manifest: r.manifest });
            searchedM = r.radiusM;
          } catch (e) {
            if (e instanceof DailyDataError && e.kind === 'missing') setDaily({ state: 'missing' });
            throw e;
          } finally {
            clearTimeout(slow);
          }
        } else {
          setRawTowers(csv?.towers ?? []);
          setNotes(csv ? csv.notes : ['Choose a CSV file to import towers.']);
        }
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
        loadFailed.current = true;
        setRawTowers([]);
        setNotes([]);
        setError((e as Error).message);
      } finally {
        if (abortRef.current === ac) setLoading(null);
      }
      if (settings.showStructures) {
        loadStructures(center, Math.max(searchedM, 2000), ac.signal)
          .then((s) => !ac.signal.aborted && setStructures(s))
          .catch((e) => {
            if ((e as Error).name !== 'AbortError') setNotes((n) => [...n, 'Could not load the masts mapped in OpenStreetMap.']);
          });
      } else setStructures([]);
    },
    [
      settings.source,
      settings.radiusKm,
      settings.dailyRadiusKm,
      settings.autoWiden,
      settings.opencellidKey,
      settings.opencellidBudget,
      downloadOnly,
      settings.showStructures,
      csv,
    ],
  );

  // Reload when the data settings change (at the last loaded centre).
  useEffect(() => {
    if (booted) load(loadedAt.current ?? observer);
  }, [load, booted]);

  // A search that failed is tried again when the connection is back.
  useEffect(() => onReconnect(() => loadFailed.current && loadedAt.current && void load(loadedAt.current)), [load]);

  const moveObserver = useCallback(
    (o: Observer, opts: { fly?: boolean; reload?: boolean } = {}) => {
      setObserver(o);
      if (opts.fly ?? true) mapApi.current?.flyTo(o, 15);
      if (opts.reload ?? true) load(o);
    },
    [load],
  );

  const locate = useCallback(() => {
    if (!canLocate()) {
      setError('This browser cannot share its location. Search for an address instead.');
      return;
    }
    setLocating(true);
    currentPosition({ highAccuracy: true, timeoutMs: 15000, maxAgeMs: 30000 }).then(
      (p) => {
        setLocating(false);
        moveObserver({ lat: p.lat, lon: p.lon, accuracyM: p.accuracyM, kind: 'gps', label: 'My location' });
      },
      (err: PositionFailure) => {
        setLocating(false);
        setError(geoErrorText(err));
      },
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

  // The compass aims at the selected tower (following it if its position is corrected), or else at a
  // point picked on the map; with neither it shows every nearby tower.
  const target = useMemo<Target | null>(
    () => (selected ? { towerId: selected.id, lat: selected.lat, lon: selected.lon, label: towerLabel(selected), heightM: selected.heightM } : aimPoint),
    [selected, aimPoint],
  );

  /** Radius of the current search, km. */
  const searchKm = settings.source === 'daily' ? (dailySearchedKm ?? settings.dailyRadiusKm) : settings.radiusKm;
  const searchHere = settings.source !== 'csv' && loadedCenter !== null && distanceM(mapCenter, loadedCenter) > searchKm * 1000 * 0.6;

  // Keeping what the app needs with no signal waits for the first search, terrain and all, so as
  // not to slow it down; but not for long.
  const [settled, setSettled] = useState(false);
  const quiet = booted && loadedCenter !== null && !loading && terrain.phase !== 'checking';
  useEffect(() => {
    if (settled) return;
    const timer = setTimeout(() => setSettled(true), quiet ? 1500 : 20_000);
    return () => clearTimeout(timer);
  }, [settled, quiet]);
  useOfflineUpdates(settings.offlineUpdates, settled, observer);
  useSurroundings(loadedCenter, searchKm, quiet && settings.offlineUpdates !== 'manual' && settings.source !== 'demo');

  // Newer towers have arrived on this device: show them, unless the user is busy with one of the old.
  const refreshedFor = useRef<string | null>(null);
  const newer = keptCells?.complete && daily.manifest && keptCells.version > daily.manifest.version ? keptCells.version : null;
  useEffect(() => {
    if (!newer || refreshedFor.current === newer || settings.source !== 'daily') return;
    if (loading || selectedId || compassOpen || !loadedAt.current) return;
    refreshedFor.current = newer;
    load(loadedAt.current);
  }, [newer, settings.source, loading, selectedId, compassOpen, load]);

  // A daily search widens when nothing passes the filters. When the filters change so that
  // nothing passes any more, carry on widening from the radius already searched.
  const widenKey = JSON.stringify([filters.generations, filters.excludedCarriers, filters.excludedBands, filters.excludedBandwidths, filters.maxDistanceKm]);
  useEffect(() => {
    if (settings.source !== 'daily' || !settings.autoWiden || loading || dailySearchedKm === null) return;
    if (visible.length > 0 || dailySearchedKm >= WIDEST_KM || !loadedAt.current) return;
    load(loadedAt.current, dailySearchedKm);
  }, [widenKey]);

  // ---- actions -------------------------------------------------------------------------
  const selectTower = useCallback((id: string | null) => {
    setSelectedId(id);
    if (id === null) setMovingId(null);
    else setAimPoint(null);
  }, []);

  /** Selects a tower (bringing it into view) and opens the compass on just that tower. */
  const aimAtTower = useCallback(
    (t: Tower) => {
      if (t.id !== selectedId) mapApi.current?.panTo(t);
      selectTower(t.id);
      setCompassOpen(true);
      setDrawerOpen(false);
    },
    [selectedId, selectTower],
  );

  /** Aims at a point that is not a tower. */
  const aimAtPoint = (p: Target) => {
    selectTower(null);
    setAimPoint(p);
    setCompassOpen(true);
  };

  /** Top-bar compass: just the selected tower (or aimed point) if there is one, otherwise every nearby tower. */
  const openCompass = () => {
    if (!target && !ranked.length) {
      setError('No towers to show yet. Load towers or loosen the filters, or right-click the map to aim at any point.');
      return;
    }
    setCompassOpen(true);
    setDrawerOpen(false);
  };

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

  // Android's back button closes the top-most panel too; with none open, the app goes to the background.
  const closeTopmost = useRef<() => boolean>(() => false);
  closeTopmost.current = () => {
    if (compassOpen) setCompassOpen(false);
    else if (pickMode) setPickMode(false);
    else if (selectedId) selectTower(null);
    else if (drawerOpen) setDrawerOpen(false);
    else return false;
    return true;
  };
  useEffect(() => onBackButton(() => closeTopmost.current()), []);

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
              daily={daily}
              onImport={importFile}
              onReload={() => load(mapApi.current?.getCenter() ?? observer)}
            />
          </Section>
          <Section title="Offline" defaultOpen={false} badge={<OfflineBadge />}>
            <OfflinePanel
              observer={observer}
              source={settings.source}
              policy={settings.offlineUpdates}
              onPolicy={(offlineUpdates) => patchSettings({ offlineUpdates })}
              onShow={(a) => moveObserver({ lat: a.center.lat, lon: a.center.lon, kind: 'search', label: a.label })}
              onUseDaily={() => patchSettings({ source: 'daily' })}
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
              distanceMaxKm={Math.max(20, Math.ceil(searchKm))}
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
              terrainMissing={terrain.missing}
              onSort={(towerSort) => patchSettings({ towerSort })}
              onSelect={selectFromList}
            />
          </Section>
          <footer class="credits">
            <p>
              Data: <a href="https://opencellid.org" target="_blank" rel="noopener noreferrer">OpenCelliD</a> (CC BY-SA 4.0) ·{' '}
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> ·{' '}
              <a href="https://registry.opendata.aws/terrain-tiles" target="_blank" rel="noopener noreferrer">
                Terrain Tiles
              </a>{' '}
              (3DEP, SRTM and GMTED2010 data courtesy of the U.S. Geological Survey;{' '}
              <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener noreferrer">
                other sources
              </a>
              ) · WMM2025 declination ·{' '}
              <a href="https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html" target="_blank" rel="noopener noreferrer">
                US Census Bureau
              </a>{' '}
              places and ZIP codes.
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
              target={target}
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
                else aimAtPoint({ ...p, label: `point ${formatLatLon(p, 4)}` });
              }}
              onTowerDragged={(id, p) => setOverrides((o) => ({ ...o, [id]: p }))}
              onStructureAim={(s) =>
                aimAtPoint({ lat: s.lat, lon: s.lon, label: s.name ?? `${s.kind}${s.operator ? ` (${s.operator})` : ''}`, heightM: s.heightM })
              }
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

            <Legend
              colorBy={settings.colorBy}
              coverage={settings.coverage}
              darkMap={darkMap}
              carriers={facets.carriers}
              slots={slots}
              coverageLimit={!settings.coverageSelectedOnly && visible.length > COVERAGE_LIMIT ? COVERAGE_LIMIT : 0}
            />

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

      {compassOpen && (
        <Compass
          observer={observer}
          target={target}
          tower={selected}
          settings={settings}
          ranked={ranked}
          bestId={best?.tower.id ?? null}
          colorBy={settings.colorBy}
          slots={slots}
          terrainPhase={terrain.phase}
          onChangeSettings={patchSettings}
          onSelectTower={(id) => {
            const t = towers.find((x) => x.id === id);
            if (t) aimAtTower(t);
          }}
          onShowAll={() => {
            selectTower(null);
            setAimPoint(null);
          }}
          onObserverUpdate={(o) => setObserver(o)}
          onClose={() => setCompassOpen(false)}
        />
      )}
    </div>
  );
}
