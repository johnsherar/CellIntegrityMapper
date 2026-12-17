# Cell Integrity Mapper

A web app that maps the cell towers around you, or around any address or coordinate. It
filters antennas by technology, carrier, frequency band and channel bandwidth, draws each
antenna's estimated coverage, and includes a compass for pointing a directional antenna
at a chosen tower.

It is a static single-page app with no backend. Every data service it calls allows
cross-origin requests from the browser.

## Features

- **Location**: your GPS position, an address search (OpenStreetMap Nominatim), or typed
  coordinates in nearly any format: `39.7392, -104.9903`, `39°44'21"N 104°59'25"W`,
  `N 39 44.35 W 104 59.42`, `geo:` URIs or a pasted Google Maps link. You can also
  right-click (long-press) the map, or use **Pick on map**. The map position is kept in
  the URL (`#zoom/lat/lon`), so a view can be shared as a link.
- **Data sources**
  - **Demo**: simulated towers with fictional carriers, available anywhere with no setup.
    The map shows a "DEMO DATA" badge whenever this source is active.
  - **OpenCelliD**: real, crowd-sourced cell data. You need a free API key from
    [opencellid.org](https://opencellid.org). The key stays in your browser's storage and
    is sent only to OpenCelliD.
  - **CSV import**: OpenCelliD bulk downloads (`cell_towers.csv`, per-MCC files, `.gz`
    included), or your own surveyed table (see [CSV import](#csv-import)).
  - **OSM masts** (optional overlay): mapped communication towers and masts from
    OpenStreetMap, which help you correct estimated tower positions.
- **Filters**: technology (2G / 3G / LTE / 5G), carrier, frequency band grouped by
  frequency class (low band <1 GHz, mid band, upper mid band, mmWave), channel
  bandwidth (5, 10, 20, 100 MHz …) and distance. Each option shows how many of the
  loaded antennas have it.
- **Coverage display**
  - *Sectors*: one wedge per antenna, drawn along its azimuth with its beamwidth and
    estimated range. Dashed outlines mean the direction or position is estimated.
  - *Modeled signal*: a heatmap of the best modeled signal from every visible antenna.
  - You can colour by technology, carrier or frequency class, and switch between street,
    topographic, satellite and dark basemaps.
- **Tower details**: every antenna on the tower with band, frequency, bandwidth,
  azimuth, PCI, eNB/gNB and cell ID, modeled signal at your location, and whether the
  antenna faces you. **Correct position** lets you drag a tower to its true spot, or snap
  it to a nearby OpenStreetMap mast. Corrections are saved in your browser.
- **Antenna aiming compass**
  - Live heading from the phone's compass sensor, corrected from magnetic to true north
    with the World Magnetic Model (WMM2025).
  - "Turn left/right N°" guidance, an alignment tolerance, haptic and audio cues, and
    screen wake lock.
  - Hold the phone flat with its top edge pointing along the antenna boom, or upright
    and aim the camera. The app switches between the two automatically.
  - Shows the true and magnetic bearing, so you can also aim with a hand-held compass.
  - Gives the elevation angle to set the antenna to, with a live tilt gauge.
  - A terrain path profile checks line of sight and Fresnel-zone clearance using the
    90 m Copernicus elevation model from Open-Meteo.
  - Pick a specific antenna (band) on the tower to aim at, or switch target towers.
  - Without a compass sensor (on a desktop, for example) a heading slider stands in for it.

## How the estimates work, and their limits

The figures the app shows are estimates. Check them on site before you rely on them.

- **Tower positions.** OpenCelliD stores where phones *heard* each cell, not where the
  antenna stands. The app groups cells by site: LTE eNB (`ECI >> 8`), NR gNB (24-bit
  gNB ID by default), and for UMTS and GSM by RNC or cell-ID heuristics. It places the
  tower at the mean of those centroids. Those positions are marked "est." and shown with
  an uncertainty radius, and they are often off by 100–500 m. Use **Correct position**
  (or snap to an OSM mast) when you know better.
- **Azimuths.** Each sector's direction is estimated from the tower toward the centroid
  of that sector's measurements. Sectors too close to the tower get no direction.
- **Band and bandwidth.** OpenCelliD has no frequency data. Band and frequency are known
  only from a channel number (ARFCN, in CSV imports) or from your own survey data. The
  ARFCN-to-band tables follow 3GPP TS 36.101 / 38.104, and overlapping NR bands are
  resolved by region. Channel bandwidth is known only when the source supplies it, so
  antennas without it fall under "unknown" in the bandwidth filter.
- **Coverage range and signal.** These come from a log-distance path-loss model (urban,
  suburban or rural exponent) with a 3GPP sector antenna pattern and typical transmit
  power per technology. They are rough figures: buildings, foliage, load and tilt all
  change real coverage.
- **Compass.** Phone magnetometers are easily thrown off by nearby metal, magnets, cars
  and the antenna itself. Calibrate (figure-eight motion), stand away from metal, then
  confirm against a known landmark or a hand-held compass.

## CSV import

Open the **CSV** source, choose a file, and pick a radius around the map centre (or
"Everything"). Files can be plain or `.gz`; up to 250,000 rows are read.

- **OpenCelliD dumps** are detected automatically, with or without the header row.
- **Your own data** needs `lat` and `lon` columns, plus any of the columns below.
  Header names are matched loosely; aliases are in parentheses.

| Column | Meaning |
|---|---|
| `tech` (`radio`, `rat`, `technology`) | `LTE`, `NR`/`5G`, `UMTS`/`3G`, `GSM`/`2G` |
| `mcc`, `mnc` / `carrier` (`operator`) | carrier, by network code or by name |
| `site` (`site_id`, `enb`, `gnb`, `tower_id`) | groups rows into one tower |
| `band`, `arfcn` (`earfcn`, `nrarfcn`), `freq` (MHz) | frequency band |
| `bandwidth` (`bw`, MHz) | channel bandwidth |
| `azimuth`, `beamwidth`, `height`, `range` | antenna geometry, in degrees and metres |
| `lac`/`tac`, `cid`/`eci`/`nci`, `pci` | identifiers |
| `name` | site name |

Rows with the same `site` value, or the same coordinates, become one tower. Surveyed
positions and azimuths are shown as exact (solid lines).

## Running it

```bash
npm install
```

```bash
npm run dev
```

Other scripts:

| Command | What it does |
|---|---|
| `npm run build` | type-check, then build the static site into `dist/` |
| `npm run preview` | serve the built `dist/` locally |
| `npm test` | unit tests (Vitest) |
| `npm run test:e2e` | browser tests (Playwright); builds and serves the app itself |
| `npm run operators` | regenerate `src/data/operators.json` (MCC/MNC → carrier names) |

### Deploying

The app is published with GitHub Pages at
**https://johnsherar.github.io/CellIntegrityMapper/**.
`.github/workflows/deploy-pages.yml` runs the unit tests, builds the site and deploys it
on every push to `main`. It needs a one-time setting: Settings → Pages → Source:
**GitHub Actions**.

`dist/` is a plain static site with relative asset paths, so any static host works
(GitHub Pages, Netlify, Cloudflare Pages, S3, nginx). **Serve it over HTTPS.** Browsers
only give geolocation and the compass and motion sensors to secure pages (`localhost`
counts as secure). On iPhone, the compass also needs a tap on **Start live compass** so
Safari can ask for motion permission.

## Data sources and licences

| Service | Used for | Terms |
|---|---|---|
| [OpenCelliD](https://opencellid.org) | cell locations | CC BY-SA 4.0; free key, daily request limit |
| [OpenStreetMap](https://www.openstreetmap.org) (tiles, Nominatim, Overpass) | basemap, address search, masts | ODbL; [usage policies](https://operations.osmfoundation.org/policies/) |
| [Open-Meteo Elevation API](https://open-meteo.com/en/docs/elevation-api) | terrain profiles | CC BY 4.0; Copernicus DEM GLO-90 |
| [OpenTopoMap](https://opentopomap.org), [Esri World Imagery](https://www.esri.com), [CARTO](https://carto.com/basemaps) | alternative basemaps | per provider; credited on the map |
| [WMM2025](https://www.ncei.noaa.gov/products/world-magnetic-model) via `geomagnetism` | magnetic declination | public domain |
| [`mcc-mnc-list`](https://www.npmjs.com/package/mcc-mnc-list) | carrier names | MIT |

The app keeps OpenCelliD responses in local storage for 7 days and spaces out Nominatim
requests, to stay within these services' fair-use limits. If you deploy it for heavy
use, run your own tile and geocoding servers or use a commercial provider.

## Project layout

```
src/
  app.tsx              app state, data loading, layout
  map/                 Leaflet map, tower icons, signal heatmap layer
  components/          sidebar panels, tower details, legend, compass, path profile
  hooks/               device-orientation (compass) hook
  lib/                 geodesy, band tables, cell IDs, propagation model, filters,
                       orientation maths, magnetic declination, link analysis
  providers/           demo, OpenCelliD, CSV, OSM, geocoding, elevation
  state/               settings persistence and URL hash
tests/unit/            Vitest unit tests
tests/e2e/             Playwright browser tests
```
