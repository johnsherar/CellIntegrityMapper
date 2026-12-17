import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Cell, ColorBy, Observer, Settings, Target, Tower } from '../types';
import { angleDiff, bearingDeg, cardinal, distanceM, formatBearing, formatDistance, norm360 } from '../lib/geo';
import { declinationDeg, formatDeclination, trueToMagnetic } from '../lib/magnetic';
import { DEFAULT_TOWER_HEIGHT_M, elevationAngleDeg, estimateSignal } from '../lib/propagation';
import { analyzeLink, LINK_STATUS_SHORT, LINK_STATUS_TEXT } from '../lib/link';
import { formatFreq, GENERATION_LABEL, generationOf } from '../lib/bands';
import { cellColor, cellColorLabel, ramp } from '../lib/colors';
import { terrainProfile, type ProfileSample } from '../providers/elevation';
import { useDeviceHeading, type SensorStatus } from '../hooks/useDeviceHeading';
import type { TerrainPhase } from '../hooks/useTerrainRanking';
import { AudioGuide } from '../lib/audioGuide';
import type { AimMode } from '../lib/orientation';
import { Field, Icon, NumberInput, Segmented, SignalBars } from './ui';
import { PathProfile } from './PathProfile';
import { SignalRose } from './SignalRose';
import { bySignal, cellTerrain, type RankedTower } from '../lib/ranking';

export type CompassView = 'aim' | 'all';

interface Props {
  observer: Observer;
  target: Target;
  tower: Tower | null;
  settings: Settings;
  /** Towers with terrain-aware signal estimates, nearest first. */
  ranked: RankedTower[];
  bestId: string | null;
  initialView: CompassView;
  colorBy: ColorBy;
  slots: Map<string, number>;
  terrainPhase: TerrainPhase;
  onChangeSettings(patch: Partial<Settings>): void;
  onRetarget(towerId: string): void;
  onObserverUpdate(o: Observer): void;
  onClose(): void;
}

/** Towers within this many degrees of the heading count as "ahead" on the signal compass. */
const AHEAD_DEG = 15;
const ROSE_MAX = 24;

const SENSOR_TEXT: Record<SensorStatus, string> = {
  off: 'Compass sensor is off.',
  starting: 'Waiting for the compass sensor…',
  active: 'Live compass.',
  'no-compass': 'This device reports tilt but not compass heading. Use a handheld compass with the magnetic bearing.',
  denied: 'Motion-sensor permission was denied. Allow it in your browser settings and try again.',
  unsupported: 'No orientation sensor found (desktop browser?). Use the slider or a handheld compass.',
  insecure: 'Sensors need a secure (https://) page. Open the app over HTTPS.',
};

export function Compass(p: Props) {
  const { observer, target, settings } = p;
  const [aimMode, setAimMode] = useState<AimMode | 'auto'>('auto');
  const [reference, setReference] = useState<'magnetic' | 'true'>('magnetic');
  const [manualHeading, setManualHeading] = useState(0);
  const [audioOn, setAudioOn] = useState(false);
  const [vibrateOn, setVibrateOn] = useState(true);
  const [followGps, setFollowGps] = useState(false);
  const [cellId, setCellId] = useState<string | null>(null);
  const [view, setView] = useState<CompassView>(p.initialView);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [profile, setProfile] = useState<ProfileSample[] | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const sensor = useDeviceHeading(aimMode);
  const audio = useRef(new AudioGuide());
  const wasAligned = useRef(false);

  const dist = distanceM(observer, target);
  const bearingTrue = bearingDeg(observer, target);
  const declination = useMemo(() => declinationDeg(observer), [observer.lat.toFixed(2), observer.lon.toFixed(2)]);
  const bearingMag = trueToMagnetic(bearingTrue, declination);

  // Terrain profile from the observer to the target (cached from the tower ranking when possible).
  useEffect(() => {
    const ac = new AbortController();
    setProfileErr(null);
    setProfileLoading(true);
    terrainProfile(observer, target, undefined, ac.signal)
      .then(setProfile)
      .catch((e) => {
        if ((e as Error).name !== 'AbortError') {
          setProfile(null);
          setProfileErr('Terrain data unavailable; tilt assumes flat ground.');
        }
      })
      .finally(() => setProfileLoading(false));
    return () => ac.abort();
  }, [observer.lat, observer.lon, target.lat, target.lon]);

  // Cells on the target, strongest first (terrain included), for choosing which antenna/frequency to plan for.
  const cells = useMemo(() => {
    if (!p.tower) return [];
    return p.tower.cells
      .map((c) => {
        const terrain = profile ? cellTerrain(profile, c, p.tower!, settings.rxHeightM) : undefined;
        return { c, est: estimateSignal(c, p.tower!, observer, settings.environment, settings.rxGainDbi, terrain?.lossDb ?? 0) };
      })
      .sort((a, b) => b.est.quality - a.est.quality || b.est.dbm - a.est.dbm);
  }, [p.tower, observer, settings.environment, settings.rxGainDbi, settings.rxHeightM, profile]);
  const chosen: Cell | undefined = cells.find((x) => x.c.id === cellId)?.c ?? cells[0]?.c;
  const freq = chosen?.freqMHz ?? target.freqMHz ?? 1900;
  const txHeight = chosen?.heightM ?? target.heightM ?? p.tower?.heightM ?? DEFAULT_TOWER_HEIGHT_M;
  const link = useMemo(
    () => (profile ? analyzeLink(profile, settings.rxHeightM, txHeight, freq) : null),
    [profile, settings.rxHeightM, txHeight, freq],
  );

  const elevation = link ? link.elevationDeg : elevationAngleDeg(settings.rxHeightM, txHeight, dist);

  // Heading in degrees true.
  const live = sensor.state.status === 'active' && sensor.state.heading !== null;
  const headingTrue = live
    ? norm360(sensor.state.heading! + (reference === 'magnetic' ? declination : 0))
    : manualHeading;
  const delta = angleDiff(headingTrue, bearingTrue);
  const aligned = Math.abs(delta) <= settings.alignToleranceDeg;
  const pitch = sensor.state.pitch;
  const tiltDelta = pitch !== null ? elevation - pitch : null;

  // Feedback: audio + vibration.
  useEffect(() => {
    audio.current.update(delta, aligned);
    if (aligned && !wasAligned.current && vibrateOn && live) navigator.vibrate?.(60);
    wasAligned.current = aligned;
  }, [delta, aligned, vibrateOn, live]);
  useEffect(() => () => audio.current.stop(), []);

  // Keep the screen awake while aiming.
  useEffect(() => {
    let lock: { release(): Promise<void> } | null = null;
    const nav = navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } };
    nav.wakeLock
      ?.request('screen')
      .then((l) => (lock = l))
      .catch(() => {});
    return () => {
      lock?.release().catch(() => {});
    };
  }, []);

  // Optional live GPS for the observer (e.g. walking to the install spot).
  useEffect(() => {
    if (!followGps || !navigator.geolocation) return;
    const id = navigator.geolocation.watchPosition(
      (pos) =>
        p.onObserverUpdate({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracyM: pos.coords.accuracy,
          kind: 'gps',
          label: 'My location (live)',
        }),
      () => setFollowGps(false),
      { enableHighAccuracy: true, maximumAge: 2000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [followGps]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && p.onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggleAudio = () => {
    if (audio.current.running) {
      audio.current.stop();
      setAudioOn(false);
    } else {
      audio.current.start();
      setAudioOn(true);
    }
  };

  const nearby = p.ranked.slice(0, 12);

  // ---- signal compass (all towers) ---------------------------------------------
  const roseTowers = useMemo(() => bySignal(p.ranked).slice(0, ROSE_MAX), [p.ranked]);
  const uiDark = useMemo(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false, []);
  const colorFor = (r: RankedTower) => (r.best ? cellColor(r.best.cell, p.colorBy, p.slots, uiDark) : ramp(uiDark).other);
  const focus = roseTowers.find((r) => r.tower.id === (focusId ?? p.bestId)) ?? roseTowers[0] ?? null;
  const bestR = roseTowers.find((r) => r.tower.id === p.bestId) ?? null;
  const bestRel = bestR ? angleDiff(headingTrue, bestR.bearing) : 0;
  const roseLegend = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of roseTowers) if (r.best) m.set(colorFor(r), cellColorLabel(r.best.cell, p.colorBy, p.slots));
    return [...m.entries()];
  }, [roseTowers, p.colorBy, p.slots]);
  const aimAt = (id: string) => {
    p.onRetarget(id);
    setView('aim');
  };
  const relText = (bearing: number) => {
    const rel = angleDiff(headingTrue, bearing);
    return Math.abs(rel) <= AHEAD_DEG ? 'ahead' : `${Math.abs(rel).toFixed(0)}° to your ${rel > 0 ? 'right' : 'left'}`;
  };

  const sensorBlock = (withAudio: boolean) => (
    <>
      <div class="sensor-controls">
        {sensor.state.status === 'off' || sensor.state.status === 'denied' || sensor.state.status === 'unsupported' ? (
          <button type="button" class="btn primary" onClick={() => sensor.start()}>
            <Icon name="compass" size={18} /> Start live compass
          </button>
        ) : (
          <button type="button" class="btn" onClick={() => sensor.stop()}>
            Stop sensor
          </button>
        )}
        {withAudio && (
          <button type="button" class={`btn ${audioOn ? 'active' : ''}`} onClick={toggleAudio} aria-pressed={audioOn}>
            <Icon name={audioOn ? 'sound' : 'mute'} size={18} /> Audio guide
          </button>
        )}
      </div>
      <p class="small muted center" aria-live="polite">
        {SENSOR_TEXT[sensor.state.status]}
        {live && sensor.state.accuracy !== null && sensor.state.accuracy >= 0 && ` Accuracy ±${Math.round(sensor.state.accuracy)}°.`}
        {live && ' Wave the phone in a figure-8 if the heading drifts; keep it away from metal.'}
      </p>
      {!live && (
        <label class="field">
          <span class="field-label">Simulated heading (no sensor): {Math.round(manualHeading)}°</span>
          <input
            type="range"
            min={0}
            max={359}
            value={manualHeading}
            onInput={(e) => setManualHeading(Number((e.target as HTMLInputElement).value))}
          />
        </label>
      )}
    </>
  );

  const settingsBlock = (
    <details class="compass-settings">
      <summary>Compass settings</summary>
      <Field label="Aim with">
        <Segmented<AimMode | 'auto'>
          label="Aim with"
          value={aimMode}
          onChange={setAimMode}
          options={[
            { value: 'auto', label: 'Auto' },
            { value: 'top', label: 'Top edge', title: 'Lay the phone flat along the antenna boom, top edge toward the front' },
            { value: 'camera', label: 'Camera', title: 'Hold the phone upright, camera facing the target' },
          ]}
        />
      </Field>
      <Field label="Sensor north" hint="Phones normally report magnetic north; choose True only if yours already corrects for declination.">
        <Segmented<'magnetic' | 'true'>
          label="Sensor north"
          value={reference}
          onChange={setReference}
          options={[
            { value: 'magnetic', label: 'Magnetic' },
            { value: 'true', label: 'True' },
          ]}
        />
      </Field>
      <div class="row gap">
        <Field label="Tolerance">
          <NumberInput
            value={settings.alignToleranceDeg}
            min={0.5}
            max={30}
            step={0.5}
            suffix="°"
            onChange={(v) => p.onChangeSettings({ alignToleranceDeg: v })}
          />
        </Field>
        <Field label="Your antenna height">
          <NumberInput value={settings.rxHeightM} min={0} max={200} step={0.5} suffix="m" onChange={(v) => p.onChangeSettings({ rxHeightM: v })} />
        </Field>
        <Field label="Antenna gain">
          <NumberInput value={settings.rxGainDbi} min={-5} max={30} step={0.5} suffix="dBi" onChange={(v) => p.onChangeSettings({ rxGainDbi: v })} />
        </Field>
      </div>
      <label class="check">
        <input type="checkbox" checked={vibrateOn} onChange={(e) => setVibrateOn((e.target as HTMLInputElement).checked)} />
        <span>Vibrate when on target</span>
      </label>
      <label class="check">
        <input type="checkbox" checked={followGps} onChange={(e) => setFollowGps((e.target as HTMLInputElement).checked)} />
        <span>Follow my GPS position</span>
      </label>
    </details>
  );

  return (
    <div class="compass-overlay" role="dialog" aria-modal="true" aria-label={view === 'aim' ? 'Antenna aiming compass' : 'Signal compass'}>
      <div class="compass">
        <header class="compass-head">
          <div class="grow">
            {view === 'aim' ? (
              <>
                <h2>Aim at {target.label}</h2>
                <p class="muted small">
                  {formatDistance(dist)} away
                  {p.tower?.positionEstimated && !p.tower.positionOverridden ? ` · position estimated ±${p.tower.positionAccuracyM ?? '?'} m` : ''}
                </p>
              </>
            ) : (
              <>
                <h2>Signal compass</h2>
                <p class="muted small">
                  {roseTowers.length} strongest of {p.ranked.length} nearby towers · longer spoke = stronger modeled signal
                </p>
              </>
            )}
          </div>
          <button type="button" class="btn icon-btn ghost" onClick={p.onClose} aria-label="Close compass">
            <Icon name="close" />
          </button>
        </header>
        <div class="compass-tabs">
          <Segmented<CompassView>
            label="Compass view"
            value={view}
            onChange={setView}
            options={[
              { value: 'aim', label: 'Aim at one tower' },
              { value: 'all', label: 'All towers' },
            ]}
          />
        </div>

        {view === 'all' ? (
          <div class="compass-grid">
            <div class="compass-left">
              <SignalRose
                towers={roseTowers}
                heading={headingTrue}
                bestId={p.bestId}
                focusId={focus?.tower.id ?? null}
                aheadDeg={AHEAD_DEG}
                colorFor={colorFor}
                onFocus={setFocusId}
              />
              <div class="turn" aria-live="polite">
                {bestR ? (
                  Math.abs(bestRel) <= AHEAD_DEG ? (
                    <>
                      <span class="turn-big">Strongest tower ahead</span>
                      <span class="muted small">heading {formatBearing(headingTrue)} true</span>
                    </>
                  ) : (
                    <>
                      <span class="turn-big">
                        Strongest: turn {bestRel > 0 ? 'right' : 'left'} {Math.abs(bestRel).toFixed(0)}°
                      </span>
                      <span class="muted small">heading {formatBearing(headingTrue)} true</span>
                    </>
                  )
                ) : (
                  <span class="turn-big">No towers</span>
                )}
              </div>
              {sensorBlock(false)}
            </div>

            <div class="compass-right">
              <p class="rose-legend small">
                {roseLegend.map(([color, label]) => (
                  <span>
                    <i class="sw" style={{ background: color }} />
                    {label}
                  </span>
                ))}
                <span>
                  <Icon name="star" size={13} /> strongest
                </span>
                <span>
                  <svg width="22" height="8" aria-hidden="true">
                    <line x1="1" y1="4" x2="21" y2="4" stroke="currentColor" stroke-width="2" stroke-dasharray="4 3" />
                  </svg>
                  terrain in the way
                </span>
                <span>rings: 1 to 4 bars, outer ring strongest</span>
              </p>
              {p.terrainPhase === 'checking' && (
                <p class="loading small">
                  <span class="spinner" /> Checking terrain to the strongest towers…
                </p>
              )}
              {p.terrainPhase === 'unavailable' && <p class="note small">Terrain data unavailable, so signal estimates ignore hills.</p>}

              {focus && (
                <div class="rose-card">
                  {focus.tower.id === p.bestId && (
                    <span class="tr-best">
                      <Icon name="star" size={14} /> Strongest signal
                    </span>
                  )}
                  <strong class="rose-card-title">
                    {focus.tower.name ?? [...new Set(focus.tower.cells.map((c) => c.carrier))].join(' · ')}
                  </strong>
                  {focus.tower.name && <span class="muted small">{[...new Set(focus.tower.cells.map((c) => c.carrier))].join(', ')}</span>}
                  {focus.best && (
                    <span class="rose-card-signal">
                      <SignalBars bars={focus.best.est.bars} />
                      <strong>≈{Math.round(focus.best.est.dbm)} dBm</strong>
                      <span class="muted small">
                        {focus.best.est.metric} · {GENERATION_LABEL[generationOf(focus.best.cell.tech)]} {focus.best.cell.band ?? ''}
                        {focus.best.cell.freqMHz ? ` · ${formatFreq(focus.best.cell.freqMHz)}` : ''}
                      </span>
                    </span>
                  )}
                  <span class="small">
                    {formatDistance(focus.distanceM)} · {formatBearing(focus.bearing)} true ·{' '}
                    {trueToMagnetic(focus.bearing, declination).toFixed(0)}° magnetic · {relText(focus.bearing)}
                  </span>
                  {focus.terrain ? (
                    <span class={`rose-terrain small ${focus.terrain.status}`}>
                      <i class="dot" aria-hidden="true" />
                      {LINK_STATUS_TEXT[focus.terrain.status]}
                      {focus.terrain.lossDb >= 1 ? `, about ${Math.round(focus.terrain.lossDb)} dB of terrain loss` : ''}
                    </span>
                  ) : (
                    <span class="rose-terrain small muted">Terrain not checked for this tower</span>
                  )}
                  <button type="button" class="btn primary" onClick={() => aimAt(focus.tower.id)}>
                    <Icon name="compass" size={18} /> Aim antenna at this tower
                  </button>
                </div>
              )}

              <h3>Nearby towers by signal</h3>
              <ol class="rose-list" aria-label="Nearby towers, strongest signal first">
                {roseTowers.map((r) => {
                  const id = r.tower.id;
                  const carriers = [...new Set(r.tower.cells.map((c) => c.carrier))].join(', ');
                  return (
                    <li class={`${id === focus?.tower.id ? 'focus' : ''}`}>
                      <button type="button" class="rose-row" onClick={() => setFocusId(id)} aria-pressed={id === focus?.tower.id}>
                        <i class="sw" style={{ background: colorFor(r) }} />
                        <span class="rr-main">
                          <span class="rr-name">
                            {id === p.bestId && <Icon name="star" size={13} title="Strongest signal" />} {carriers}
                          </span>
                          <span class="muted small">
                            {r.best ? `${GENERATION_LABEL[generationOf(r.best.cell.tech)]} ${r.best.cell.band ?? ''} · ` : ''}
                            {formatDistance(r.distanceM)} · {formatBearing(r.bearing)}
                            {r.terrain && r.terrain.status !== 'clear' ? ` · ${LINK_STATUS_SHORT[r.terrain.status]}` : ''}
                          </span>
                        </span>
                        {r.best && (
                          <span class="rr-side">
                            <SignalBars bars={r.best.est.bars} />
                            <span class="small">{Math.round(r.best.est.dbm)} dBm</span>
                          </span>
                        )}
                      </button>
                      <button type="button" class="btn icon-btn ghost rr-aim" onClick={() => aimAt(id)} aria-label={`Aim at ${carriers}, ${formatDistance(r.distanceM)} ${cardinal(r.bearing)}`}>
                        <Icon name="compass" size={18} />
                      </button>
                    </li>
                  );
                })}
              </ol>
              {p.ranked.length > roseTowers.length && (
                <p class="muted small">
                  Showing the {roseTowers.length} strongest of {p.ranked.length} towers. Filters in the sidebar narrow the list.
                </p>
              )}
              {settingsBlock}
            </div>
          </div>
        ) : (
          <div class="compass-grid">
            <div class="compass-left">
              <Dial heading={headingTrue} bearing={bearingTrue} tolerance={settings.alignToleranceDeg} aligned={aligned} />
              <div class={`turn ${aligned ? 'aligned' : ''}`} aria-live="polite">
                {aligned ? (
                  <>
                    <span class="turn-big">On target</span>
                    <span class="muted small">within ±{settings.alignToleranceDeg}°</span>
                  </>
                ) : (
                  <>
                    <span class="turn-big">
                      Turn {delta > 0 ? 'right' : 'left'} {Math.abs(delta).toFixed(0)}°
                    </span>
                    <span class="muted small">heading {formatBearing(headingTrue)} true</span>
                  </>
                )}
              </div>

              <TiltGauge elevation={elevation} pitch={pitch} />
              <p class="small center">
                {tiltDelta === null ? (
                  <>
                    Set antenna elevation to <strong>{fmtSigned(elevation)}</strong>
                  </>
                ) : Math.abs(tiltDelta) <= 1 ? (
                  <strong class="good">Elevation on target ({fmtSigned(elevation)})</strong>
                ) : (
                  <>
                    Tilt <strong>{tiltDelta > 0 ? 'up' : 'down'} {Math.abs(tiltDelta).toFixed(1)}°</strong> (target {fmtSigned(elevation)})
                  </>
                )}
              </p>

              {sensorBlock(true)}
            </div>

            <div class="compass-right">
              <div class="readouts">
                <div class="readout">
                  <span class="label">Bearing (true)</span>
                  <span class="value">{bearingTrue.toFixed(1)}°</span>
                  <span class="muted small">{cardinal(bearingTrue)}</span>
                </div>
                <div class="readout">
                  <span class="label">Magnetic compass</span>
                  <span class="value">{bearingMag.toFixed(1)}°</span>
                  <span class="muted small">declination {formatDeclination(declination)}</span>
                </div>
                <div class="readout">
                  <span class="label">Elevation</span>
                  <span class="value">{fmtSigned(elevation)}</span>
                  <span class="muted small">{link ? 'from terrain' : 'flat ground'}</span>
                </div>
                <div class="readout">
                  <span class="label">Distance</span>
                  <span class="value">{formatDistance(dist)}</span>
                  <span class="muted small">tower {txHeight} m · you {settings.rxHeightM} m</span>
                </div>
              </div>
              <p class="hint">
                With a handheld compass, point the antenna at <strong>{bearingMag.toFixed(0)}° magnetic</strong>. Polarisation: most
                LTE/5G sectors are cross-polarised (±45°), so a dual-polarised or slant-mounted antenna works best.
              </p>

              <h3>Path to tower</h3>
              {profileLoading && !link && (
                <p class="loading small">
                  <span class="spinner" /> Loading terrain…
                </p>
              )}
              {profileErr && <p class="note small">{profileErr}</p>}
              {link && (
                <>
                  <p class={`link-status ${link.status}`}>
                    <span class="dot" aria-hidden="true" />
                    <strong>{LINK_STATUS_TEXT[link.status]}</strong>
                    {link.status !== 'clear' && (
                      <span class="muted small">
                        {' '}
                        · worst point {formatDistance(link.worstAtM)} from you,{' '}
                        {link.worstClearanceM < 0
                          ? `${Math.abs(Math.round(link.worstClearanceM))} m above the line`
                          : `${Math.round(link.worstFresnelRatio * 100)}% Fresnel clearance`}
                      </span>
                    )}
                  </p>
                  <PathProfile link={link} rxLabel={`You +${settings.rxHeightM} m`} txLabel={`Tower +${txHeight} m`} />
                  <p class="hint">
                    Terrain from a 90 m surface model at {formatFreq(freq)}: hills and large forests or city blocks show up, single
                    buildings and trees do not. Raise your antenna if the line of sight is blocked.
                  </p>
                </>
              )}

              {cells.length > 0 && (
                <>
                  <h3>Antennas on this tower</h3>
                  <ul class="cells compact">
                    {cells.slice(0, 8).map(({ c, est }) => (
                      <li class={`cell ${chosen?.id === c.id ? 'chosen' : ''}`}>
                        <button type="button" class="cell-pick" onClick={() => setCellId(c.id)} aria-pressed={chosen?.id === c.id}>
                          <div class="cell-main">
                            <div class="cell-title">
                              <strong>{GENERATION_LABEL[generationOf(c.tech)]}</strong> {c.band ?? ''} {c.freqMHz ? `· ${formatFreq(c.freqMHz)}` : ''}{' '}
                              <span class="muted">· {c.carrier}</span>
                            </div>
                            <div class="muted small">
                              {typeof c.azimuth === 'number'
                                ? est.inMainLobe
                                  ? `Sector faces you (az ${Math.round(c.azimuth)}°)`
                                  : `Sector points ${Math.round(est.offAxisDeg ?? 0)}° away from you (az ${Math.round(c.azimuth)}°)`
                                : 'Omni / direction unknown'}
                            </div>
                          </div>
                          <div class="cell-side">
                            <SignalBars bars={est.bars} />
                            <span class="small">≈{Math.round(est.dbm)} dBm</span>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                  <p class="hint">Estimates include your antenna gain ({settings.rxGainDbi} dBi). Tap an antenna to plan the path for its frequency.</p>
                </>
              )}

              {nearby.length > 1 && (
                <Field label="Switch target">
                  <select value={target.towerId ?? ''} onChange={(e) => p.onRetarget((e.target as HTMLSelectElement).value)}>
                    {!target.towerId && <option value="">{target.label}</option>}
                    {nearby.map((r) => (
                      <option value={r.tower.id}>
                        {formatDistance(r.distanceM)} {cardinal(r.bearing)} · {[...new Set(r.tower.cells.map((c) => c.carrier))].join(', ')}
                        {r.tower.id === p.bestId ? ' ★ best' : ''}
                      </option>
                    ))}
                  </select>
                </Field>
              )}

              {settingsBlock}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function fmtSigned(v: number): string {
  return `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}°`;
}

/** Compass rose that rotates with the heading; the target marker sits at its bearing. */
function Dial({ heading, bearing, tolerance, aligned }: { heading: number; bearing: number; tolerance: number; aligned: boolean }) {
  const ticks = [];
  for (let a = 0; a < 360; a += 5) {
    const major = a % 30 === 0;
    const mid = a % 10 === 0;
    ticks.push(
      <line
        x1="0"
        y1={-128}
        x2="0"
        y2={major ? -112 : mid ? -118 : -122}
        class={major ? 'tick major' : 'tick'}
        transform={`rotate(${a})`}
      />,
    );
  }
  const labels = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((a) => {
    const text = a === 0 ? 'N' : a === 90 ? 'E' : a === 180 ? 'S' : a === 270 ? 'W' : String(a);
    return (
      <g transform={`rotate(${a}) translate(0 -96)`}>
        <text class={`dial-label ${a % 90 === 0 ? 'cardinal' : ''} ${a === 0 ? 'north' : ''}`} transform={`rotate(${-a + heading})`} text-anchor="middle" dominant-baseline="central">
          {text}
        </text>
      </g>
    );
  });
  const arc = (r: number, from: number, to: number) => {
    const p = (a: number) => [r * Math.sin((a * Math.PI) / 180), -r * Math.cos((a * Math.PI) / 180)];
    const [x1, y1] = p(from);
    const [x2, y2] = p(to);
    return `M${x1},${y1} A${r},${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2},${y2}`;
  };
  return (
    <svg class={`dial ${aligned ? 'aligned' : ''}`} viewBox="-162 -162 324 324" role="img" aria-label={`Compass: target at ${Math.round(bearing)} degrees, heading ${Math.round(heading)} degrees`}>
      <circle r="140" class="bezel" />
      <g transform={`rotate(${-heading})`}>
        {ticks}
        {labels}
        <path d={arc(134, bearing - tolerance, bearing + tolerance)} class="tol-arc" />
        <g transform={`rotate(${bearing})`}>
          <line x1="0" y1="-20" x2="0" y2="-78" class="target-line" />
          <path d="M0,-139 L-11,-119 L11,-119 Z" class="target-mark" />
        </g>
      </g>
      {/* fixed lubber mark outside the ring: where the antenna points */}
      <path d="M0,-142 L-11,-160 L11,-160 Z" class="lubber" />
      <line x1="0" y1="-82" x2="0" y2="0" class="lubber-line" />
      <circle r="5" class="hub" />
    </svg>
  );
}

/** Vertical bubble showing current pitch against the target elevation (±15° window). */
function TiltGauge({ elevation, pitch }: { elevation: number; pitch: number | null }) {
  const span = 15;
  const w = 240;
  const x = (v: number) => w / 2 + (Math.max(-span, Math.min(span, v - elevation)) / span) * (w / 2 - 10);
  return (
    <svg class="tilt" viewBox={`0 0 ${w} 34`} role="img" aria-label={pitch === null ? 'Tilt sensor not active' : `Pitch ${pitch.toFixed(1)} degrees, target ${elevation.toFixed(1)}`}>
      <rect x="2" y="10" width={w - 4} height="14" rx="7" class="tilt-track" />
      <line x1={w / 2} x2={w / 2} y1="4" y2="30" class="tilt-target" />
      {pitch !== null && <circle cx={x(pitch)} cy="17" r="7" class={`tilt-bubble ${Math.abs(pitch - elevation) <= 1 ? 'ok' : ''}`} />}
      <text x="4" y="33" class="tick">
        down
      </text>
      <text x={w - 4} y="33" class="tick" text-anchor="end">
        up
      </text>
    </svg>
  );
}
