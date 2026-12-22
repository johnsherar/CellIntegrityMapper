# Cell Integrity Mapper

A web app that maps the cell towers around you, or around any address or coordinate. It
filters antennas by technology, carrier, frequency band and channel bandwidth, draws each
antenna's estimated coverage, and picks the tower likely to give the strongest signal
where you are, taking the terrain in between into account. Its compass shows every nearby
tower by signal strength and helps you point a directional antenna at the one you choose.

It is a static single-page app with no backend server. A daily GitHub Actions job
downloads OpenCelliD's country files and publishes them with the site, so the app can
show real towers with no API key and no request limits. Every other data service it
calls allows cross-origin requests from the browser.

It also works with no signal. The first time it opens, the app starts keeping every US
tower and mast on the device by itself (about 9 MB), along with the terrain of the places
you view, and it refreshes the towers weekly when there is a connection. See
[Offline use](#offline-use).

It also comes as an Android app and an iOS app, built from the same code. See
[Android and iOS apps](#android-and-ios-apps).

## Features

- **Location**: your GPS position, an address search (OpenStreetMap Nominatim; ZIP codes
  and "City, ST" are found offline too, in a list of US places built into the app), or
  typed coordinates in nearly any format: `39.7392, -104.9903`, `39°44'21"N 104°59'25"W`,
  `N 39 44.35 W 104 59.42`, `geo:` URIs or a pasted Google Maps link. You can also
  right-click (long-press) the map, or use **Pick on map**. The map position is kept in
  the URL (`#zoom/lat/lon`), so a view can be shared as a link.
- **Data sources**
  - **Daily files** (the default once they are set up): OpenCelliD's country files for
    the United States, downloaded once a day by this site's own workflow and published
    with it. No key and no request limits, no connection needed once the app has its copy
    of them, and a search radius of up to 100 km. If no tower within your radius passes the filters, the search widens
    to 25, 50, then 100 km and says so; untick **Search wider when nothing matches** to
    keep to your radius. Setup and details: [Daily files](#daily-files).
  - **Demo**: simulated towers with fictional carriers, available anywhere with no setup.
    The map shows a "DEMO DATA" badge whenever this source is active.
  - **OpenCelliD API**: the same crowd-sourced data, asked for directly, anywhere in the
    world, within up to 12 km. You need a free API key from
    [opencellid.org](https://opencellid.org). The key stays in your browser's storage and
    is sent only to OpenCelliD. Each request returns at most 50 cells, for a box of at
    most 4 km², and a free key gets 1,000 requests a day. **Download only** makes them
    count: pick technologies (2G, 3G, LTE, 5G) and networks, and the app asks for nothing
    else. Each map square first gets one request per technology, which is all a quiet
    square needs; busy squares then get one series of requests per network code of the
    chosen carriers. Pages are cached for a week, and a square already downloaded in
    full answers a narrower choice without new requests. CDMA records (the old Verizon
    and Sprint 3G networks) carry a system ID instead of a network code, so they appear
    as "CDMA network (SID n)" and are skipped when you choose networks.
  - **CSV import**: OpenCelliD bulk downloads (`cell_towers.csv`, per-MCC files, `.gz`
    included), or your own surveyed table (see [CSV import](#csv-import)).
  - **OSM masts** (optional overlay): mapped communication towers and masts from
    OpenStreetMap, which help you correct estimated tower positions. In the US they come
    from a weekly copy published with the site; elsewhere from the Overpass API.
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
- **Strongest tower**: the visible towers are ranked by modeled signal at your
  location, including the terrain between you and the most promising ones. The winner
  gets a star and a "Strongest" flag on the map and heads the tower list (or sort the
  list **Nearest first**). A bar under the map names it, with its band, estimated signal,
  distance, bearing and line of sight; its **Aim antenna** button selects that tower and
  opens the compass on it. A usable LTE or 5G signal ranks above 3G, and 3G above 2G, even
  when the older signal is stronger: data is usually what you want, and many 2G and 3G
  networks are being switched off.
- **Compass**: one dial that turns with the phone, so what the antenna faces is at the
  top. Towers are spokes at their bearings: a longer spoke means a stronger modeled
  signal, spokes are coloured like the map and dashed when terrain is in the way, and the
  strongest tower has a star.
  - With no tower selected, the **Compass** button shows every nearby tower that passes
    the filters, says how far to turn toward the strongest, and lists the towers
    strongest first. Tap a spoke or a row (or **Aim at this tower** on the strongest) to
    select that tower.
  - With a tower selected (on the map, in the list, from the bar or in the compass), the
    compass shows just that tower, and **All towers** goes back and clears the
    selection. The map draws a line from you to the selected tower.
  - Live heading from the phone's compass sensor, corrected from magnetic to true north
    with the World Magnetic Model (WMM2025).
  - "Turn left/right N°" guidance, an alignment tolerance, haptic and audio cues, and
    screen wake lock.
  - Hold the phone flat with its top edge pointing along the antenna boom, or upright
    and aim the camera. The app switches between the two automatically.
  - Shows the true and magnetic bearing, so you can also aim with a hand-held compass.
  - Gives the elevation angle to set the antenna to, with a live tilt gauge.
  - A terrain path profile checks line of sight and Fresnel-zone clearance using open
    elevation tiles (about 60 m detail in the US).
  - Pick a specific antenna (band) on the tower to plan for.
  - To aim at something other than a tower, right-click or long-press the map (**Aim
    antenna at this point**), or use **Aim antenna here** on a mapped OpenStreetMap mast.
  - Without a compass sensor (on a desktop, for example) a heading slider stands in for it.
- **Offline use**: the app keeps every US tower on the device, with nothing to save by
  hand, so towers, coverage, ranking, place search and the compass work anywhere in the
  country with no signal. Details: [Offline use](#offline-use).
- **Android and iOS apps**: the same app with the phone's own location, compass,
  vibration and keep-screen-on features. Details: [Android and iOS apps](#android-and-ios-apps).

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
  change real coverage. The sector wedges and the heatmap ignore terrain; the tower
  ranking, the bar under the map and the compass include it.
- **Terrain.** For the most promising towers the app fetches an elevation profile from
  you to the tower (a sample every 75 m or so, 24 to 100 per path) and works out the
  loss from diffraction over hills and ridges with the Bullington method of ITU-R
  P.526 / P.1812, allowing for the earth's curvature (k = 4/3). Terrain can only weaken a signal, so the app checks
  towers strongest first and stops once no unchecked tower could beat the best checked
  one: usually 8 towers, never more than 20. The elevation data comes from
  [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles), Mapzen's open
  terrain dataset, read as zoom-11 "Terrarium" PNG tiles: about 60 m per pixel, made in
  the US from the USGS's 10 m 3DEP model. The app decodes them itself, so there is no
  elevation API, key or request quota; tiles stay on the device, and ranking the towers
  around you usually takes a handful of them, about 100 KB each. It is a bare-earth model: hills and ridges
  are in it, buildings and trees are not, and seas count as sea level. The result
  depends on your antenna height (set it under **Compass settings**); tower heights are
  rarely known and default to 30 m. Where the tiles are not on the device and cannot be
  reached, the ranking leaves terrain out and says so.
- **Compass.** Phone magnetometers are easily thrown off by nearby metal, magnets, cars
  and the antenna itself. Calibrate (figure-eight motion), stand away from metal, then
  confirm against a known landmark or a hand-held compass.

## Daily files

The deploy workflow (`.github/workflows/deploy-pages.yml`) downloads OpenCelliD's
per-country exports once a day and publishes them with the app under `ocid/`. The app
keeps a copy of them all on the device (see [Offline use](#offline-use)). Until that has
arrived, it loads the map tiles around each search from this same site.

**One-time setup:** add your OpenCelliD key as a repository secret. On GitHub: the
repository's **Settings → Secrets and variables → Actions → New repository secret**,
named `OPENCELLID_KEY`. Then run the workflow from the **Actions** tab (**Deploy to
GitHub Pages → Run workflow**), or wait for the daily run at 03:41 UTC. The key stays in
GitHub's secret store; it is never published or sent to the browser.

How it works:

- **Download.** The daily run fetches the files for mobile country codes 310–316 (the
  United States) from OpenCelliD's download service, checks each one, and keeps them in
  the Actions cache. Deploys on push reuse the cached files, because OpenCelliD lets each
  file be downloaded only twice a day. OpenCelliD rebuilds the files by 02:00 UTC and
  leaves out cells not seen for 18 months. If a download fails, the site keeps the last
  good files and the run is marked as failed (GitHub emails failed runs by default).
- **Tiles.** `scripts/build-ocid-tiles.mjs` cuts the cells into 0.25° tiles
  (`ocid/t/<row>/<col>.csv.gz`, with `row = floor(lat / 0.25)` and
  `col = floor(lon / 0.25)`) and writes `ocid/manifest.json`, which lists every tile with
  its cell count. The US set is about 717,000 cells in 7,900 tiles; each run's summary
  lists the cells, tiles and total size. A 12 km search loads a handful of tiles.
- **Packs.** The script writes the same cells a second time for devices to keep: 67 files
  of 5° squares (`ocid/p/<row>/<col>.<hash>.gz`), 6.7 MB in all, listed in the manifest.
  A pack holds the 400 tiles of its square and is named by its content, so an update
  downloads only the packs that changed. The masts below are packed the same way (100
  files, 2 MB). `scripts/packs.mjs` describes the format.
- **Published with the site, not committed.** The tiles go into the Pages deployment
  rather than into the repository: tens of megabytes of new data every day would grow
  the git history by gigabytes a year, and GitHub refuses files over 100 MB.
- **Other countries.** Set `OPENCELLID_MCCS` (space-separated) and `OPENCELLID_LABEL` in
  the workflow. Every country file counts toward OpenCelliD's download limits, and a
  GitHub Pages site can be at most 1 GB.
- **Keeping it running.** GitHub pauses scheduled workflows in a public repository after
  60 days without a commit. The app warns when the files are more than 3 days old;
  re-enable the workflow on the **Actions** tab.
- **Licence.** The data is © OpenCelliD, CC BY-SA 4.0, and so are the tiles. The map
  credits it, and `ocid/README.txt` and the manifest list what was changed: split into
  tiles and packs, NB-IoT rows and three unused columns removed, coordinates rounded to 5
  decimal places.
- **OpenStreetMap masts, weekly.** The same workflow keeps a copy of the communication
  masts and towers mapped in OpenStreetMap for the US and its territories, in 28 boxes,
  from the Overpass API. It needs no key. Each run downloads only the boxes more than
  six days old, one query at a time, waiting for a free query slot as the public servers
  ask, for up to 20 minutes (4 on a push, so a deploy isn't held up), so each box is
  refreshed about once a week and most runs make no request at all. A box that fails
  keeps its previous masts and is tried again on the next run, and the first download
  is spread over a few runs when the servers are busy. The masts
  are published as tiles under `osm/` (`osm/manifest.json` lists the boxes covered and
  the masts per tile), and the app reads masts from there inside those boxes; elsewhere
  it asks the Overpass API as before. Data © OpenStreetMap contributors, ODbL 1.0.

To build the tiles yourself:

```bash
OPENCELLID_KEY=your-key node scripts/download-ocid.mjs ocid-raw 310 311 312 313 314 315 316
```

```bash
npm run build && node scripts/build-ocid-tiles.mjs ocid-raw dist/ocid --label "the United States"
```

```bash
npm run preview
```

And the masts:

```bash
node scripts/download-masts.mjs osm-raw && node scripts/build-mast-tiles.mjs osm-raw/masts.json dist/osm
```

## Offline use

The app is meant for places where the signal is poor, so it works without one. The
**Offline** panel shows what is on the device.

- **Every tower, by itself.** The first time the app opens, it downloads the whole US set
  of cells and masts in the background, once the first search is done: about 9 MB,
  starting with the squares nearest you. A download cut short carries on when the
  connection is back. From then on searches read the towers from the device, with or
  without signal, and make no request for them. Set **Daily files** as the data source.
- **Updates.** While the app is open and has a connection, it brings the copy up to date:
  **Weekly**, the default, once the site's data is a week newer; **Daily**, each day's
  cells (up to 7 MB a day); **When I ask**, only when you tap **Update now**, which works
  at any time. The old copy stays in use until the new one is complete. With the phone's
  Data Saver on, the app downloads nothing until you ask.
- **Terrain, where you have been.** The terrain tiles of the whole country would take
  about 4 GB, so the app keeps the ones your searches use, and those within 12 to 25 km
  of each search, up to 200 MB. Past that, the ones unused for longest go. Somewhere you
  have not looked at yet, with no signal, the ranking leaves hills out and says so.
- **Save this area** keeps the terrain within 12, 25, 50 or 100 km of the current
  location, for a trip to a place you have not viewed. It stays until you delete the
  area. If the towers are not on the device yet, the area keeps its own until they are.
- **Opens with no signal.** After the first visit, a service worker keeps the app's own
  files on the device (about 2 MB, the place list included), so it opens and runs
  offline. Pages still come from the network when it answers within 4 seconds, so a new
  version arrives on the next visit with a connection.
- **Install it** for an app icon and its own window: **Install app** in the **Offline**
  panel, or **Install app** / **Add to Home screen** in the browser's menu (Chrome, Edge,
  Samsung Internet). On iPhone and iPad, open the site in Safari and tap **Share → Add to
  Home Screen**.
- **Place search.** ZIP codes and "City, ST" are looked up in a list built into the app:
  32,000 US places and 34,000 ZIP codes from the US Census Bureau's 2024 gazetteer files.
  Without signal, other searches get the closest matches from that list. Coordinates work
  anywhere.
- **Storage.** All of this is kept in the browser's storage for this site. Installed, the
  app asks the browser to keep it for good, which it usually allows; otherwise the
  browser may clear it when the device runs low on space, and the app downloads it again.
  On iPhone and iPad, Safari can delete a website's data after seven days of use without
  a visit to it; apps added to the Home Screen keep theirs, so add it there before
  relying on it.
- **Not offline:** the basemap (streets, topography, imagery), the address search and the
  OpenCelliD API.

## Android and iOS apps

The app also comes as an Android app and an iOS app: the web app inside a native shell,
made with [Capacitor](https://capacitorjs.com/). Its own files are on the phone, so it
always opens without signal, and the towers and terrain it keeps live in the app's own
storage rather than a browser's (iOS may still clear it if the phone runs out of space).
It uses the phone's location, compass, vibration and keep-screen-on features directly,
and Android's back button closes the compass and panels. Towers come from the same daily
files and masts as the website: open the app once with a connection, and it downloads
them all and keeps them up to date as described in [Offline use](#offline-use).

### Android

Install the latest build on the phone:

1. Open
   **https://github.com/johnsherar/CellIntegrityMapper/releases/download/android-latest/cell-mapper.apk**
   in the phone's browser. On Android phones the website's **Offline** panel links it too.
2. Open the downloaded file. The first time, Android asks you to allow installing apps
   from your browser or Files app: allow it, go back, and install. Google Play Protect
   may offer to scan the app first.
3. Open **Cell Mapper** and allow location when asked.

New builds install over the old one as updates and keep the data on the phone.
`.github/workflows/apps.yml` builds one whenever a push to `main` changes the app and
publishes it in the release
[android-latest](https://github.com/johnsherar/CellIntegrityMapper/releases/tag/android-latest).
Every build is signed with the same key, which the first build made and keeps in the
draft release `android-signing-key`. Only people with write access to the repository can
see drafts. **Keep that draft.** Android installs an update only if it has the same
signature. With a new key, every phone must uninstall the app, and lose the data it
keeps, before installing the next build.

From 2027, Google is rolling out a rule, country by country, that apps installed on
certified Android phones must come from a verified developer, even outside Google
Play. To keep installing this APK then, register its package name
(`io.github.johnsherar.cellintegritymapper`) with a free
[limited distribution account](https://developer.android.com/developer-verification/guides/limited-distribution)
(no ID needed, up to 50 devices), or turn on Android's one-time "advanced flow" for
unverified apps on each phone. See
[Android developer verification](https://developer.android.com/developer-verification).

### iOS

Apple lets apps onto an iPhone only through the App Store, TestFlight or a developer's
Mac, so there is no download link. The workflow builds the iOS project on every change,
to check that it builds. To put the app on an iPhone:

- **With a Mac and a free Apple ID:** install Xcode 27 and Node 24, clone the
  repository, and run `npm ci` and `npm run app:sync`. Open `ios/App/App.xcodeproj` in
  Xcode. Under **Signing & Capabilities**, pick your Apple ID as the team, and change
  the bundle identifier if Xcode asks for a unique one. Connect the iPhone, turn on
  **Developer Mode** on it if asked (Settings → Privacy & Security), and press **Run**.
  An app signed this way stops opening after 7 days; run it from Xcode again to renew it.
- **With the Apple Developer Program** ($99 a year), the app can go to TestFlight or
  the App Store, and installs stop expiring every week.

Without either, the website added to the Home Screen (Safari → **Share → Add to Home
Screen**) does nearly everything the app does; see [Offline use](#offline-use).

### Building the apps yourself

Capacitor's command-line tool needs Node 24.

```bash
npm run app:sync
```

This builds the web app and copies it into `android/` and `ios/`. Then:

- **Android:** open `android/` in Android Studio and press **Run**, or build a debug APK
  with JDK 21 and the Android SDK:

  ```bash
  cd android && ./gradlew assembleDebug
  ```

  The APK is written to `android/app/build/outputs/apk/debug/`.
- **iOS:** open `ios/App/App.xcodeproj` in Xcode 27 (macOS only).

The app's name, ID and settings are in `capacitor.config.ts`. Its icons and launch
screens are drawn from `public/favicon.svg` by `npm run icons`.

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
| `npm run places -- <place file> <ZCTA file> public/places` | rebuild the offline place list from the Census gazetteer files (see `scripts/build-places.mjs`) |
| `npm run icons` | render the app icons (`public/icons/`) and the Android and iOS icons and launch screens from `public/favicon.svg` |
| `npm run app:sync` | build the app and copy it into the Android and iOS projects (needs Node 24) |

### Deploying

The app is published with GitHub Pages at
**https://johnsherar.github.io/CellIntegrityMapper/**.
`.github/workflows/deploy-pages.yml` runs the unit tests, builds the site and deploys it
on every push to `main`, and again every day with fresh OpenCelliD files (see
[Daily files](#daily-files)). It needs a one-time setting: Settings → Pages → Source:
**GitHub Actions**. `.github/workflows/apps.yml` builds the Android and iOS apps (see
[Android and iOS apps](#android-and-ios-apps)).

`dist/` is a plain static site with relative asset paths, so any static host works
(GitHub Pages, Netlify, Cloudflare Pages, S3, nginx). **Serve it over HTTPS.** Browsers
only give geolocation and the compass and motion sensors to secure pages (`localhost`
counts as secure). On iPhone, the compass also needs a tap on **Start live compass** so
Safari can ask for motion permission.

## Data sources and licences

| Service | Used for | Terms |
|---|---|---|
| [OpenCelliD](https://opencellid.org) | cell locations: daily country files, or the API | CC BY-SA 4.0; free key; the API has a daily request limit, and each file can be downloaded twice a day |
| [OpenStreetMap](https://www.openstreetmap.org) (tiles, Nominatim, Overpass) | basemap, address search, masts (a weekly copy for the US) | ODbL; [usage policies](https://operations.osmfoundation.org/policies/) |
| [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles) | terrain profiles | open data; credit the sources ([list](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)): in the US, USGS 3DEP |
| [OpenTopoMap](https://opentopomap.org), [Esri World Imagery](https://www.esri.com), [CARTO](https://carto.com/basemaps) | alternative basemaps | per provider; credited on the map |
| [WMM2025](https://www.ncei.noaa.gov/products/world-magnetic-model) via `geomagnetism` | magnetic declination | public domain |
| [`mcc-mnc-list`](https://www.npmjs.com/package/mcc-mnc-list) | carrier names | MIT |
| [US Census Bureau gazetteer files](https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html) (2024) | offline place and ZIP code search | public domain |

The app keeps OpenCelliD responses in local storage for 7 days and spaces out Nominatim
requests, to stay within these services' fair-use limits. If you deploy it for heavy
use, run your own tile and geocoding servers or use a commercial provider.

## Project layout

```
src/
  app.tsx              app state, data loading, layout
  service-worker.js    opens the app with no signal (built to dist/sw.js)
  map/                 Leaflet map, tower icons, signal heatmap layer
  components/          sidebar panels, tower details, legend, compass, path profile,
                       offline panel
  hooks/               device-orientation (compass), terrain-aware ranking and
                       offline update hooks
  lib/                 geodesy, band tables, cell IDs, propagation model, filters,
                       orientation maths, magnetic declination, link analysis and
                       terrain diffraction, tower ranking, the copy of every tower on
                       the device, terrain of viewed places, saved areas, install, the
                       phone's features (browser APIs, or plugins in the apps)
  providers/           daily files, demo, OpenCelliD, CSV, OSM, geocoding, elevation,
                       offline place search
  state/               settings persistence and URL hash
public/places/         the offline place and ZIP code list
public/icons/          app icons
android/, ios/         the Android and iOS apps (Capacitor projects; capacitor.config.ts)
scripts/               daily cell and weekly mast downloads, tile and pack builders,
                       the service worker, place list and icon builders, operator-name
                       table
tests/unit/            Vitest unit tests
tests/e2e/             Playwright browser tests
tests/fakes/           stand-ins for OpenCelliD, the daily files, terrain and the
                       browser's cache storage
```
