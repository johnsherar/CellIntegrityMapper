/**
 * "Modeled signal" overlay: for every few pixels, the best estimated signal quality from
 * any visible cell, using the same model as src/lib/propagation.ts but with a local flat-
 * earth approximation so a 256 px tile renders in a few milliseconds.
 */
import L from 'leaflet';
import type { Environment, Tower } from '../types';
import {
  defaultFreqMHz,
  excessLossDb,
  fsplAt1m,
  METRIC,
  PATH_LOSS_EXPONENT,
  referenceEirpDbm,
} from '../lib/propagation';
import { heatColor } from '../lib/colors';

const M_PER_DEG = 111_320;

export interface HeatSource {
  lat: number;
  lon: number;
  az: number | null;
  bw: number;
  /** eirp + rx gain − loss at 1 m, dB. */
  base: number;
  /** 10 × path-loss exponent. */
  n10: number;
  floor: number;
  span: number;
  /** Distance beyond which this cell cannot reach the floor, metres. */
  reachM: number;
}

export function prepareSources(towers: Tower[], env: Environment, rxGainDbi: number): HeatSource[] {
  const n10 = 10 * PATH_LOSS_EXPONENT[env];
  const out: HeatSource[] = [];
  for (const t of towers) {
    for (const c of t.cells) {
      const f = c.freqMHz ?? defaultFreqMHz(c.tech);
      const { excellent, floor } = METRIC[c.tech];
      const base = referenceEirpDbm(c.tech, f) + rxGainDbi - fsplAt1m(f) - excessLossDb(f);
      const reachM = 10 ** ((base - floor) / n10);
      out.push({
        lat: t.lat,
        lon: t.lon,
        az: typeof c.azimuth === 'number' ? c.azimuth : null,
        bw: c.beamwidth ?? 65,
        base,
        n10,
        floor,
        span: excellent - floor,
        reachM: Math.min(reachM, 40_000),
      });
    }
  }
  return out;
}

/** Best quality (0..1) at a point from the given sources. */
export function qualityAt(sources: HeatSource[], lat: number, lon: number): number {
  let best = 0;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    const dx = (lon - s.lon) * cosLat * M_PER_DEG;
    const dy = (lat - s.lat) * M_PER_DEG;
    const d2 = dx * dx + dy * dy;
    if (d2 > s.reachM * s.reachM) continue;
    let pattern = 0;
    if (s.az !== null) {
      let off = (Math.atan2(dx, dy) * 180) / Math.PI - s.az;
      off = ((off % 360) + 540) % 360 - 180;
      const r = off / s.bw;
      pattern = -Math.min(12 * r * r, 25);
    }
    const dbm = s.base + pattern - (s.n10 / 2) * Math.log10(Math.max(1, d2));
    const q = (dbm - s.floor) / s.span;
    if (q > best) {
      best = q;
      if (best >= 1) return 1;
    }
  }
  return best;
}

export interface HeatLayerSource {
  sources: HeatSource[];
  darkMap: boolean;
}

const BLOCK = 4;

/** Creates the Leaflet grid layer; call `redraw()` on it after changing `src`. */
export function createHeatLayer(src: () => HeatLayerSource): L.GridLayer {
  const Layer = L.GridLayer.extend({
    createTile(this: L.GridLayer & { _map: L.Map }, coords: L.Coords) {
      const size = this.getTileSize();
      const canvas = document.createElement('canvas');
      canvas.width = size.x;
      canvas.height = size.y;
      const { sources, darkMap } = src();
      if (!sources.length) return canvas;
      const map = this._map;
      const nw = L.point(coords.x * size.x, coords.y * size.y);
      const tl = map.unproject(nw, coords.z);
      const br = map.unproject(nw.add(size), coords.z);
      // Cull sources that cannot reach this tile.
      const cLat = (tl.lat + br.lat) / 2;
      const cLon = (tl.lng + br.lng) / 2;
      const cos = Math.cos((cLat * Math.PI) / 180);
      const halfDiag =
        Math.hypot((br.lng - tl.lng) * cos * M_PER_DEG, (tl.lat - br.lat) * M_PER_DEG) / 2;
      const local = sources.filter((s) => {
        const d = Math.hypot((s.lon - cLon) * cos * M_PER_DEG, (s.lat - cLat) * M_PER_DEG);
        return d - halfDiag < s.reachM;
      });
      if (!local.length) return canvas;
      const ctx = canvas.getContext('2d')!;
      const img = ctx.createImageData(size.x, size.y);
      const data = img.data;
      for (let by = 0; by < size.y; by += BLOCK) {
        for (let bx = 0; bx < size.x; bx += BLOCK) {
          const ll = map.unproject(L.point(nw.x + bx + BLOCK / 2, nw.y + by + BLOCK / 2), coords.z);
          const q = qualityAt(local, ll.lat, ll.lng);
          if (q <= 0.02) continue;
          const [r, g, b, a] = heatColor(Math.min(1, q), darkMap);
          for (let y = by; y < by + BLOCK && y < size.y; y++) {
            for (let x = bx; x < bx + BLOCK && x < size.x; x++) {
              const o = (y * size.x + x) * 4;
              data[o] = r;
              data[o + 1] = g;
              data[o + 2] = b;
              data[o + 3] = a;
            }
          }
        }
      }
      ctx.putImageData(img, 0, 0);
      return canvas;
    },
  });
  return new (Layer as unknown as new (o: L.GridLayerOptions) => L.GridLayer)({
    tileSize: 256,
    opacity: 1,
    updateWhenZooming: false,
    keepBuffer: 1,
    className: 'heat-layer',
  });
}
