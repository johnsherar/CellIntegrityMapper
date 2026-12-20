import { useEffect, useRef, useState } from 'preact/hooks';
import type { Observer, OfflineUpdates, SourceId } from '../types';
import { formatLatLon } from '../lib/geo';
import { AREA_RADII_KM, deleteArea, offlineSupported, planArea, saveArea, updateArea, type AreaPlan, type SavedArea, type SaveProgress } from '../lib/offline';
import { installState, onInstallChange, promptInstall, type InstallState } from '../lib/install';
import { fetchDailyManifest, type DailyManifest } from '../providers/daily';
import { fetchMastManifest, type MastManifest } from '../providers/osm';
import { nearestPlaceName } from '../providers/places';
import { useSavedAreas } from '../hooks/useOffline';
import { ANDROID_APK_URL, isNativeApp } from '../lib/platform';
import { Icon, Segmented } from './ui';

interface Props {
  observer: Observer;
  source: SourceId;
  policy: OfflineUpdates;
  /** Saved areas are being brought up to date in the background. */
  updating: boolean;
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

const day = (iso: string | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '?');
const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function failure(e: unknown): string {
  const err = e as Error;
  if (err?.name === 'QuotaExceededError') return 'Not enough storage on this device for this area. Try a smaller radius, or delete another area.';
  return err?.message || 'Saving failed.';
}

const INSTALL_TEXT: Record<Exclude<InstallState, 'prompt'>, string> = {
  app: 'This is the app: it opens without signal, and keeps saved areas in its own storage.',
  installed: 'Installed: it opens from your home screen, with or without signal.',
  ios: 'To install it on an iPhone or iPad, tap Share, then Add to Home Screen. Installed, it opens without signal and keeps its saved areas.',
  menu: "To install it, use your browser's menu: Install app, or Add to Home screen. It then opens without signal.",
  unsupported: 'This browser cannot keep the app for use without signal (it needs a secure https:// page and service workers).',
};

export function OfflinePanel(props: Props) {
  const areas = useSavedAreas();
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
  const [latest, setLatest] = useState<{ daily: DailyManifest | null; masts: MastManifest | null }>({ daily: null, masts: null });
  const [storage, setStorage] = useState<{ usage: number; quota: number; persisted: boolean } | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => onInstallChange(() => setInstall(installState())), []);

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
  }, [o.lat, o.lon, o.kind, o.label, radiusKm, supported]);
  // Until the plan for this place and radius is ready, show none (not the last one).
  const current = plan && plan.radiusKm === radiusKm && plan.center.lat === o.lat && plan.center.lon === o.lon ? plan : null;

  async function refreshStatus() {
    const [daily, masts] = await Promise.all([fetchDailyManifest().catch(() => null), fetchMastManifest().catch(() => null)]);
    setLatest({ daily, masts });
    const est = await navigator.storage?.estimate?.().catch(() => null);
    const persisted = (await navigator.storage?.persisted?.().catch(() => false)) ?? false;
    if (est) setStorage({ usage: est.usage ?? 0, quota: est.quota ?? 0, persisted });
  }
  useEffect(() => {
    if (supported) void refreshStatus();
  }, [supported, areas.length]);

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
    // Ask the browser to keep saved areas when storage runs low (installed apps usually may).
    await navigator.storage?.persist?.().catch(() => false);
    await run(null, (signal, onProgress) => saveArea(p, { signal, onProgress }));
  }

  if (!supported) return <p class="muted small">{INSTALL_TEXT.unsupported}</p>;

  const busy = progress !== null;
  const status = (a: SavedArea) => {
    if (a.missing) return { text: `${count(a.missing, 'file')} missing`, good: false };
    if (latest.daily && a.cells?.version !== latest.daily.version) return { text: `Newer cell data (${day(latest.daily.generated)})`, good: false };
    if (latest.masts && a.masts && a.masts.version !== latest.masts.version) return { text: 'Newer masts', good: false };
    return { text: 'Up to date', good: true };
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

      <div class="save-area">
        <h3>Save this area</h3>
        <p class="small">
          {current ? (
            <>
              Around <strong>{current.label}</strong>
            </>
          ) : (
            'Around your location'
          )}
          : the daily cell files, OpenStreetMap masts and terrain, so searches here work with no signal.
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
            {current.cells ? `${count(current.cells.count, 'cell')} in ${count(current.cells.tiles, 'tile')}` : 'no daily cell files on this site yet, so terrain and masts only'},{' '}
            {count(current.terrainTiles, 'terrain tile')}
            {current.masts ? `, ${count(current.masts.count, 'mast')}` : ''}.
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
            <span>Save for offline use</span>
          </button>
        )}
        {props.source !== 'daily' && current?.cells && (
          <p class="small hint">
            Saved areas hold the daily files.{' '}
            <button type="button" class="link" onClick={props.onUseDaily}>
              Use the daily files
            </button>{' '}
            as the data source to see their towers offline.
          </p>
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
                      <button type="button" class="btn" disabled={busy} onClick={() => void run(a.id, (signal, onProgress) => updateArea(a, { signal, onProgress }))}>
                        <Icon name="refresh" size={16} />
                        <span>Update</span>
                      </button>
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

      <div>
        <h3>Keep saved areas up to date</h3>
        <Segmented
          label="When to update saved areas"
          value={props.policy}
          options={[
            { value: 'daily', label: 'Daily', title: 'Fetch each new build of the daily files' },
            { value: 'weekly', label: 'Weekly', title: 'Fetch new files once they are a week newer' },
            { value: 'manual', label: 'When I ask', title: 'Only when you tap Update' },
          ]}
          onChange={props.onPolicy}
        />
        <p class="muted small">
          {props.updating ? (
            <>
              <span class="spinner" /> Updating saved areas…
            </>
          ) : props.policy === 'manual' ? (
            'Saved areas change only when you tap Update.'
          ) : (
            'Updates download while the app is open and has a connection, when the site has newer files.'
          )}
        </p>
      </div>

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

function Progress({ p, onStop }: { p: SaveProgress; onStop(): void }) {
  const pct = p.total ? Math.round((100 * p.done) / p.total) : 0;
  return (
    <div class="saving">
      <div class="progress" role="progressbar" aria-label="Saving for offline use" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${pct}%` }} />
      </div>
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
