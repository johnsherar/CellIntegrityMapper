import { useEffect, useRef } from 'preact/hooks';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Basemap, LatLon, Observer, Settings, Structure, Target, Tower } from '../types';
import { bearingDeg, distanceM, formatBearing, formatDistance, sectorPolygon } from '../lib/geo';
import { cellColor } from '../lib/colors';
import { createHeatLayer, type HeatSource } from './heatmap';
import { observerIcon, structureIcon, targetIcon, towerColors, towerIcon } from './icons';

export interface MapApi {
  flyTo(p: LatLon, zoom?: number): void;
  panTo(p: LatLon): void;
  getCenter(): LatLon;
  getZoom(): number;
  fitPoints(points: LatLon[]): void;
}

interface Props {
  towers: Tower[];
  structures: Structure[];
  observer: Observer;
  target: Target | null;
  selectedId: string | null;
  /** The tower with the strongest modeled signal at the observer. */
  bestId: string | null;
  movingId: string | null;
  settings: Settings;
  slots: Map<string, number>;
  heatSources: HeatSource[];
  pickMode: boolean;
  initialView: { lat: number; lon: number; zoom: number };
  onSelect(id: string | null): void;
  onMoved(center: LatLon, zoom: number): void;
  onPick(p: LatLon): void;
  onContext(p: LatLon, action: 'observer' | 'target'): void;
  onTowerDragged(id: string, p: LatLon): void;
  onStructureAim(s: Structure): void;
  apiRef(api: MapApi): void;
}

const BASEMAPS: Record<Basemap, { url: string; attribution: string; maxZoom: number; subdomains?: string }> = {
  streets: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
  },
  topo: {
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution:
      'Map data &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SRTM | Style &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
    maxZoom: 17,
    subdomains: 'abc',
  },
  satellite: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    maxZoom: 19,
  },
  dark: {
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
    maxZoom: 20,
    subdomains: 'abcd',
  },
};

const OCID_ATTRIBUTION =
  'Cell data &copy; <a href="https://opencellid.org">OpenCelliD</a> (<a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>)';

export const isDarkBasemap = (b: Basemap) => b === 'satellite' || b === 'dark';

/** Above this many towers, markers switch to lightweight canvas dots. */
const DOT_THRESHOLD = 700;
/** Above this many towers, coverage is drawn only for the ones nearest the observer (it gets slow and unreadable). */
export const COVERAGE_LIMIT = 1500;

export function MapView(props: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layers = useRef<{
    base?: L.TileLayer;
    coverage: L.LayerGroup;
    towers: L.LayerGroup;
    structures: L.LayerGroup;
    observer: L.LayerGroup;
    target: L.LayerGroup;
    heat?: L.GridLayer;
    renderer: L.Canvas;
    dotRenderer: L.Canvas;
  } | null>(null);
  // Latest props for Leaflet callbacks, which are bound once.
  const live = useRef(props);
  live.current = props;
  const heatState = useRef({ sources: props.heatSources, darkMap: isDarkBasemap(props.settings.basemap) });

  // ---- create the map once -------------------------------------------------
  useEffect(() => {
    if (!el.current) return;
    const { initialView } = props;
    const m = L.map(el.current, {
      zoomControl: false,
      preferCanvas: false,
      worldCopyJump: true,
    }).setView([initialView.lat, initialView.lon], initialView.zoom);
    L.control.zoom({ position: 'bottomright' }).addTo(m);
    L.control.scale({ position: 'bottomleft', imperial: true }).addTo(m);
    m.createPane('coverage').style.zIndex = '350';
    const renderer = L.canvas({ padding: 0.3, pane: 'coverage' });
    layers.current = {
      coverage: L.layerGroup().addTo(m),
      towers: L.layerGroup().addTo(m),
      structures: L.layerGroup().addTo(m),
      observer: L.layerGroup().addTo(m),
      target: L.layerGroup().addTo(m),
      renderer,
      dotRenderer: L.canvas({ padding: 0.3, pane: 'markerPane' }),
    };
    m.on('moveend', () => {
      const c = m.getCenter();
      live.current.onMoved({ lat: c.lat, lon: c.lng }, m.getZoom());
    });
    m.on('click', (e: L.LeafletMouseEvent) => {
      const p = { lat: e.latlng.lat, lon: e.latlng.lng };
      if (live.current.pickMode) live.current.onPick(p);
      else live.current.onSelect(null);
    });
    m.on('contextmenu', (e: L.LeafletMouseEvent) => {
      const p = { lat: e.latlng.lat, lon: e.latlng.lng };
      const box = document.createElement('div');
      box.className = 'ctx-menu';
      const mk = (label: string, action: 'observer' | 'target') => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.onclick = () => {
          m.closePopup();
          live.current.onContext(p, action);
        };
        box.appendChild(b);
      };
      mk('Set my location here', 'observer');
      mk('Aim antenna at this point', 'target');
      const coords = document.createElement('div');
      coords.className = 'ctx-coords';
      coords.textContent = `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
      box.appendChild(coords);
      L.popup({ closeButton: false, className: 'ctx-popup' }).setLatLng(e.latlng).setContent(box).openOn(m);
    });
    map.current = m;
    props.apiRef({
      flyTo: (p, zoom) => m.flyTo([p.lat, p.lon], zoom ?? Math.max(m.getZoom(), 14), { duration: 0.8 }),
      panTo: (p) => m.panTo([p.lat, p.lon]),
      getCenter: () => {
        const c = m.getCenter();
        return { lat: c.lat, lon: c.lng };
      },
      getZoom: () => m.getZoom(),
      fitPoints: (pts) => {
        if (pts.length) m.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lon])), { padding: [40, 40], maxZoom: 16 });
      },
    });
    // The container size can change with the sidebar; keep Leaflet in sync.
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  const { basemap, coverage, colorBy, source, coverageSelectedOnly } = props.settings;
  const darkMap = isDarkBasemap(basemap);

  // ---- basemap --------------------------------------------------------------
  useEffect(() => {
    const m = map.current;
    const l = layers.current;
    if (!m || !l) return;
    l.base?.remove();
    const b = BASEMAPS[basemap];
    l.base = L.tileLayer(b.url, {
      attribution: b.attribution,
      maxZoom: b.maxZoom,
      maxNativeZoom: b.maxZoom,
      subdomains: b.subdomains ?? 'abc',
      crossOrigin: true,
    }).addTo(m);
    m.setMaxZoom(Math.max(19, b.maxZoom));
    el.current?.classList.toggle('dark-map', darkMap);
  }, [basemap]);

  // ---- attribution for OpenCelliD data ---------------------------------------
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (source === 'opencellid' || source === 'daily') m.attributionControl.addAttribution(OCID_ATTRIBUTION);
    return () => {
      m.attributionControl.removeAttribution(OCID_ATTRIBUTION);
    };
  }, [source]);

  // ---- coverage sectors ---------------------------------------------------------
  // With very many towers only the nearest get coverage, so moving the observer redraws it.
  const coverageOrigin =
    props.towers.length > COVERAGE_LIMIT ? `${props.observer.lat.toFixed(3)},${props.observer.lon.toFixed(3)}` : '';
  useEffect(() => {
    const l = layers.current;
    if (!l) return;
    l.coverage.clearLayers();
    if (coverage !== 'sectors') return;
    type Shape = { pts?: [number, number][]; center?: LatLon; r: number; color: string; dashed: boolean; sel: boolean; fill: boolean };
    const shapes: Shape[] = [];
    const anySelected = props.towers.some((t) => t.id === props.selectedId);
    let drawn = props.towers;
    if (!coverageSelectedOnly && drawn.length > COVERAGE_LIMIT) {
      const o = props.observer;
      const k = Math.cos((o.lat * Math.PI) / 180) ** 2;
      const d2 = (t: LatLon) => (t.lat - o.lat) ** 2 + k * (t.lon - o.lon) ** 2;
      drawn = [...drawn].sort((a, b) => d2(a) - d2(b)).slice(0, COVERAGE_LIMIT);
      const sel = props.towers.find((t) => t.id === props.selectedId);
      if (sel && !drawn.includes(sel)) drawn.push(sel);
    }
    for (const t of drawn) {
      const sel = t.id === props.selectedId;
      if (coverageSelectedOnly && !sel) continue;
      // Group by direction and colour. Only the farthest-reaching footprint of each group is
      // filled; for the selected tower the shorter layers are added as outlines.
      const groups = new Map<string, Shape[]>();
      for (const c of t.cells) {
        const color = cellColor(c, colorBy, props.slots, darkMap);
        const directional = typeof c.azimuth === 'number';
        const key = directional ? `${c.azimuth}:${c.beamwidth}:${color}` : `omni:${color}`;
        const shape: Shape = {
          pts: directional ? sectorPolygon(t, c.azimuth as number, c.beamwidth ?? 65, c.rangeM) : undefined,
          center: directional ? undefined : t,
          r: c.rangeM,
          color,
          dashed: !!c.azimuthEstimated || (!directional && t.positionEstimated),
          sel,
          fill: false,
        };
        const list = groups.get(key);
        if (list) list.push(shape);
        else groups.set(key, [shape]);
      }
      for (const list of groups.values()) {
        list.sort((a, b) => b.r - a.r);
        list[0].fill = true;
        shapes.push(...(sel ? list : [list[0]]));
      }
    }
    // Large first so smaller footprints stay visible on top; selected tower last.
    shapes.sort((a, b) => Number(a.sel) - Number(b.sel) || b.r - a.r);
    // Many overlapping footprints wash out the map, so unselected ones are mostly outline,
    // and fade further while a tower is selected.
    for (const s of shapes) {
      const style: L.PathOptions = {
        renderer: l.renderer,
        pane: 'coverage',
        interactive: false,
        color: s.color,
        weight: s.sel ? 2 : 1,
        opacity: s.sel ? 0.95 : anySelected ? 0.25 : 0.5,
        fillColor: s.color,
        fillOpacity: !s.fill ? 0 : s.sel ? 0.14 : anySelected ? 0.012 : 0.03,
        dashArray: s.dashed ? '5 5' : undefined,
      };
      if (s.pts) L.polygon(s.pts, style).addTo(l.coverage);
      else if (s.center) L.circle([s.center.lat, s.center.lon], { ...style, radius: s.r }).addTo(l.coverage);
    }
  }, [props.towers, props.selectedId, coverage, coverageSelectedOnly, colorBy, props.slots, darkMap, coverageOrigin]);

  // ---- modeled-signal heatmap ---------------------------------------------------
  useEffect(() => {
    const m = map.current;
    const l = layers.current;
    if (!m || !l) return;
    heatState.current = { sources: props.heatSources, darkMap };
    if (coverage !== 'heatmap') {
      l.heat?.remove();
      l.heat = undefined;
      return;
    }
    if (!l.heat) {
      l.heat = createHeatLayer(() => heatState.current);
      l.heat.setZIndex(5);
      l.heat.addTo(m);
    } else l.heat.redraw();
  }, [coverage, props.heatSources, darkMap]);

  // ---- tower markers --------------------------------------------------------------
  useEffect(() => {
    const l = layers.current;
    if (!l) return;
    l.towers.clearLayers();
    const dots = props.towers.length > DOT_THRESHOLD;
    for (const t of props.towers) {
      const sel = t.id === props.selectedId;
      const moving = t.id === props.movingId;
      const best = t.id === props.bestId;
      const colors = towerColors(t, colorBy, props.slots, darkMap);
      let marker: L.Marker | L.CircleMarker;
      if (dots && !sel && !moving && !best) {
        marker = L.circleMarker([t.lat, t.lon], {
          renderer: l.dotRenderer,
          radius: 5,
          color: '#fff',
          weight: 1.5,
          fillColor: colors[0],
          fillOpacity: 1,
        });
      } else {
        marker = L.marker([t.lat, t.lon], {
          icon: towerIcon(t, colors, { selected: sel, moving, best }),
          draggable: moving,
          zIndexOffset: sel || moving ? 1000 : best ? 900 : 0,
          keyboard: true,
          title: best ? `${towerTitle(t)} (strongest signal)` : towerTitle(t),
          riseOnHover: true,
        });
        if (moving) {
          (marker as L.Marker).on('dragend', (e) => {
            const p = (e.target as L.Marker).getLatLng();
            live.current.onTowerDragged(t.id, { lat: p.lat, lon: p.lng });
          });
        }
      }
      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        live.current.onSelect(t.id);
      });
      marker.addTo(l.towers);
    }
  }, [props.towers, props.selectedId, props.bestId, props.movingId, colorBy, props.slots, darkMap]);

  // ---- OSM structures -------------------------------------------------------------
  useEffect(() => {
    const l = layers.current;
    if (!l) return;
    l.structures.clearLayers();
    for (const s of props.structures) {
      const box = document.createElement('div');
      box.className = 'st-popup';
      const h = document.createElement('strong');
      h.textContent = s.name ?? s.kind;
      box.appendChild(h);
      const meta = document.createElement('div');
      meta.textContent = [s.kind, s.operator, s.heightM ? `${s.heightM} m tall` : ''].filter(Boolean).join(' · ');
      box.appendChild(meta);
      const src = document.createElement('div');
      src.className = 'muted';
      src.textContent = 'Mapped in OpenStreetMap';
      box.appendChild(src);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn small';
      b.textContent = 'Aim antenna here';
      b.onclick = () => {
        map.current?.closePopup();
        live.current.onStructureAim(s);
      };
      box.appendChild(b);
      L.marker([s.lat, s.lon], { icon: structureIcon, title: s.name ?? s.kind, zIndexOffset: -500 })
        .bindPopup(box)
        .addTo(l.structures);
    }
  }, [props.structures]);

  // ---- observer -------------------------------------------------------------------
  useEffect(() => {
    const l = layers.current;
    if (!l) return;
    l.observer.clearLayers();
    const o = props.observer;
    if (o.accuracyM && o.accuracyM > 5) {
      L.circle([o.lat, o.lon], {
        radius: o.accuracyM,
        color: '#257de0',
        weight: 1,
        fillOpacity: 0.08,
        interactive: false,
      }).addTo(l.observer);
    }
    L.marker([o.lat, o.lon], { icon: observerIcon(o.kind === 'gps'), zIndexOffset: 2000, keyboard: false, interactive: false }).addTo(
      l.observer,
    );
  }, [props.observer]);

  // ---- target line ------------------------------------------------------------------
  useEffect(() => {
    const l = layers.current;
    if (!l) return;
    l.target.clearLayers();
    const t = props.target;
    if (!t) return;
    const o = props.observer;
    const line = L.polyline(
      [
        [o.lat, o.lon],
        [t.lat, t.lon],
      ],
      { color: darkMap ? '#ffffff' : '#191919', weight: 2, dashArray: '8 6', opacity: 0.9, interactive: false },
    ).addTo(l.target);
    line.bindTooltip(`${formatBearing(bearingDeg(o, t))} · ${formatDistance(distanceM(o, t))}`, {
      permanent: true,
      direction: 'center',
      className: 'line-label',
    });
    L.marker([t.lat, t.lon], { icon: targetIcon, interactive: false, zIndexOffset: 1500 }).addTo(l.target);
  }, [props.target, props.observer, darkMap]);

  // ---- cursor for pick mode ------------------------------------------------------------
  useEffect(() => {
    el.current?.classList.toggle('picking', props.pickMode);
  }, [props.pickMode]);

  return <div ref={el} class="map" role="application" aria-label="Map of cell towers" />;
}

function towerTitle(t: Tower): string {
  const carriers = [...new Set(t.cells.map((c) => c.carrier))].join(', ');
  return `${t.name ?? 'Tower'} — ${carriers}`;
}
