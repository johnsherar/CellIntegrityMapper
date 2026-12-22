import { useEffect, useRef, useState } from 'preact/hooks';
import type { Observer, OfflineUpdates, SourceId } from '../types';
import { formatLatLon } from '../lib/geo';
import { AREA_RADII_KM, deleteArea, offlineSupported, planArea, saveArea, updateArea, type AreaPlan, type SavedArea, type SaveProgress } from '../lib/offline';
import { nationwide, siteOffer, updateNationwide, type Nationwide, type SiteOffer } from '../lib/nationwide';
import { clearViewedTerrain, MAX_VIEWED_BYTES } from '../lib/viewed-terrain';
import { installState, onInstallChange, promptInstall, type InstallState } from '../lib/install';
import { fetchDailyManifest, type DailyManifest } from '../providers/daily';
import { nearestPlaceName } from '../providers/places';
import { dataSaver, useNationwide, useSavedAreas, useViewedTerrain } from '../hooks/useOffline';
import { ANDROID_APK_URL, isNativeApp } from '../lib/platform';
import { Icon, Segmented } from './ui';

interface Props {
  observer: Observer;
  source: SourceId;
  policy: OfflineUpdates;
  onPolicy(p: OfflineUpdates): void;
  onShow(a: SavedArea): void;
  onUseDaily(): void;
}

export function formatBytes(n: number): string {
  if (n < 1e6) return `${Math.max(1, Math.round(n / 1e3))} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
  return `${(n / 1e9).toFixed(1)} GB`;
}

/** A name for an area around `o`: the place searched for, else the nearest town. */
async function areaName(o: Observer): Promise<string> {
  if (o.kind === 'search' && o.label) return o.label.split(',').slice(0, 2).join(',').trim();
  const near = await nearestPlaceName(o).catch(() => null);
  return near ? `Near ${near}` : formatLatLon(o);
}

const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '?');
const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function failure(e: unknown): string {
  const err = e as Error;
  if (err?.name === 'QuotaExceededError') return 'Not enough storage on this device for this area. Try a smaller radius, or delete another area.';
  return err?.message || 'Saving failed.';
}

const INSTALL_TEXT: Record<Exclude<InstallState, 'prompt'>, string> = {
  app: 'This is the app: it opens without signal, and keeps its data in its own storage.',
  installed: 'Installed: it opens from your home screen, with or without signal.',
  ios: 'To install it on an iPhone or iPad, tap Share, then Add to Home Screen. Installed, it opens without signal and keeps its data.',
  menu: "To install it, use your browser's menu: Install app, or Add to Home screen. It then opens without signal.",
  unsupported: 'This browser cannot keep the app for use without signal (it needs a secure https:// page and service workers).',
};

/** For the panel's heading: how far the first download is, then that the app is ready to go offline. */
export function OfflineBadge() {
  const { cells, progress } = useNationwide();
  if (progress && progress.total > 0) return <span class="badge">{Math.floor((100 * progress.done) / progress.total)}%</span>;
  if (cells?.complete) return <span class="badge ready">Ready</span>;
  return null;
}

export function OfflinePanel(props: Props) {
  const areas = useSavedAreas();
  const nation = useNationwide();
  const viewed = useViewedTerrain();
  const supported = offlineSupported();
  const [install, setInstall] = useState<InstallState>(installState);
  const android = /Android/i.test(navigator.userAgent);
  const [radiusKm, setRadiusKm] = useState(25);
  const [plan, setPlan] = useState<AreaPlan | null>(null);
  const [planErr, setPlanErr] = useState<string | null>(null);
  const [progress, setProgress] = useState<(SaveProgress & { id: string | null }) | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [daily, setDaily] = useState<DailyManifest | null>(null);
  const [storage, setStorage] = useState<{ usage: number; quota: number; persisted: boolean } | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => onInstallChange(() => setInstall(installState())), []);

  /** Every tower and mast is here, so an area adds terrain alone. */
  const all = nation.cells?.complete === true;
  const o = props.observer;
  useEffect(() => {
    if (!supported) return;
    let live = true;
    setPlan(null);
    setPlanErr(null);
    areaName(o)
      .then((name) => planArea({ lat: o.lat, lon: o.lon }, radiusKm, name))
      .then(
        (p) => live && setPlan(p),
        (e) => live && setPlanErr((e as Error).message),
      );
    return () => {
      live = false;
    };
  }, [o.lat, o.lon, o.kind, o.label, radiusKm, supported, all, nation.masts?.complete]);
  // Until the plan for this place and radius is ready, show none (not the last one).
  const current = plan && plan.radiusKm === radiusKm && plan.center.lat === o.lat && plan.center.lon === o.lon ? plan : null;

  async function refreshStatus() {
    if (!all) setDaily(await fetchDailyManifest().catch(() => null));
    const est = await navigator.storage?.estimate?.().catch(() => null);
    const persisted = (await navigator.storage?.persisted?.().catch(() => false)) ?? false;
    if (est) setStorage({ usage: est.usage ?? 0, quota: est.quota ?? 0, persisted });
  }
  useEffect(() => {
    if (supported) void refreshStatus();
  }, [supported, areas.length, all]);

  async function run(id: string | null, task: (signal: AbortSignal, onProgress: (p: SaveProgress) => void) => Promise<SavedArea>) {
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setErr(null);
    setMsg(null);
    setProgress({ id, done: 0, total: 1, bytes: 0 });
    try {
      const a = await task(ac.signal, (p) => setProgress({ id, ...p }));
      setMsg(
        `${id ? 'Updated' : 'Saved'} ${a.label}: ${formatBytes(a.bytes)}.` +
          (a.missing ? ` ${count(a.missing, 'file')} could not be downloaded; Update tries again.` : ''),
      );
    } catch (e) {
      setErr((e as Error).name === 'AbortError' ? 'Stopped. Nothing new was kept.' : failure(e));
    } finally {
      if (abort.current === ac) {
        abort.current = null;
        setProgress(null);
      }
      void refreshStatus();
    }
  }

  async function save() {
    const p = current;
    if (!p) return;
    // Ask the browser to keep the app's data when storage runs low (installed apps usually may).
    await navigator.storage?.persist?.().catch(() => false);
    await run(null, (signal, onProgress) => saveArea(p, { signal, onProgress }));
  }

  if (!supported) return <p class="muted small">{INSTALL_TEXT.unsupported}</p>;

  const busy = progress !== null;
  const status = (a: SavedArea) => {
    if (a.missing) return { text: `${count(a.missing, 'file')} missing`, good: false };
    if (!all && daily && a.cells?.version !== daily.version) return { text: `Newer cell data (${day(daily.generated)})`, good: false };
    return { text: all && !a.cells ? 'Terrain saved' : 'Up to date', good: true };
  };

  return (
    <div class="offline">
      <div class="install">
        {install === 'prompt' ? (
          <div class="row gap">
            <button type="button" class="btn primary" onClick={() => void promptInstall()}>
              <Icon name="download" size={18} />
              <span>Install app</span>
            </button>
            <span class="muted small">Opens like an app, without signal too.</span>
          </div>
        ) : (
          <p class={`small ${install === 'installed' || install === 'app' ? 'good' : 'muted'}`}>{INSTALL_TEXT[install]}</p>
        )}
        {android && install !== 'app' && (
          <p class="small">
            Or <a href={ANDROID_APK_URL}>download the Android app</a> (an APK file to install).
          </p>
        )}
      </div>

      <AllTowers nation={nation} policy={props.policy} near={o} onPolicy={props.onPolicy} />
      {props.source !== 'daily' && all && (
        <p class="small hint">
          These are the daily files.{' '}
          <button type="button" class="link" onClick={props.onUseDaily}>
            Use the daily files
          </button>{' '}
          as the data source to see them.
        </p>
      )}

      <Terrain kept={viewed} />

      <div class="save-area">
        <h3>Save an area ahead of time</h3>
        <p class="small">
          {current ? (
            <>
              Around <strong>{current.label}</strong>
            </>
          ) : (
            'Around your location'
          )}
          {all
            ? ': its terrain, for a place you have not viewed yet. Its towers are on this device already.'
            : ': its towers, OpenStreetMap masts and terrain, so searches here work with no signal.'}
        </p>
        <Segmented
          label="Radius of the area to save"
          value={String(radiusKm)}
          options={AREA_RADII_KM.map((k) => ({ value: String(k), label: `${k} km` }))}
          onChange={(v) => setRadiusKm(Number(v))}
        />
        {current ? (
          <p class="muted small">
            About {formatBytes(current.estimate)}:{' '}
            {[
              current.cells && `${count(current.cells.count, 'cell')} in ${count(current.cells.tiles, 'tile')}`,
              count(current.terrainTiles, 'terrain tile'),
              current.masts && count(current.masts.count, 'mast'),
            ]
              .filter(Boolean)
              .join(', ')}
            .
          </p>
        ) : planErr ? (
          <p class="error small">{planErr}</p>
        ) : (
          <p class="muted small">
            <span class="spinner" /> Working out what to save…
          </p>
        )}
        {progress && progress.id === null ? (
          <Progress p={progress} onStop={() => abort.current?.abort()} />
        ) : (
          <button type="button" class="btn primary" disabled={!current || busy} onClick={() => void save()}>
            <Icon name="download" size={18} />
            <span>Save this area</span>
          </button>
        )}
        {msg && <p class="small good">{msg}</p>}
        {err && <p class="small error">{err}</p>}
      </div>

      {areas.length > 0 && (
        <div>
          <h3>Saved areas</h3>
          <ul class="area-list">
            {areas.map((a) => {
              const s = status(a);
              return (
                <li class="area" key={a.id}>
                  <div class="area-title">{a.label}</div>
                  <div class="muted small">
                    {a.radiusKm} km · {formatBytes(a.bytes)}
                    {a.cells ? ` · cells from ${day(a.cells.date)}` : ''}
                    {a.masts ? ` · masts from ${day(a.masts.date)}` : ''}
                    {!a.cells && !a.masts ? ` · ${count(a.terrainTiles, 'terrain tile')}` : ''}
                  </div>
                  <div class={`small ${s.good ? 'good' : 'muted'}`}>{s.text}</div>
                  {progress && progress.id === a.id ? (
                    <Progress p={progress} onStop={() => abort.current?.abort()} />
                  ) : (
                    <div class="row gap-s wrap">
                      <button type="button" class="btn" onClick={() => props.onShow(a)}>
                        <Icon name="pin" size={16} />
                        <span>Show</span>
                      </button>
                      {/* Terrain never changes: once it is all here, there is nothing to update. */}
                      {(!all || a.cells || a.missing > 0) && (
                        <button type="button" class="btn" disabled={busy} onClick={() => void run(a.id, (signal, onProgress) => updateArea(a, { signal, onProgress }))}>
                          <Icon name="refresh" size={16} />
                          <span>Update</span>
                        </button>
                      )}
                      {confirmDelete === a.id ? (
                        <button
                          type="button"
                          class="btn danger"
                          onClick={() => {
                            setConfirmDelete(null);
                            void deleteArea(a.id).then(refreshStatus);
                          }}
                        >
                          <Icon name="trash" size={16} />
                          <span>Delete {a.label}?</span>
                        </button>
                      ) : (
                        <button type="button" class="btn" disabled={busy} onClick={() => setConfirmDelete(a.id)}>
                          <Icon name="trash" size={16} />
                          <span>Delete</span>
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <p class="muted small">
        Offline, the map's streets and imagery are not shown, but towers, coverage, terrain, place search and the compass work.
        {storage && storage.quota > 0 && ` This device keeps ${formatBytes(storage.usage)} for the app, of ${formatBytes(storage.quota)} it allows.`}
        {storage &&
          !isNativeApp() &&
          (storage.persisted ? ' The browser keeps it until you delete it.' : ' The browser may clear it if storage runs low; installing the app makes that less likely.')}
      </p>
    </div>
  );
}

/** The copy of every tower and mast: how it stands, and when it updates. */
function AllTowers({ nation, policy, near, onPolicy }: { nation: Nationwide; policy: OfflineUpdates; near: Observer; onPolicy(p: OfflineUpdates): void }) {
  const { cells, masts, progress } = nation;
  /** What the site has that this device does not: null when it cannot be reached, undefined until asked. */
  const [offer, setOffer] = useState<SiteOffer | null>();
  const [asked, setAsked] = useState<'asking' | 'current' | 'updated' | null>(null);
  const complete = cells?.complete === true;

  useEffect(() => {
    if (!nation.known || progress) return;
    let live = true;
    void siteOffer().then((v) => live && setOffer(v));
    return () => {
      live = false;
    };
  }, [nation.known, cells?.version, masts?.version, complete, !progress]);

  async function updateNow() {
    setAsked('asking');
    const before = nationwide();
    const ok = await updateNationwide('now', { near });
    const after = nationwide();
    const same = before.cells?.version === after.cells?.version && before.masts?.version === after.masts?.version;
    setAsked(ok && before.cells?.complete ? (same ? 'current' : 'updated') : null);
  }

  if (!nation.known) return null;
  // A site with no cells to keep, or not known to have any yet.
  if (!cells && (offer === undefined || offer?.cells === false)) return null;

  const where = nation.label || 'the area this site covers';
  const size = offer?.bytes ? ` (${formatBytes(offer.bytes)})` : '';
  const mastBytes = masts?.bytes ?? 0;
  /** What an update fetches at most: the site has new cells every day, new masts every week. */
  const perUpdate = cells ? cells.bytes + (policy === 'weekly' ? mastBytes : 0) : 0;
  return (
    <div class="all-towers">
      <h3>All towers</h3>
      {progress ? (
        <>
          <p class="small">
            {complete ? 'Updating the tower data on this device.' : `Downloading all the tower data for ${where}, so that searches work anywhere there with no signal.`}
          </p>
          <div class="saving">
            <Bar label="Downloading all towers" done={progress.done} total={progress.total} />
            <span class="muted small">
              {formatBytes(Math.min(progress.done, progress.total))} of {formatBytes(progress.total)}
            </span>
          </div>
        </>
      ) : (
        <>
          {complete ? (
            <p class="small">
              <span class="good">All the tower data for {where} is on this device.</span> Searches anywhere there work with no signal.
              <span class="muted block">
                {count(cells.count, 'cell')} from {day(cells.date)}
                {masts?.complete ? ` and ${count(masts.count, 'mast')} from ${day(masts.date)}` : ''}, {formatBytes(cells.bytes + (masts?.complete ? mastBytes : 0))}.
              </span>
            </p>
          ) : (
            <p class="small">
              {cells ? `Part of the tower data for ${where} is on this device, the nearest first.` : `The tower data for ${where} is not on this device yet.`}{' '}
              {policy === 'manual'
                ? 'Once all of it is, searches work anywhere there with no signal.'
                : dataSaver()
                  ? 'Data Saver is on, so the app waits for you to ask.'
                  : 'The app downloads it by itself when there is a connection.'}
            </p>
          )}
          {nation.error && <p class="small error">{nation.error}</p>}
          <button type="button" class={`btn ${complete ? '' : 'primary'}`} disabled={asked === 'asking'} onClick={() => void updateNow()}>
            {asked === 'asking' ? <span class="spinner" /> : <Icon name={complete ? 'refresh' : 'download'} size={16} />}
            <span>{complete ? 'Update now' : `Download all towers${size}`}</span>
          </button>
          {complete && asked !== 'asking' && (
            <p class="small muted" aria-live="polite">
              {offer?.bytes ? `Newer data, from ${day(offer.date)}, is ready${size}.` : asked === 'current' ? 'This is the newest data.' : asked === 'updated' ? 'Updated.' : ''}
            </p>
          )}
        </>
      )}
      <Segmented
        label="When to update the towers"
        value={policy}
        options={[
          { value: 'daily', label: 'Daily', title: "Fetch each day's new cell data" },
          { value: 'weekly', label: 'Weekly', title: 'Fetch new data once it is a week newer' },
          { value: 'manual', label: 'When I ask', title: 'Only when you tap Update now' },
        ]}
        onChange={onPolicy}
      />
      <p class="muted small">
        {policy === 'manual'
          ? 'Nothing is downloaded until you ask.'
          : `Updates ${policy} while the app is open and has a connection${perUpdate ? `, up to ${formatBytes(perUpdate)} each time` : ''}.`}
      </p>
    </div>
  );
}

/** The terrain kept because the user looked at the place. */
function Terrain({ kept }: { kept: { tiles: number; bytes: number } }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div>
      <h3>Terrain</h3>
      <p class="small">
        Terrain lets the app allow for hills between you and a tower. The whole country's would take about 4 GB, so the app keeps it only for the
        places you view:{' '}
        {kept.tiles > 0 ? `${formatBytes(kept.bytes)} so far. Past ${formatBytes(MAX_VIEWED_BYTES)}, the places unused for longest make room.` : 'none so far.'}
      </p>
      {kept.tiles > 0 &&
        (confirm ? (
          <button
            type="button"
            class="btn danger"
            onClick={() => {
              setConfirm(false);
              void clearViewedTerrain();
            }}
          >
            <Icon name="trash" size={16} />
            <span>Clear {formatBytes(kept.bytes)} of terrain?</span>
          </button>
        ) : (
          <button type="button" class="btn" onClick={() => setConfirm(true)}>
            <Icon name="trash" size={16} />
            <span>Clear</span>
          </button>
        ))}
    </div>
  );
}

function Bar({ label, done, total }: { label: string; done: number; total: number }) {
  const pct = total ? Math.min(100, Math.round((100 * done) / total)) : 0;
  return (
    <div class="progress" role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

function Progress({ p, onStop }: { p: SaveProgress; onStop(): void }) {
  return (
    <div class="saving">
      <Bar label="Saving for offline use" done={p.done} total={p.total} />
      <div class="row gap">
        <span class="muted small grow">
          {p.done} of {p.total} files · {formatBytes(p.bytes)}
        </span>
        <button type="button" class="btn" onClick={onStop}>
          Stop
        </button>
      </div>
    </div>
  );
}
