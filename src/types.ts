/** Radio access technology of a cell. */
export type Tech = 'GSM' | 'CDMA' | 'UMTS' | 'LTE' | 'NR';

/** Technology generation used by the filters ("2G", "3G", "LTE", "5G"). */
export type Generation = '2G' | '3G' | '4G' | '5G';

/** Where towers come from: `daily` is OpenCelliD's country files, refreshed daily on this site. */
export type SourceId = 'daily' | 'opencellid' | 'csv' | 'demo';

export interface LatLon {
  lat: number;
  lon: number;
}

/**
 * One logical cell: a single antenna sector / carrier on a tower.
 * Optional fields are unknown for some data sources (OpenCelliD has no band or azimuth).
 */
export interface Cell {
  id: string;
  towerId: string;
  tech: Tech;
  mcc: number;
  mnc: number;
  /** Display name of the carrier, e.g. "T-Mobile". */
  carrier: string;
  /** Stable key used for filtering/colouring; several MNCs can share one brand. */
  carrierKey: string;
  /** LAC / TAC. */
  area?: number;
  /** Full cell identity (CID, UTRAN CI, ECI or NCI). */
  cid?: number;
  /** eNB / gNB / RNC-site identifier derived from the cell identity. */
  siteId?: number;
  /** Sector / local cell id. */
  sector?: number;
  /** PCI (LTE/NR), PSC (UMTS) or BSIC (GSM). */
  pci?: number;
  /** Antenna boresight in degrees true; null means omnidirectional, undefined unknown. */
  azimuth?: number | null;
  azimuthEstimated?: boolean;
  /** Horizontal half-power beamwidth in degrees. */
  beamwidth?: number;
  /** Coverage radius in metres. */
  rangeM: number;
  rangeEstimated?: boolean;
  /** Band label, e.g. "B12" or "n71". */
  band?: string;
  /** Downlink centre frequency in MHz. */
  freqMHz?: number;
  /** Channel bandwidth in MHz. */
  bandwidthMHz?: number;
  arfcn?: number;
  /** Antenna height above ground, metres. */
  heightM?: number;
  /** Mechanical + electrical downtilt, degrees. */
  tiltDeg?: number;
  samples?: number;
  /** Crowd-sourced average signal in dBm, if known. */
  avgSignalDbm?: number;
  updated?: string;
  /** Raw measurement centroid (OpenCelliD) when it differs from the tower position. */
  measuredAt?: LatLon;
}

export interface Tower extends LatLon {
  id: string;
  source: SourceId;
  name?: string;
  heightM?: number;
  /** True when the position is inferred from measurements rather than surveyed. */
  positionEstimated: boolean;
  /** Approximate position uncertainty in metres (only for estimated positions). */
  positionAccuracyM?: number;
  /** True when the user has moved the tower marker to a corrected position. */
  positionOverridden?: boolean;
  cells: Cell[];
}

/** A physical structure from OpenStreetMap (mast / communications tower). */
export interface Structure extends LatLon {
  id: string;
  kind: string;
  operator?: string;
  name?: string;
  heightM?: number;
}

export interface Observer extends LatLon {
  /** Where the position came from. */
  kind: 'gps' | 'search' | 'manual' | 'default';
  label?: string;
  accuracyM?: number;
}

/** What the compass points at: a tower, or an arbitrary map point. */
export interface Target extends LatLon {
  towerId?: string;
  label: string;
  heightM?: number;
  /** Frequency used for Fresnel-zone maths, MHz. */
  freqMHz?: number;
}

export type Environment = 'urban' | 'suburban' | 'rural';
export type CoverageMode = 'sectors' | 'heatmap' | 'off';
export type ColorBy = 'tech' | 'carrier' | 'band';
export type Basemap = 'streets' | 'topo' | 'satellite' | 'dark';

export interface Filters {
  generations: Generation[];
  /** Carrier keys that are switched off (so newly loaded carriers default to on). */
  excludedCarriers: string[];
  /** Band labels that are switched off; "?" is the bucket for unknown band. */
  excludedBands: string[];
  /** Channel bandwidths (MHz, as strings) that are switched off; "?" = unknown. */
  excludedBandwidths: string[];
  /** Only show towers within this distance of the observer (km); 0 = no limit. */
  maxDistanceKm: number;
}

export interface Settings {
  source: SourceId;
  /** True once the user has chosen the source; until then real towers replace the demo's as soon as there are any. */
  sourcePicked: boolean;
  /** Search radius for the OpenCelliD API and demo data, km. */
  radiusKm: number;
  /** Search radius for the daily files, km. */
  dailyRadiusKm: number;
  /** Daily files: widen the search (25, 50, 100 km) when no tower passes the filters. */
  autoWiden: boolean;
  opencellidKey: string;
  /** Max API requests per OpenCelliD search (the free tier allows 1,000 per day). */
  opencellidBudget: number;
  /** Technologies to download from OpenCelliD; skipping the rest saves requests. */
  opencellidGenerations: Generation[];
  /** Networks to download from OpenCelliD; null = every network. */
  opencellidCarriers: CarrierRef[] | null;
  showStructures: boolean;
  coverage: CoverageMode;
  /** Draw coverage only for the selected tower. */
  coverageSelectedOnly: boolean;
  colorBy: ColorBy;
  basemap: Basemap;
  environment: Environment;
  /** Receive antenna gain, dBi (e.g. 0 for a phone, 9–18 for a Yagi/panel). */
  rxGainDbi: number;
  /** Receive antenna height above ground, metres. */
  rxHeightM: number;
  /** Alignment tolerance for the compass, degrees. */
  alignToleranceDeg: number;
  /** Order of the tower list. */
  towerSort: TowerSort;
  /** When the towers and masts kept on this device are brought up to date; "manual" downloads nothing by itself. */
  offlineUpdates: OfflineUpdates;
}

export type OfflineUpdates = 'daily' | 'weekly' | 'manual';

export type TowerSort = 'signal' | 'distance';

export interface LoadResult {
  towers: Tower[];
  /** Human-readable notes, e.g. "partial results: request budget reached". */
  notes: string[];
  /** Carriers seen around the search, including ones a download filter skipped (most cells first). */
  nearbyCarriers?: CarrierRef[];
}

/** A carrier brand: `key` from carrierKeyFor, `label` for display. */
export interface CarrierRef {
  key: string;
  label: string;
}
