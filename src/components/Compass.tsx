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
import { CompassDial, type DialTower } from './CompassDial';
import { bySignal, cellTerrain, type RankedTower } from '../lib/ranking';

interface Props {
  observer: Observer;
  /** What to aim at: a tower (the selected one) or a point. Null shows every nearby tower. */
  target: Target | null;
  /** The tower being aimed at, if the target is a tower. */
  tower: Tower | null;
  settings: Settings;
  /** Towers that pass the filters, with terrain-aware signal estimates, nearest first. */
  ranked: RankedTower[];
  bestId: string | null;
  colorBy: ColorBy;
  slots: Map<string, number>;
  terrainPhase: TerrainPhase;
  onChangeSettings(patch: Partial<Settings>): void;
  /** Aim at one tower (selects it). */
  onSelectTower(towerId: string): void;
  /** Back to every nearby tower (clears the selection). */
  onShowAll(): void;
  onObserverUpdate(o: Observer): void;
  onClose(): void;
}

/** Towers within this many degrees of the heading count as "ahead". */
const AHEAD_DEG = 15;
/** Most towers drawn and listed in the all-towers view. */
const MAX_TOWERS = 24;

const SENSOR_TEXT: Record<SensorStatus, string> = {
  off: 'Compass sensor is off.',
  starting: 'Waiting for the compass sensor…',
  active: 'Live compass.',
  'no-compass': 'This device reports tilt but not compass heading. Use a handheld compass with the magnetic bearing.',
  denied: 'Motion-sensor permission was denied. Allow it in your browser settings and try again.',
  unsupported: 'No orientation sensor found (desktop browser?). Use the slider or a handheld compass.',
  insecure: 'Sensors need a secure (https://) page. Open the app over HTTPS.',
};

const carriersOf = (t: Tower) => [...new Set(t.cells.map((c) => c.carrier))];
const towerName = (t: Tower) => t.name ?? carriersOf(t).join(' · ');

/**
 * The compass. With nothing selected it shows every nearby tower as a spoke (longer =
 * stronger modeled signal), the strongest starred; with a tower (or point) selected it
 * shows just that one, with everything needed to aim a directional antenna at it.
 */
export function Compass(p: Props) {
  const { observer, target, settings } = p;
  const [aimMode, setAimMode] = useState<AimMode | 'auto'>('auto');
  const [reference, setReference] = useState<'magnetic' | 'true'>('magnetic');
  const [manualHeading, setManualHeading] = useState(0);
  const [audioOn, setAudioOn] = useState(false);
  const [vibrateOn, setVibrateOn] = useState(true);
  const [followGps, setFollowGps] = useState(false);
  const [cellId, setCellId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const sensor = useDeviceHeading(aimMode);
  const audio = useRef(new AudioGuide());
  const wasAligned = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  // Each view starts at the top, with focus on its title (the button that switched views is gone).
  const viewKey = target ? (target.towerId ?? `${target.lat},${target.lon}`) : '';
  useEffect(() => {
    box.current?.scrollTo({ top: 0 });
    title.current?.focus({ preventScroll: true });
  }, [viewKey]);

  const declination = useMemo(() => declinationDeg(observer), [observer.lat.toFixed(2), observer.lon.toFixed(2)]);
  // Heading in degrees true.
  const live = sensor.state.status === 'active' && sensor.state.heading !== null;
  const headingTrue = live
    ? norm360(sensor.state.heading! + (reference === 'magnetic' ? declination : 0))
    : manualHeading;
  const uiDark = useMemo(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false, []);
  const colorFor = (c: Cell | undefined) => (c ? cellColor(c, p.colorBy, p.slots, uiDark) : ramp(uiDark).other);
  const relText = (bearing: number) => {
    const rel = angleDiff(headingTrue, bearing);
    return Math.abs(rel) <= AHEAD_DEG ? 'ahead' : `${Math.abs(rel).toFixed(0)}° to your ${rel > 0 ? 'right' : 'left'}`;
  };

  // ---- one target ----------------------------------------------------------------
  const dist = target ? distanceM(observer, target) : 0;
  const bearingTrue = target ? bearingDeg(observer, target) : 0;
  const bearingMag = trueToMagnetic(bearingTrue, declination);

  // Terrain profile from the observer to the target (its elevation points are cached from the ranking).
  const profileKey = target ? `${observer.lat},${observer.lon}|${target.lat},${target.lon}` : '';
  const [fetched, setFetched] = useState<{ key: string; samples: ProfileSample[] | null }>({ key: '', samples: null });
  const profile = fetched.key === profileKey ? fetched.samples : null;
  const profileErr = !!target && fetched.key === profileKey && fetched.samples === null;
  const profileLoading = !!target && fetched.key !== profileKey;
  useEffect(() => {
    if (!target) return;
    const key = profileKey;
    const ac = new AbortController();
    terrainProfile(observer, target, undefined, ac.signal)
      .then((samples) => setFetched({ key, samples }))
      .catch((e) => (e as Error).name !== 'AbortError' && setFetched({ key, samples: null }));
    return () => ac.abort();
  }, [profileKey]);

  // Cells on the target, strongest first (terrain included), for choosing which antenna/frequency to plan for.
  const cells = useMemo(() => {
    if (!p.tower) return [];
    const tower = p.tower;
    return tower.cells
      .map((c) => {
        const terrain = profile ? cellTerrain(profile, c, tower, settings.rxHeightM) : undefined;
        return { c, est: estimateSignal(c, tower, observer, settings.environment, settings.rxGainDbi, terrain?.lossDb ?? 0) };
      })
      .sort((a, b) => b.est.quality - a.est.quality || b.est.dbm - a.est.dbm);
  }, [p.tower, observer, settings.environment, settings.rxGainDbi, settings.rxHeightM, profile]);
  const chosenItem = cells.find((x) => x.c.id === cellId) ?? cells[0];
  const chosen: Cell | undefined = chosenItem?.c;
  const freq = chosen?.freqMHz ?? target?.freqMHz ?? 1900;
  const txHeight = chosen?.heightM ?? target?.heightM ?? p.tower?.heightM ?? DEFAULT_TOWER_HEIGHT_M;
  const link = useMemo(
    () => (profile ? analyzeLink(profile, settings.rxHeightM, txHeight, freq) : null),
    [profile, settings.rxHeightM, txHeight, freq],
  );
  const elevation = link ? link.elevationDeg : elevationAngleDeg(settings.rxHeightM, txHeight, dist);
  const delta = target ? angleDiff(headingTrue, bearingTrue) : 0;
  const aligned = !!target && Math.abs(delta) <= settings.alignToleranceDeg;
  const pitch = sensor.state.pitch;
  const tiltDelta = pitch !== null ? elevation - pitch : null;
  const isBest = !!p.tower && p.tower.id === p.bestId;

  // Feedback while aiming at one target: audio + vibration. The all-towers view has neither.
  useEffect(() => {
    if (!target) {
      audio.current.stop();
      setAudioOn(false);
      wasAligned.current = false;
      return;
    }
    audio.current.update(delta, aligned);
    if (aligned && !wasAligned.current && vibrateOn && live) navigator.vibrate?.(60);
    wasAligned.current = aligned;
  }, [!!target, delta, aligned, vibrateOn, live]);
  useEffect(() => () => audio.current.stop(), []);

  // Keep the screen awake while the compass is open.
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

  // ---- every nearby tower -----------------------------------------------------------
  const shown = useMemo(() => bySignal(p.ranked).slice(0, MAX_TOWERS), [p.ranked]);
  const bestR = p.ranked.find((r) => r.tower.id === p.bestId) ?? null;
  const bestRel = bestR ? angleDiff(headingTrue, bestR.bearing) : 0;
  const legend = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of shown) if (r.best) m.set(colorFor(r.best.cell), cellColorLabel(r.best.cell, p.colorBy, p.slots));
    return [...m.entries()];
  }, [shown, p.colorBy, p.slots]);

  const dialTowers: DialTower[] = useMemo(() => {
    if (target) {
      if (!p.tower || !chosenItem) return [];
      return [
        {
          id: p.tower.id,
          bearing: bearingTrue,
          quality: chosenItem.est.quality,
          color: colorFor(chosenItem.c),
          label: `${towerName(p.tower)}: ≈${Math.round(chosenItem.est.dbm)} dBm, ${formatDistance(dist)} at ${formatBearing(bearingTrue)}`,
          best: isBest,
          blocked: link?.status === 'blocked',
        },
      ];
    }
    // Weakest first, so the strongest spokes are drawn on top.
    return [...shown].reverse().map((r) => ({
      id: r.tower.id,
      bearing: r.bearing,
      quality: r.best?.est.quality ?? 0,
      color: colorFor(r.best?.cell),
      label: `${towerName(r.tower)}: ${r.best ? `≈${Math.round(r.best.est.dbm)} dBm, ` : ''}${formatDistance(r.distanceM)} at ${formatBearing(r.bearing)}${
        r.terrain?.status === 'blocked' ? ', terrain in the way' : ''
      }`,
      best: r.tower.id === p.bestId,
      blocked: r.terrain?.status === 'blocked',
    }));
  }, [target, p.tower, chosenItem, bearingTrue, dist, isBest, link, shown, p.bestId, p.colorBy, p.slots]);

  const sensorBlock = (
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
        {target && (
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

  const dialLabel = target
    ? `Compass: ${target.label} at ${Math.round(bearingTrue)} degrees, heading ${Math.round(headingTrue)} degrees`
    : `Compass with ${shown.length} towers${
        bestR ? `; strongest ${formatDistance(bestR.distanceM)} away at ${Math.round(bestR.bearing)} degrees` : ''
      }. The list next to it has the same towers.`;

  return (
    <div class="compass-overlay" role="dialog" aria-modal="true" aria-labelledby="compass-title">
      <div class="compass" ref={box}>
        <header class="compass-head">
          <div class="grow">
            {target ? (
              <>
                <h2 id="compass-title" ref={title} tabIndex={-1}>
                  Aim at {target.label}
                </h2>
                <p class="muted small">
                  {isBest && (
                    <span class="tr-best">
                      <Icon name="star" size={13} /> Strongest signal ·
                    </span>
                  )}{' '}
                  {formatDistance(dist)} away
                  {p.tower?.positionEstimated && !p.tower.positionOverridden ? ` · position estimated ±${p.tower.positionAccuracyM ?? '?'} m` : ''}
                </p>
              </>
            ) : (
              <>
                <h2 id="compass-title" ref={title} tabIndex={-1}>
                  All nearby towers
                </h2>
                <p class="muted small">
                  {p.ranked.length > shown.length ? `${shown.length} strongest of ${p.ranked.length} towers` : `${shown.length} towers`} ·
                  longer spoke = stronger modeled signal · tap one to aim at it
                </p>
              </>
            )}
          </div>
          <button type="button" class="btn icon-btn ghost" onClick={p.onClose} aria-label="Close compass">
            <Icon name="close" />
          </button>
        </header>
        {target && (
          <button type="button" class="btn small ghost back-btn" onClick={p.onShowAll}>
            <Icon name="back" size={16} /> All towers
          </button>
        )}

        <div class="compass-grid">
          <div class="compass-left">
            <CompassDial
              heading={headingTrue}
              towers={dialTowers}
              aim={target ? { bearing: bearingTrue, tolerance: settings.alignToleranceDeg, aligned } : undefined}
              aheadDeg={AHEAD_DEG}
              highlightId={target ? null : hoverId}
              label={dialLabel}
              onPick={target ? undefined : p.onSelectTower}
              onHover={target ? undefined : setHoverId}
            />
            {target ? (
              <>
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
              </>
            ) : (
              <div class="turn" aria-live="polite">
                {bestR ? (
                  <>
                    <span class="turn-big">
                      {Math.abs(bestRel) <= AHEAD_DEG
                        ? 'Strongest tower ahead'
                        : `Strongest: turn ${bestRel > 0 ? 'right' : 'left'} ${Math.abs(bestRel).toFixed(0)}°`}
                    </span>
                    <span class="muted small">heading {formatBearing(headingTrue)} true</span>
                  </>
                ) : (
                  <span class="turn-big">No towers</span>
                )}
              </div>
            )}
            {sensorBlock}
          </div>

          <div class="compass-right">
            {target ? (
              <>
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
                    <span class="muted small">
                      tower {txHeight} m · you {settings.rxHeightM} m
                    </span>
                  </div>
                </div>
                <p class="hint">
                  With a handheld compass, point the antenna at <strong>{bearingMag.toFixed(0)}° magnetic</strong>. Polarisation: most
                  LTE/5G sectors are cross-polarised (±45°), so a dual-polarised or slant-mounted antenna works best.
                </p>

                <h3>Path to tower</h3>
                {profileLoading && (
                  <p class="loading small">
                    <span class="spinner" /> Loading terrain…
                  </p>
                )}
                {profileErr && <p class="note small">Terrain data unavailable; tilt assumes flat ground.</p>}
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
              </>
            ) : (
              <>
                <p class="rose-legend small">
                  {legend.map(([color, label]) => (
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

                {bestR && (
                  <div class="rose-card">
                    <span class="tr-best">
                      <Icon name="star" size={14} /> Strongest signal
                    </span>
                    <strong class="rose-card-title">{towerName(bestR.tower)}</strong>
                    {bestR.tower.name && <span class="muted small">{carriersOf(bestR.tower).join(', ')}</span>}
                    {bestR.best && (
                      <span class="rose-card-signal">
                        <SignalBars bars={bestR.best.est.bars} />
                        <strong>≈{Math.round(bestR.best.est.dbm)} dBm</strong>
                        <span class="muted small">
                          {bestR.best.est.metric} · {GENERATION_LABEL[generationOf(bestR.best.cell.tech)]} {bestR.best.cell.band ?? ''}
                          {bestR.best.cell.freqMHz ? ` · ${formatFreq(bestR.best.cell.freqMHz)}` : ''}
                        </span>
                      </span>
                    )}
                    <span class="small">
                      {formatDistance(bestR.distanceM)} · {formatBearing(bestR.bearing)} true ·{' '}
                      {trueToMagnetic(bestR.bearing, declination).toFixed(0)}° magnetic · {relText(bestR.bearing)}
                    </span>
                    {bestR.terrain ? (
                      <span class={`rose-terrain small ${bestR.terrain.status}`}>
                        <i class="dot" aria-hidden="true" />
                        {LINK_STATUS_TEXT[bestR.terrain.status]}
                        {bestR.terrain.lossDb >= 1 ? `, about ${Math.round(bestR.terrain.lossDb)} dB of terrain loss` : ''}
                      </span>
                    ) : (
                      <span class="rose-terrain small muted">Terrain not checked yet</span>
                    )}
                    <button type="button" class="btn primary" onClick={() => p.onSelectTower(bestR.tower.id)}>
                      <Icon name="compass" size={18} /> Aim at this tower
                    </button>
                  </div>
                )}

                <h3>Nearby towers by signal</h3>
                {shown.length ? (
                  <ol class="rose-list" aria-label="Nearby towers, strongest signal first">
                    {shown.map((r) => {
                      const id = r.tower.id;
                      return (
                        <li class={id === hoverId ? 'focus' : ''}>
                          <button
                            type="button"
                            class="rose-row"
                            onClick={() => p.onSelectTower(id)}
                            onMouseEnter={() => setHoverId(id)}
                            onMouseLeave={() => setHoverId(null)}
                            onFocus={() => setHoverId(id)}
                            onBlur={() => setHoverId(null)}
                          >
                            <i class="sw" style={{ background: colorFor(r.best?.cell) }} />
                            <span class="rr-main">
                              <span class="rr-name">
                                {id === p.bestId && <Icon name="star" size={13} title="Strongest signal" />} {carriersOf(r.tower).join(', ')}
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
                            <span class="rr-go" aria-hidden="true">
                              <Icon name="chevron" size={18} />
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p class="muted small">No towers pass the filters here. Load towers, or loosen the filters in the sidebar.</p>
                )}
                {p.ranked.length > shown.length && (
                  <p class="muted small">
                    Showing the {shown.length} strongest of {p.ranked.length} towers. Filters in the sidebar narrow the list.
                  </p>
                )}
              </>
            )}
            {settingsBlock}
          </div>
        </div>
      </div>
    </div>
  );
}

function fmtSigned(v: number): string {
  return `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}°`;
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
